import { gitErrorText } from "../utils/gitErrorText";
import { useState, useEffect, useRef, useCallback, useMemo, type Dispatch } from "react";
import { forgetTaskForm, keepTaskForm, unsentTaskForm } from "../unsent-task-form";
import { toast } from "../toast";
import { useEscapeKey } from "../hooks/useEscapeKey";
import { DEFAULT_PRIORITY, hasGitWorkflow, orderProjectsForDisplay, projectDisplayName, presetPromptForTaskType, titleFromDescription, withPresetPrompt, withoutPresetPrompt, type GlobalSettings, type Project, type Task, type TaskPriority, type TaskType } from "../../shared/types";
import type { AppAction } from "../state";
import { api, isElectrobun } from "../rpc";
import { AnswerLostError } from "../rpc-answer-lost";
import { randomUUID } from "../uuid";
import { useT } from "../i18n";
import { createProjectLabel } from "../utils/createProjectLabel";
import { useProjectPrivacy } from "../sensitive-projects";
import { trackEvent } from "../analytics";
import posthog from "../posthog";
import LabelChip from "./LabelChip";
import LabelPicker from "./LabelPicker";
import EpicSelect from "./EpicSelect";
import PriorityBadge from "./PriorityBadge";
import { ImageAttachmentsStrip } from "./ImageAttachmentsStrip";
import { useClipboardPaste } from "../hooks/useClipboardPaste";
import { useAttachUpload } from "../hooks/useAttachUpload";
import { useFileDrop } from "../hooks/useFileDrop";
import { useSkillAutocomplete } from "../hooks/useSkillAutocomplete";
import { removeImagePath } from "../utils/imageAttachments";
import { handleRadioGroupKeys } from "../utils/radioGroupKeys";
import BranchSelector, { parsePrUrl } from "./BranchSelector";
import SkillAutocompleteDropdown from "./SkillAutocompleteDropdown";
import { openFolderPicker } from "../folder-picker";
import { useFocusTrap } from "../utils/useFocusTrap";
import HelpSpot from "./HelpSpot";
import Select from "./Select";
import MemoryPressureBanner from "./MemoryPressureBanner";
import { PlayIcon } from "./TaskIcons";
import { forgetUnsentEdit, openUnsentEdit, useUnsentEdit } from "../unsent-edits";

/** "draft" parks the task as an unfinished draft; the rest are the launch exits. */
type SubmitMode = "save" | "run" | "scratch" | "draft";

// The transport can wait six minutes. Stop waiting here, not the host write.
async function waitForSave<T>(request: Promise<T>): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			request,
			new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new AnswerLostError()), 15_000); }),
		]);
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Task types that carry a built-in prompt preamble. Nothing is persisted: the
 * preamble is injected into the description, so the choice lives only for the
 * lifetime of this form and the created task keeps the text it was given.
 */
type PresetTaskType = TaskType;
type TaskTypeChoice = "standard" | PresetTaskType;
const PRESET_TASK_TYPES: readonly TaskTypeChoice[] = ["standard", "coordinator", "pr-review", "board-cleanup"];

interface ProjectCurrentBranchInfo {
	branch: string | null;
	isBaseBranch: boolean;
	isDirty: boolean;
}

interface CreateTaskModalProps {
	project: Project;
	projects?: Project[];
	dispatch: Dispatch<AppAction>;
	/** Prefilled task description (e.g. from a `dev3://new-task?text=…` deep link). */
	initialText?: string;
	onClose: () => void;
	onCreateAndRun?: (task: Task, project: Project) => void;
	/** The user picked a different project in the field. Lets a space board remember it. */
	onProjectChange?: (projectId: string) => void;
	onOpenAutomations?: (project: Project) => void;
	/**
	 * Reopens this popup on an existing draft instead of creating a task: every
	 * field is prefilled from the draft and the exits become Save as draft /
	 * Save / Save and Run.
	 */
	draftTask?: Task;
}

function sameLabelIds(left: string[], right: string[]): boolean {
	return left.length === right.length && left.every((id) => right.includes(id));
}

function CreateTaskModal({ project: initialProject, projects, dispatch, initialText, onClose: closeForm, onCreateAndRun: createAndRun, onProjectChange, onOpenAutomations, draftTask }: CreateTaskModalProps) {
	const t = useT();
	const privacy = useProjectPrivacy();
	const trapRef = useFocusTrap<HTMLDivElement>();
	const availableProjects = useMemo(() => {
		// A locked project is dropped from the list instead of masked: it cannot be
		// opened anyway, and a masked row would still match a typed search.
		const visibleProjects = (projects ?? []).filter((candidate) => !candidate.deleted && !privacy.isLocked(candidate));
		if (!visibleProjects.some((candidate) => candidate.id === initialProject.id)) {
			visibleProjects.push(initialProject);
		}
		return orderProjectsForDisplay(visibleProjects);
	}, [initialProject, projects, privacy]);
	// Editing an existing draft: the task already belongs to a board, so the
	// project is fixed and every field starts from what the user had saved.
	const isDraftEdit = !!draftTask;
	const [selectedProjectId, setSelectedProjectId] = useState(initialProject.id);
	const selectedProject = availableProjects.find((candidate) => candidate.id === selectedProjectId) ?? initialProject;
	const project = selectedProject;
	// A form a restart cut off opens again with its words; a saved draft or a given text starts from its own.
	const [unsent] = useState(() => (draftTask || initialText ? null : unsentTaskForm(initialProject.id)));
	const [savedDraft] = useState(() => ({ text: draftTask?.description ?? "", title: draftTask?.customTitle ?? null }));
	const [draftEdit] = useState(() => (draftTask ? openUnsentEdit(draftTask.id, "draft", savedDraft) : null));
	const forgetWords = () => {
		if (unsent) forgetTaskForm(unsent.key);
		forgetUnsentEdit(draftEdit);
	};
	const onClose = () => {
		forgetWords();
		closeForm();
	};
	const onCreateAndRun = createAndRun && ((task: Task, inProject: Project) => {
		forgetWords();
		createAndRun(task, inProject);
	});
	const [description, setDescription] = useState(draftEdit?.left?.text ?? draftTask?.description ?? (initialText || unsent?.form?.text || ""));
	const [intentId] = useState(randomUUID);
	const submitting = useRef(false);
	const [busyMode, setBusyMode] = useState<SubmitMode | null>(null);
	const creating = busyMode !== null;
	function beginSubmit(mode: SubmitMode) {
		if (submitting.current) return false;
		submitting.current = true;
		setBusyMode(mode);
		return true;
	}
	function releaseSubmit() {
		submitting.current = false;
		setBusyMode(null);
	}
	const [selectedLabelIds, setSelectedLabelIds] = useState<string[]>(draftTask?.labelIds ?? []);
	const [epicId, setEpicId] = useState<string | null>(draftTask?.epicId ?? null);
	const [priority, setPriority] = useState<TaskPriority>(draftTask?.priority ?? DEFAULT_PRIORITY);
	const [labelPickerOpen, setLabelPickerOpen] = useState(false);
	const [confirmDiscard, setConfirmDiscard] = useState(false);
	const [customTitle, setCustomTitle] = useState<string | null>(draftEdit?.left ? draftEdit.left.title : draftTask?.customTitle ?? unsent?.form?.title ?? null);
	const [editingTitle, setEditingTitle] = useState(false);
	const [selectedBranch, setSelectedBranch] = useState<string | null>(draftTask?.existingBranch ?? null);
	// Whether the user actually touched the branch picker. The initial auto-fill of
	// the project's current branch must not count as "the form has content".
	const [branchTouched, setBranchTouched] = useState(false);
	const [projectCurrentBranch, setProjectCurrentBranch] = useState<ProjectCurrentBranchInfo | null>(null);
	const [pendingBranchChoice, setPendingBranchChoice] = useState<string | null>(null);
	const [pendingSubmitMode, setPendingSubmitMode] = useState<SubmitMode | null>(null);
	const [taskType, setTaskType] = useState<TaskTypeChoice>(draftTask?.taskType ?? "standard");
	const [dismissedPrUrl, setDismissedPrUrl] = useState<string | null>(null);
	const [prApplying, setPrApplying] = useState(false);
	// Bumped when a save is blocked on the missing PR link, so the field explains why.
	const [prLinkNudge, setPrLinkNudge] = useState(0);
	const isVirtual = project.kind === "virtual";
	// No branch, PR or review choice: the task runs in a folder, not a worktree.
	const gitless = !hasGitWorkflow(project);
	// Gitless git project only: this task gets its own worktree instead of the shared folder.
	const [ownWorktree, setOwnWorktree] = useState(draftTask?.ownWorktree === true);
	// Null while unknown. The choice is offered only when the folder has branches to start from.
	const [folderHasBranches, setFolderHasBranches] = useState<boolean | null>(null);
	const offersOwnWorktree = gitless && !isVirtual && folderHasBranches === true;
	const usesOwnWorktree = offersOwnWorktree && ownWorktree;
	// Virtual ops only: chosen fixed working folder (null = managed temp dir).
	// A draft starts from the folder it already saved (a worktree-mode draft has the repo only).
	const initialOpsFolder = draftTask?.opsWorkDir ?? draftTask?.attachedRepo ?? null;
	const initialOpsWorktree = draftTask?.opsWorktree === true;
	const [opsFolder, setOpsFolder] = useState<string | null>(initialOpsFolder);
	const [opsFolderConflict, setOpsFolderConflict] = useState(false);
	// Set while the chosen folder is inside a git repo: offers a worktree of it.
	const [opsRepo, setOpsRepo] = useState<{ defaultBranch: string } | null>(
		draftTask?.attachedRepo ? { defaultBranch: draftTask.baseBranch ?? "" } : null,
	);
	const [opsWorktree, setOpsWorktree] = useState(initialOpsWorktree);
	const opsInspectRef = useRef(0);
	const [opsInspecting, setOpsInspecting] = useState(false);
	const branchRequest = useRef<Promise<ProjectCurrentBranchInfo> | null>(null);
	const textareaRef = useRef<HTMLTextAreaElement>(null);
	const prLinkInputRef = useRef<HTMLInputElement>(null);
	const titleInputRef = useRef<HTMLInputElement>(null);
	const keepEditingRef = useRef<HTMLButtonElement>(null);
	const labelAnchorRef = useRef<HTMLButtonElement>(null);
	const projectLabels = project.labels ?? [];
	const selectedLabels = projectLabels.filter((l) => selectedLabelIds.includes(l.id));
	const baseBranch = project.defaultBaseBranch || "main";

	const loadProjectCurrentBranch = useCallback(async (): Promise<ProjectCurrentBranchInfo | null> => {
		const request = api.request.getTaskStartBranch({ projectId: project.id });
		branchRequest.current = request;
		try {
			const result = await request;
			if (request !== branchRequest.current) return null;
			// An existing draft already carries the branch the user chose (including a
			// deliberate "base branch" = null), so never auto-fill over it.
			if (!isDraftEdit && !result.isBaseBranch && result.branch) {
				setSelectedBranch((prev) => prev ?? result.branch);
			}
			setProjectCurrentBranch(result);
			return result;
		} finally {
			if (request === branchRequest.current) branchRequest.current = null;
		}
	}, [project.id, isDraftEdit]);

	function handleProjectChange(projectId: string) {
		if (submitting.current || projectId === selectedProjectId) return;
		branchRequest.current = null;
		setSelectedProjectId(projectId);
		onProjectChange?.(projectId);
		setSelectedLabelIds([]);
		setLabelPickerOpen(false);
		setSelectedBranch(null);
		setProjectCurrentBranch(null);
		setPendingBranchChoice(null);
		setPendingSubmitMode(null);
		setDismissedPrUrl(null);
		setOpsFolder(null);
		setOpsFolderConflict(false);
		setOpsRepo(null);
		setOpsWorktree(false);
		setOpsInspecting(false);
		opsInspectRef.current++;
		// Preset prompts can be overridden per project, so the injected text belongs
		// to the project we are leaving — strip it while that override still resolves.
		if (taskType !== "standard") void handleTaskTypeChange("standard");
	}

	const insertPathAtCursor = useCallback((path: string) => {
		setDescription((prev) => {
			const el = textareaRef.current;
			if (!el) {
				return prev + (prev && !prev.endsWith("\n") ? "\n" : "") + path + "\n";
			}
			const start = el.selectionStart;
			const end = el.selectionEnd;
			const prefix = start > 0 && prev[start - 1] !== "\n" ? "\n" : "";
			const insert = prefix + path + "\n";
			const next = prev.slice(0, start) + insert + prev.slice(end);
			requestAnimationFrame(() => {
				const pos = start + insert.length;
				el.selectionStart = pos;
				el.selectionEnd = pos;
				el.focus();
			});
			return next;
		});
	}, []);

	const skillAutocomplete = useSkillAutocomplete(textareaRef, description, setDescription, project.path);

	const { handlePaste, isPasting, pasteKind } = useClipboardPaste(project.id, insertPathAtCursor);
	const { handleDragOver, handleDragEnter, handleDragLeave, handleDrop, isDragging } = useFileDrop(project.id, insertPathAtCursor);

	// Browser mode only: an explicit picker for devices without drag-and-drop
	// (phones/tablets). The Electrobun webview keeps paste + DnD; a file input
	// there would open an untested native chooser.
	const attachInputRef = useRef<HTMLInputElement>(null);
	const { uploading: attachUploading, attach } = useAttachUpload(project.id);
	const showAttachButton = !isElectrobun;

	function handleAttachPicked(e: React.ChangeEvent<HTMLInputElement>) {
		const files = Array.from(e.target.files ?? []);
		// Reset so picking the same file again re-fires onChange.
		e.target.value = "";
		void attach(files).then((paths) => {
			paths.forEach(insertPathAtCursor);
		});
	}

	const handleRemovePath = useCallback((path: string) => {
		setDescription((prev) => removeImagePath(prev, path));
	}, []);

	// Preset prompts are editable per project and app-wide, so they come from
	// settings; `null` = the fetch is still in flight.
	const [presetSettings, setPresetSettings] = useState<GlobalSettings | null>(null);
	const presetSettingsPromise = useRef<Promise<GlobalSettings | null> | null>(null);
	useEffect(() => {
		const pending = api.request.getGlobalSettings().catch(() => null);
		presetSettingsPromise.current = pending;
		void pending.then((loaded) => setPresetSettings(loaded));
	}, []);

	function presetPrompt(type: PresetTaskType, settings: GlobalSettings | null): string {
		return presetPromptForTaskType(type, project, settings);
	}

	/** Same value, but safe to call before the settings fetch has landed. */
	async function ensurePresetPrompt(type: PresetTaskType): Promise<string> {
		if (presetSettings) return presetPrompt(type, presetSettings);
		return presetPrompt(type, await presetSettingsPromise.current ?? null);
	}

	async function handleTaskTypeChange(next: TaskTypeChoice) {
		if (next === taskType) return;
		const previous = taskType;
		setTaskType(next);
		const oldPrompt = previous === "standard" ? null : await ensurePresetPrompt(previous);
		const newPrompt = next === "standard" ? null : await ensurePresetPrompt(next);
		setDescription((current) => {
			const userText = oldPrompt ? withoutPresetPrompt(current, oldPrompt) : current;
			const nextText = newPrompt ? withPresetPrompt(userText, newPrompt) : userText;
			// A 40-line preamble would otherwise leave the caret above the user's own
			// text, so typing lands inside the prompt instead of after it.
			requestAnimationFrame(() => {
				const el = textareaRef.current;
				if (!el) return;
				el.selectionStart = nextText.length;
				el.selectionEnd = nextText.length;
				el.scrollTop = el.scrollHeight;
				// A branchless review's next step is the PR link, not more description.
				(next === "pr-review" && prLinkInputRef.current ? prLinkInputRef.current : el).focus();
			});
			return nextText;
		});
	}

	// Opt-4 smart-paste: if a GitHub PR URL lands in the description, offer a
	// non-blocking affordance to turn it into a review task (resolve → select
	// branch → enable review mode). Hidden once a branch is chosen, a preset is
	// already chosen, this project has no git, or the user dismissed this URL.
	const detectedPr = parsePrUrl(description);
	const showPrBanner = !!detectedPr && detectedPr.url !== dismissedPrUrl && !selectedBranch && taskType === "standard" && !gitless;

	// PR review without a branch has nothing to check out yet: the inline PR
	// link field asks for one, and every non-draft save waits for it.
	const reviewNeedsPr = taskType === "pr-review" && !selectedBranch && !gitless;

	/** Resolve a PR link into its head branch and turn the form into a review. Returns an error, or null. */
	async function resolvePrIntoReview(url: string): Promise<string | null> {
		let result: Awaited<ReturnType<typeof api.request.resolvePrUrl>>;
		try {
			result = await api.request.resolvePrUrl({ projectId: project.id, url });
		} catch (err) {
			return t("createTask.prResolveFailed", { error: String(err) });
		}
		if (!result.ok || !result.branch) return prFailureMessage(result, t);
		const prompt = await ensurePresetPrompt("pr-review");
		const wasReview = taskType === "pr-review";
		// The URL was the paste, not the task text: drop it from the user's own part
		// and keep (or add) the review preamble above what remains.
		setDescription((current) => {
			const userText = wasReview ? withoutPresetPrompt(current, prompt) : current;
			const cleaned = userText.replace(url, "").replace(/\n{3,}/g, "\n\n").trim();
			return withPresetPrompt(cleaned, prompt);
		});
		setTaskType("pr-review");
		setSelectedBranch(result.branch);
		setBranchTouched(true);
		setDismissedPrUrl(null);
		return null;
	}

	async function applyPrFromBanner() {
		if (!detectedPr || prApplying) return;
		setPrApplying(true);
		try {
			const error = await resolvePrIntoReview(detectedPr.url);
			if (error) toast.error(error, { projectId: project.id });
		} finally {
			setPrApplying(false);
		}
	}

	/**
	 * A preset preamble leads the description, so the board title must come from
	 * the user's own text below it — otherwise every coordinator task is called
	 * "You are the COORDINATOR of this board: a manager who owns an outcome...".
	 */
	const activePresetPrompt = taskType !== "standard"
		? presetPrompt(taskType, presetSettings)
		: null;
	const titleSource = activePresetPrompt ? withoutPresetPrompt(description, activePresetPrompt) : description;
	const generatedTitle = titleSource.trim()
		? titleFromDescription(titleSource)
		: taskType === "board-cleanup" ? t("createTask.taskTypeCleanup") : "";

	useEffect(() => {
		textareaRef.current?.focus();
		// Without the git workflow there is no branch to look up.
		if (!gitless) void loadProjectCurrentBranch().catch(() => { /* Retry on submit. */ });
	}, [loadProjectCurrentBranch, gitless]);

	// Every shared-folder task of a gitless project runs in its folder: say so when one is live.
	useEffect(() => {
		if (!gitless || isVirtual) return;
		let cancelled = false;
		api.request.getAllProjectTasks().then((all) => {
			const mine = all.find((p) => p.projectId === project.id);
			const shared = (mine?.tasks ?? []).some(
				(tk) => tk.worktreePath === project.path && tk.status !== "completed" && tk.status !== "cancelled",
			);
			if (!cancelled) setOpsFolderConflict(shared);
		}).catch(() => {});
		return () => { cancelled = true; };
	}, [gitless, isVirtual, project.id, project.path]);

	useEffect(() => {
		setFolderHasBranches(null);
		if (!gitless || isVirtual) return;
		let cancelled = false;
		api.request.listBranches({ projectId: project.id })
			.then((branches) => { if (!cancelled) setFolderHasBranches(branches.length > 0); })
			.catch(() => { if (!cancelled) setFolderHasBranches(false); });
		return () => { cancelled = true; };
	}, [gitless, isVirtual, project.id]);

	async function handlePickOpsFolder() {
		let folder: string | null;
		try {
			folder = await openFolderPicker({ initialPath: opsFolder });
		} catch {
			return;
		}
		if (!folder) return;
		setOpsFolder(folder);
		const inspectId = ++opsInspectRef.current;
		setOpsRepo(null);
		setOpsWorktree(false);
		setOpsInspecting(true);
		api.request.inspectOpsFolder({ path: folder })
			.then(({ repoRoot, defaultBranch }) => {
				if (opsInspectRef.current === inspectId && repoRoot && defaultBranch) setOpsRepo({ defaultBranch });
			})
			.catch((err) => {
				if (opsInspectRef.current === inspectId) toast.error(err instanceof Error ? err.message : String(err), { projectId: project.id });
			})
			.finally(() => {
				if (opsInspectRef.current === inspectId) setOpsInspecting(false);
			});
		// Non-blocking warning: another ACTIVE op already using this folder.
		try {
			const all = await api.request.getAllProjectTasks();
			const mine = all.find((p) => p.projectId === project.id);
			const conflict = (mine?.tasks ?? []).some(
				(tk) => tk.worktreePath === folder && tk.status !== "completed" && tk.status !== "cancelled",
			);
			setOpsFolderConflict(conflict);
		} catch {
			setOpsFolderConflict(false);
		}
	}

	useEffect(() => {
		if (unsent) keepTaskForm(unsent.key, { projectId: project.id, text: description, title: customTitle });
	}, [unsent, project.id, description, customTitle]);
	useUnsentEdit(draftEdit, { text: description, title: customTitle }, savedDraft);

	// "Save as draft" needs at least one filled field, so the board never fills up
	// with empty ghost cards.
	const hasAnyInput = !!description.trim()
		|| !!customTitle
		|| selectedLabelIds.length > 0
		|| epicId !== null
		|| priority !== DEFAULT_PRIORITY
		|| branchTouched
		|| usesOwnWorktree;

	// The folder choice of a draft changed: only then is it re-resolved on save.
	const opsDirty = isDraftEdit && isVirtual && (opsFolder !== initialOpsFolder || (!!opsRepo && opsWorktree !== initialOpsWorktree));
	const draftDirty = !!draftTask && (
		opsDirty
		|| description !== (draftTask.description ?? "")
		|| taskType !== (draftTask.taskType ?? "standard")
		|| (customTitle ?? null) !== (draftTask.customTitle ?? null)
		|| priority !== (draftTask.priority ?? DEFAULT_PRIORITY)
		|| !sameLabelIds(selectedLabelIds, draftTask.labelIds ?? [])
		|| epicId !== (draftTask.epicId ?? null)
		|| (selectedBranch ?? null) !== (draftTask.existingBranch ?? null)
		|| (offersOwnWorktree && ownWorktree !== (draftTask.ownWorktree === true))
	);

	function handleRequestClose() {
		if (submitting.current) return closeForm();
		if (pendingBranchChoice) {
			setPendingBranchChoice(null);
			setPendingSubmitMode(null);
			return;
		}
		if (isDraftEdit ? draftDirty : !!description.trim()) {
			setConfirmDiscard(true);
		} else {
			onClose();
		}
	}

	useEffect(() => {
		if (confirmDiscard) {
			keepEditingRef.current?.focus();
		}
	}, [confirmDiscard]);

	useEscapeKey(() => {
		if (skillAutocomplete.open) {
			skillAutocomplete.close();
		} else if (labelPickerOpen) {
			setLabelPickerOpen(false);
		} else if (pendingBranchChoice) {
			setPendingBranchChoice(null);
			setPendingSubmitMode(null);
		} else if (confirmDiscard) {
			setConfirmDiscard(false);
		} else {
			handleRequestClose();
		}
	});

	// Saving an existing draft is ONE editTask call — one atomic write for the
	// description, title, priority, labels, branch and the draft flag itself.
	async function saveExistingDraft(branch: string | null, mode: SubmitMode) {
		if (!draftTask) return;
		const trimmed = description.trim();
		const keepDraft = mode === "draft";
		if (!keepDraft && !trimmed) return;
		try {
			let updated = await api.request.editTask({
				taskId: draftTask.id,
				projectId: draftTask.projectId,
				description: trimmed,
				...(!customTitle && activePresetPrompt && generatedTitle ? { title: generatedTitle } : {}),
				customTitle,
				priority,
				labelIds: selectedLabelIds,
				existingBranch: branch,
				draft: keepDraft,
				...(opsDirty ? { opsWorkDir: opsFolder, opsWorktree: !!opsRepo && opsWorktree } : {}),
				...((taskType === "standard" ? null : taskType) !== (draftTask.taskType ?? null)
					? { taskType: taskType === "standard" ? null : taskType } : {}),
				...(offersOwnWorktree ? { ownWorktree } : {}),
			});
			if (epicId !== (draftTask.epicId ?? null)) {
				updated = await api.request.setTaskEpic({ projectId: draftTask.projectId, taskId: draftTask.id, epicId });
			}
			dispatch({ type: "updateTask", task: updated });
			trackEvent("task_edited", { source: keepDraft ? "draft_save" : "draft_promote" });
			posthog.capture("task_edited", { source: keepDraft ? "draft_save" : "draft_promote" });
			if (!trapRef.current) return forgetWords();
			if (mode === "run" && onCreateAndRun) {
				onCreateAndRun(updated, project);
			} else {
				onClose();
			}
		} catch (err) {
			toast.error(t("createTask.draftSaveFailed", { error: String(err) }), { projectId: project.id });
			releaseSubmit();
		}
	}

	async function createTaskWithBranch(branch: string | null, mode: SubmitMode) {
		const trimmed = description.trim();
		try {
			const created = await waitForSave(api.request.createTask({
				intentId,
				projectId: project.id,
				// For scratch tasks the backend generates its own placeholder description —
				// we still send an empty string here to match the RPC shape.
				description: mode === "scratch" ? "" : trimmed,
				// Only when it differs from what the backend would derive itself.
				...(generatedTitle && generatedTitle !== titleFromDescription(trimmed)
					? { title: generatedTitle }
					: {}),
				...(mode === "scratch" ? { scratch: true } : {}),
				...(mode === "draft" ? { draft: true } : {}),
				...(branch ? { existingBranch: branch } : {}),
				...(isVirtual && opsFolder ? { opsWorkDir: opsFolder } : {}),
				...(usesOwnWorktree ? { ownWorktree: true } : {}),
				...(isVirtual && opsFolder && opsRepo && opsWorktree ? { opsWorktree: true } : {}),
				...(priority !== DEFAULT_PRIORITY ? { priority } : {}),
				// Persist the role alongside its standing brief.
				...(mode !== "scratch" && taskType !== "standard" ? { taskType } : {}),
				...(epicId ? { epicId } : {}),
			}));
			// Publish before non-fatal follow-ups. The reducer also accepts the independent host push.
			dispatch({ type: "addTask", task: created });
			if (created.createIntentId === intentId && (Boolean(created.scratch) !== (mode === "scratch")
				|| Boolean(created.draft) !== (mode === "draft") || (!created.scratch && created.description !== trimmed))) {
				toast.error(t("createTask.alreadySaved"), { taskId: created.id });
				releaseSubmit();
				return;
			}
			let task = created;
			let followUpError: unknown = null;
			try {
				if (customTitle) {
					task = await api.request.renameTask({
						taskId: created.id,
						projectId: project.id,
						customTitle,
					});
				}
				if (selectedLabelIds.length > 0) {
					task = await api.request.setTaskLabels({
						taskId: created.id,
						projectId: project.id,
						labelIds: selectedLabelIds,
					});
				}
				if (task !== created) {
					dispatch({ type: "updateTask", task });
				}
			} catch (followUpErr) {
				followUpError = followUpErr;
			}
			if (followUpError) {
				toast.error(t("kanban.createdButFollowUpFailed", { error: String(followUpError) }), { taskId: created.id });
			}
			trackEvent("task_created", {
				...(mode === "run" ? { source: "create_and_run" } : {}),
				...(mode === "scratch" ? { source: "scratch" } : {}),
				...(mode === "draft" ? { source: "draft" } : {}),
			});
			posthog.capture("task_created", {
				...(mode === "run" ? { source: "create_and_run" } : {}),
				...(mode === "scratch" ? { source: "scratch" } : {}),
				...(mode === "draft" ? { source: "draft" } : {}),
			});
			// A late reply must not close a newer form or resurrect the launch dialog.
			if (!trapRef.current) return forgetWords();
			if ((mode === "run" || mode === "scratch") && onCreateAndRun) {
				onCreateAndRun(task, project);
			} else {
				onClose();
			}
		} catch (err) {
			failSubmit(err);
		}
	}

	function failSubmit(err: unknown) {
		releaseSubmit();
		toast.error(err instanceof AnswerLostError ? t("createTask.noAnswer")
			: t("kanban.failedCreate", { error: gitErrorText(t, err) }), { projectId: project.id });
	}

	async function commit(branch: string | null, mode: SubmitMode) {
		if (isDraftEdit) {
			await saveExistingDraft(branch, mode);
			return;
		}
		await createTaskWithBranch(branch, mode);
	}

	async function handleSubmit(mode: SubmitMode) {
		const trimmed = description.trim();
		// The worktree checkbox is decided by the folder check; submitting before it answers would silently drop it.
		if (pendingBranchChoice || opsInspecting) return;
		if (mode !== "scratch" && mode !== "draft" && !trimmed) return;
		if (mode === "draft" && !(isDraftEdit ? true : hasAnyInput)) return;
		if (mode === "run" && !onCreateAndRun) return;
		if (mode === "scratch" && !onCreateAndRun) return;
		if (reviewNeedsPr && mode !== "draft" && mode !== "scratch") {
			setPrLinkNudge((n) => n + 1);
			prLinkInputRef.current?.focus();
			return;
		}

		if (!beginSubmit(mode)) return;

		// No git workflow, no branch: commit directly with no branch choice. An own
		// worktree starts from the picked branch; the shared folder's own checkout
		// is not a branch this task is continuing, so nothing is asked about it.
		if (gitless) {
			await commit(usesOwnWorktree ? selectedBranch : null, mode);
			return;
		}

		// Parking a draft launches nothing, so the "which branch?" question is
		// deferred to the moment the draft is actually promoted.
		if (mode === "draft") {
			await commit(selectedBranch, mode);
			return;
		}

		// Join the lookup started on open. A fast submit hasn't seen its auto-fill yet.
		const wasAlreadyChecked = projectCurrentBranch !== null;
		let branchInfo = projectCurrentBranch;
		if (!wasAlreadyChecked) {
			try {
				branchInfo = await waitForSave(branchRequest.current ?? loadProjectCurrentBranch());
			} catch (err) {
				branchRequest.current = null;
				failSubmit(err);
				return;
			}
		}
		const effectiveBranch =
			!wasAlreadyChecked && branchInfo && !branchInfo.isBaseBranch && branchInfo.branch
				? branchInfo.branch
				: selectedBranch;

		if (
			effectiveBranch
			&& branchInfo?.branch
			&& !branchInfo.isBaseBranch
			&& effectiveBranch === branchInfo.branch
		) {
			releaseSubmit();
			setPendingBranchChoice(branchInfo.branch);
			setPendingSubmitMode(mode);
			return;
		}

		await commit(effectiveBranch, mode);
	}

	async function handleCreate() {
		await handleSubmit("save");
	}

	async function handleCreateAndRun() {
		await handleSubmit("run");
	}

	async function handleCreateScratch() {
		await handleSubmit("scratch");
	}

	async function handleSaveAsDraft() {
		await handleSubmit("draft");
	}

	function dismissBranchChoice() {
		setPendingBranchChoice(null);
		setPendingSubmitMode(null);
	}

	function handleBranchChoice(branch: string | null) {
		const mode = pendingSubmitMode;
		dismissBranchChoice();
		if (!mode || !beginSubmit(mode)) return;
		void commit(branch, mode);
	}

	function toggleLabelId(labelId: string) {
		setSelectedLabelIds((prev) =>
			prev.includes(labelId) ? prev.filter((id) => id !== labelId) : [...prev, labelId],
		);
	}

	return (
		<div
			data-create-task-modal="true"
			className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 glass-scrim"
			onClick={handleRequestClose}
		>
			{/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}
			<div ref={trapRef} role="dialog" aria-modal="true" aria-labelledby="create-task-modal-title" tabIndex={-1} data-help-id="modal.create-task" className="relative glass-dialog border border-edge rounded-2xl shadow-2xl w-[32.5rem] max-w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto p-5 sm:p-6 space-y-5 outline-none" onClick={(e) => e.stopPropagation()}>
				<div className="flex items-center justify-between">
					<div className="flex items-center gap-1.5">
						<h2 id="create-task-modal-title" className="text-fg text-lg font-semibold">
							{isDraftEdit ? t("createTask.editDraftTitle") : t("createTask.title")}
						</h2>
						<HelpSpot topicId="modal.create-task" className="w-5 h-5 text-base" />
					</div>
					<button
						onClick={handleRequestClose}
						className="text-fg-muted hover:text-fg transition-colors p-1 -mr-1 rounded-lg hover:bg-fg/5"
						aria-label="Close"
					>
						<svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
							<path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
						</svg>
					</button>
				</div>

				{/* Project context — defaults to the board that opened this modal. */}
				<div className="space-y-1.5">
					<label htmlFor={isDraftEdit ? undefined : "create-task-project"} className="text-fg-2 text-sm font-medium">
						{t("createTask.projectLabel")}
					</label>
					{isDraftEdit ? (
						/* The draft already lives on a board — moving it between projects is
						   the card's own action, not a field of this popup. */
						<div className="px-3 py-2 bg-raised border border-edge rounded-xl text-fg-2 text-sm truncate">
							{projectDisplayName(project, t("ops.boardName"))}
						</div>
					) : (
						<Select
							id="create-task-project"
							value={project.id}
							options={availableProjects.map((candidate) => ({
								value: candidate.id,
								label: projectDisplayName(candidate, t("ops.boardName")),
							}))}
							onChange={handleProjectChange}
							inlineSearch
							matchOn="label"
							searchPlaceholder={t("createTask.projectSearch")}
							emptyLabel={t("createTask.projectNoMatch")}
						/>
					)}
				</div>

				{/* Description textarea + drop zone */}
				<div className="relative space-y-1.5">
					<div className="flex items-center min-h-7">
						<label htmlFor="create-task-description" className="text-fg-2 text-sm font-medium">
							{t("createTask.descriptionLabel")}
						</label>
					</div>

					<div
						className="relative"
						onDragOver={handleDragOver}
						onDragEnter={handleDragEnter}
						onDragLeave={handleDragLeave}
						onDrop={handleDrop}
					>
						{isDragging && (
							<div className="absolute inset-0 z-10 flex items-center justify-center rounded-xl border-2 border-dashed border-accent bg-accent/10 pointer-events-none">
								<div className="flex items-center gap-2 text-accent font-medium text-sm">
									<svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
										<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12" />
									</svg>
									{t("images.dropHere")}
								</div>
							</div>
						)}
							<textarea
							id="create-task-description"
							readOnly={creating}
							data-tour-anchor="create-task.prompt"
							ref={textareaRef}
							value={description}
							onChange={(e) => {
								setDescription(e.target.value);
								skillAutocomplete.sync();
							}}
							onSelect={skillAutocomplete.sync}
							onKeyDown={(e) => {
								if (skillAutocomplete.handleKeyDown(e)) return;
								if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
									e.preventDefault();
									if (e.repeat) return;
									if (e.shiftKey && onCreateAndRun) {
										handleCreateAndRun();
									} else {
										handleCreate();
									}
								}
							}}
							onPaste={handlePaste}
							placeholder={t("createTask.descriptionPlaceholder")}
							rows={4}
							className="w-full px-3 py-2.5 bg-elevated border border-edge-active rounded-xl text-fg text-sm placeholder-fg-muted outline-none focus:border-accent/50 transition-colors resize-y min-h-[5rem] max-h-[18.75rem]"
						/>
						{skillAutocomplete.open && (
							<SkillAutocompleteDropdown
								items={skillAutocomplete.items}
								activeIndex={skillAutocomplete.activeIndex}
								onHover={skillAutocomplete.setActiveIndex}
								onSelect={skillAutocomplete.accept}
								invocationPrefix={skillAutocomplete.invocationPrefix}
							/>
						)}
					</div>
					{/* After the textarea in the DOM so Shift+Tab from the description reaches the
					    Project field; drawn back into the label row. */}
					{showAttachButton && (
						<>
							<input
								ref={attachInputRef}
								type="file"
								multiple
								className="hidden"
								tabIndex={-1}
								onChange={handleAttachPicked}
								data-testid="create-task-attach-input"
							/>
							<button
								type="button"
								onClick={() => attachInputRef.current?.click()}
								disabled={attachUploading}
								aria-label={t("images.attachFiles")}
								title={t("images.attachFiles")}
								className="absolute top-0 right-0 !mt-0 flex items-center justify-center w-7 h-7 rounded-lg text-fg-3 hover:text-fg hover:bg-overlay-hover transition-colors disabled:opacity-40"
								data-testid="create-task-attach"
							>
								{attachUploading ? (
									<div className="w-3.5 h-3.5 border-2 border-fg-muted/30 border-t-accent rounded-full animate-spin" />
								) : (
									<span
										className="text-base leading-none"
										style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
									>
										{"\u{F03E2}"}
									</span>
								)}
							</button>
						</>
					)}
					{isPasting && (
						<span className="text-micro text-accent animate-pulse">{t(pasteKind === "text" ? "paste.savingText" : "images.pasting")}</span>
					)}
					<ImageAttachmentsStrip text={description} onRemovePath={handleRemovePath} />
					{(generatedTitle || customTitle) && (
						<div className="text-xs">
							{editingTitle ? (
								<div className="flex items-center gap-1.5">
									<span className="text-fg-3 flex-shrink-0">{t("createTask.generatedTitle")}</span>
									<input
										ref={titleInputRef}
										type="text"
										value={customTitle ?? generatedTitle}
										onChange={(e) => {
											const val = e.target.value;
											// If user clears or matches auto-generated, revert to auto
											if (!val.trim() || val.trim() === generatedTitle) {
												setCustomTitle(null);
											} else {
												setCustomTitle(val);
											}
										}}
										onKeyDown={(e) => {
											if (e.key === "Escape") {
												setEditingTitle(false);
											} else if (e.key === "Enter") {
												setEditingTitle(false);
											}
										}}
										onBlur={() => setEditingTitle(false)}
										className="flex-1 bg-elevated border border-edge-active rounded-md px-2 py-0.5 text-xs text-fg font-medium outline-none focus:border-accent/60 transition-colors"
									/>
									{customTitle && (
										<button
											onMouseDown={(e) => {
												e.preventDefault();
												setCustomTitle(null);
												setEditingTitle(false);
											}}
											className="text-fg-muted hover:text-danger text-dense flex-shrink-0 transition-colors"
											title={t("task.resetTitle")}
										>
											✕
										</button>
									)}
								</div>
							) : (
								<div
									className="group/title flex items-center gap-1.5 cursor-pointer rounded-md px-1.5 py-0.5 -mx-1.5 hover:bg-fg/5 transition-colors"
									onClick={() => {
										setEditingTitle(true);
										setTimeout(() => titleInputRef.current?.focus(), 0);
									}}
								>
									<span className="text-fg-3">{t("createTask.generatedTitle")}</span>
									<span data-testid="create-task-title" className={`font-medium group-hover/title:underline ${customTitle ? "text-accent" : "text-fg-2"}`}>
										{customTitle ?? generatedTitle}
									</span>
									<svg className="w-3 h-3 text-fg-muted opacity-0 group-hover/title:opacity-100 transition-opacity flex-shrink-0" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
										<path strokeLinecap="round" strokeLinejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" />
									</svg>
								</div>
							)}
						</div>
					)}
				</div>

				{/* Task type — the one place a built-in prompt preamble is chosen. It sits
				    directly under the description because that is the field it rewrites;
				    PR review used to live in the branch block, far from its own effect. */}
				<TaskTypePicker
					value={taskType}
					onChange={handleTaskTypeChange}
					reviewAvailable={!gitless}
				/>

				{reviewNeedsPr && (
					<PrReviewLinkField
						inputRef={prLinkInputRef}
						initialUrl={detectedPr?.url ?? ""}
						onResolve={resolvePrIntoReview}
						nudge={prLinkNudge}
					/>
				)}

				{/* Memory notice at the moment the launch decision is made. Informs
				    only — it never gates or disables Create. */}
				<MemoryPressureBanner launchCount={1} />

				{showPrBanner && detectedPr && (
					<div className="flex items-start gap-2.5 rounded-xl border border-accent/30 bg-accent/10 px-3 py-2.5">
						<span
							className="text-accent text-base-lg leading-none mt-0.5 shrink-0"
							style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
						>
							{"\uf407"}
						</span>
						<div className="flex-1 min-w-0">
							<p className="text-sm text-fg-2">
								{t("createTask.prBannerText", { number: String(detectedPr.number) })}
							</p>
							<div className="mt-1.5 flex items-center gap-2">
								<button
									type="button"
									onClick={applyPrFromBanner}
									disabled={prApplying}
									className="px-2.5 py-1 rounded-lg border border-accent/40 bg-accent/15 text-accent text-xs font-medium hover:bg-accent/25 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
								>
									{prApplying ? t("createTask.prResolving") : t("createTask.prBannerSetup")}
								</button>
								<button
									type="button"
									onClick={() => setDismissedPrUrl(detectedPr.url)}
									className="text-fg-3 text-xs hover:text-fg transition-colors"
								>
									{t("createTask.prBannerKeep")}
								</button>
							</div>
						</div>
					</div>
				)}

				{/* Priority selector — compact badge + picker, defaults to P3. */}
				<div className="flex items-center gap-2">
					<span className="text-fg-2 text-sm font-medium">
						{t("priority.label")}
					</span>
					<PriorityBadge priority={priority} onChange={setPriority} size="sm" />
				</div>

				{/* Label selector — compact: only the selected labels show as chips;
				    the picker popover (search / toggle / inline-create) owns the full list. */}
				<div className="space-y-2">
					<span className="text-fg-2 text-sm font-medium">
						{t("labels.taskLabels")}
					</span>
					<div className="flex flex-wrap items-center gap-1.5">
						{selectedLabels.map((label) => (
							<LabelChip
								key={label.id}
								label={label}
								size="sm"
								active
								onRemove={(e) => {
									e.stopPropagation();
									toggleLabelId(label.id);
								}}
							/>
						))}
						<button
							ref={labelAnchorRef}
							type="button"
							onClick={() => setLabelPickerOpen(true)}
							className="inline-flex items-center rounded-full border border-dashed border-edge-active px-2 py-0.5 text-dense font-medium text-fg-3 hover:text-fg hover:bg-fg/5 transition-colors"
							title={t("labels.addLabel")}
						>
							{t("labels.addLabel")}
						</button>
						{labelPickerOpen && labelAnchorRef.current && (
							<LabelPicker
								project={project}
								onCreateLabel={(name) => createProjectLabel({ project, name, dispatch, t })}
								onClose={() => setLabelPickerOpen(false)}
								anchorEl={labelAnchorRef.current}
								selectedIds={selectedLabelIds}
								onToggle={toggleLabelId}
							/>
						)}
					</div>
				</div>

				{/* Epic — optional; a GUI task joins none unless the user picks one. */}
				<div className="space-y-2">
					<label htmlFor="create-task-epic" className="text-fg-2 text-sm font-medium">
						{t("epic.row")}
					</label>
					<div className="max-w-xs" data-testid="create-task-epic">
						<EpicSelect id="create-task-epic" value={epicId} onChange={setEpicId} />
					</div>
				</div>

				{/* Virtual ops: working-folder selector (managed temp dir by default). */}
				{isVirtual ? (
					<div className="space-y-1.5">
						<span className="text-fg-2 text-sm font-medium">{t("ops.create.workDirLabel")}</span>
						<div className="flex gap-2">
							<div className="flex-1 px-3 py-2 bg-raised border border-edge rounded-xl text-sm truncate">
								{opsFolder ? (
									<span className="text-fg font-mono">{opsFolder}</span>
								) : (
									<span className="text-fg-3">{t("ops.create.workDirAuto")}</span>
								)}
							</div>
							{opsFolder && (
								<button
									type="button"
									onClick={() => { setOpsFolder(null); setOpsFolderConflict(false); setOpsRepo(null); opsInspectRef.current++; setOpsInspecting(false); }}
									className="secondary-lift px-3 py-2 border rounded-xl text-fg-2 text-sm transition-colors flex-shrink-0"
								>
									{t("ops.create.workDirReset")}
								</button>
							)}
							<button
								type="button"
								onClick={handlePickOpsFolder}
								className="secondary-lift px-3 py-2 border rounded-xl text-fg-2 text-sm transition-colors flex-shrink-0"
							>
								{t("ops.create.workDirPick")}
							</button>
						</div>
						{opsRepo && opsFolder && (
							<label className="flex items-center gap-2 cursor-pointer select-none text-sm text-fg-2">
								<input
									type="checkbox"
									checked={opsWorktree}
									onChange={(e) => setOpsWorktree(e.target.checked)}
									className="w-4 h-4 rounded accent-accent shrink-0"
									data-testid="create-task-ops-worktree"
								/>
								<span>{opsRepo.defaultBranch ? t("ops.create.worktreeToggle", { base: opsRepo.defaultBranch }) : t("ops.create.worktreeToggleNoBase")}</span>
							</label>
						)}
						{opsFolderConflict && !(opsRepo && opsWorktree) && (
							<p className="text-xs text-amber-500">{t("ops.create.workDirConflict")}</p>
						)}
					</div>
				) : gitless ? (
					<div className="space-y-1.5">
						{offersOwnWorktree ? (
							<WorkspaceModePicker value={usesOwnWorktree} onChange={setOwnWorktree} />
						) : (
							<span className="text-fg-2 text-sm font-medium">{t("ops.create.workDirLabel")}</span>
						)}
						{usesOwnWorktree ? (
							<BranchSelector
								projectId={project.id}
								selectedBranch={selectedBranch}
								onSelectBranch={(branch) => {
									setSelectedBranch(branch);
									setBranchTouched(true);
								}}
								isPrReview={false}
								onPrResolved={() => {}}
							/>
						) : (
							<>
								<div className="px-3 py-2 bg-raised border border-edge rounded-xl text-sm truncate">
									<span className="text-fg font-mono streamer-private" title={project.path}>{project.path}</span>
								</div>
								{opsFolderConflict && (
									<p className="text-xs text-amber-500">{t("createTask.projectFolderShared")}</p>
								)}
							</>
						)}
					</div>
				) : (
					/* Branch selector — collapsible */
					<BranchSelector
						projectId={project.id}
						selectedBranch={selectedBranch}
						onSelectBranch={(branch) => {
							setSelectedBranch(branch);
							setBranchTouched(true);
						}}
						isPrReview={taskType === "pr-review"}
						onPrResolved={() => void handleTaskTypeChange("pr-review")}
					/>
				)}

			{/* Actions */}
				<div className="space-y-2.5 pt-1">
					{confirmDiscard ? (
						<div className="space-y-2.5 bg-danger/10 border border-danger/30 rounded-xl px-3 py-2.5">
							<p className="text-fg-2 text-sm">{t("createTask.discardConfirm")}</p>
							<div className="flex flex-wrap justify-end gap-2">
								<button
									ref={keepEditingRef}
									onClick={() => setConfirmDiscard(false)}
									className="max-w-full [overflow-wrap:anywhere] px-3 py-1.5 text-fg-2 text-sm hover:text-fg hover:bg-overlay-hover transition-colors rounded-lg"
								>
									{t("createTask.keepEditing")}
								</button>
								{/* The one moment work actually gets lost — parking the draft is the
								    likely intent here, so it leads over the destructive exit. */}
								<button
									onClick={handleSaveAsDraft}
									aria-busy={busyMode === "draft"}
									disabled={creating || opsInspecting || !(isDraftEdit || hasAnyInput)}
									data-testid="discard-save-draft"
									className="max-w-full [overflow-wrap:anywhere] px-3 py-1.5 bg-accent-fill text-white text-sm font-medium rounded-lg hover:bg-accent-fill-hover transition-colors disabled:opacity-40 aria-busy:disabled:opacity-100 disabled:cursor-not-allowed"
								>
									{busyMode === "draft" ? t("createTask.creating") : t("createTask.saveAsDraft")}
								</button>
								<button
									onClick={onClose}
									className="max-w-full [overflow-wrap:anywhere] px-3 py-1.5 bg-danger-fill text-white text-sm font-medium rounded-lg hover:bg-danger-fill-hover transition-colors"
								>
									{t("createTask.discard")}
								</button>
							</div>
						</div>
					) : (
						<>
							<div className="flex flex-wrap items-center justify-end gap-2">
								{/* Scratch is the opposite of a draft (launch now, no prompt) and
								    makes no sense on a task that already exists. */}
								{onCreateAndRun && !isDraftEdit && (
									<div className="mr-auto flex flex-col items-start gap-0.5">
										<button
											onClick={handleCreateScratch}
											aria-busy={busyMode === "scratch"}
											disabled={creating || opsInspecting}
											title={t("createTask.scratchHint")}
											className="px-3 py-1.5 bg-elevated border border-edge-active text-fg-2 text-xs font-medium rounded-lg hover:bg-elevated-hover hover:text-fg transition-colors disabled:opacity-40 aria-busy:disabled:opacity-100 disabled:cursor-not-allowed flex items-center gap-1.5"
										>
											<span
												className="text-sm leading-none"
												style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
											>
												{"\u{F018D}"}
											</span>
											{busyMode === "scratch" ? t("createTask.creating") : t("createTask.scratch")}
										</button>
										<span className="text-fg-3 text-micro leading-tight">
											{t("createTask.scratchSubtitle")}
										</span>
									</div>
								)}
								{/* Quietest of the group — parking a draft must never look like the
								    primary action. Available with an empty description so a chosen
								    branch, priority or label set is not lost. */}
								<button
									onClick={handleSaveAsDraft}
									aria-busy={busyMode === "draft"}
									disabled={creating || opsInspecting || !(isDraftEdit || hasAnyInput)}
									title={t("createTask.saveAsDraftHint")}
									data-testid="create-task-save-draft"
									className={`px-3 py-1.5 text-fg-3 text-xs font-medium rounded-lg border border-dashed border-edge-active hover:text-fg hover:bg-fg/5 transition-colors disabled:opacity-40 aria-busy:disabled:opacity-100 disabled:cursor-not-allowed ${isDraftEdit ? "mr-auto" : ""}`}
								>
									{busyMode === "draft" ? t("createTask.creating") : t("createTask.saveAsDraft")}
								</button>
								{onCreateAndRun && (
									<button
										data-tour-anchor="create-task.run"
										onClick={handleCreateAndRun}
										aria-busy={busyMode === "run"}
										disabled={!description.trim() || creating || opsInspecting}
										className="task-anim px-3.5 py-1.5 bg-green-600/90 text-white text-xs font-medium rounded-lg hover:bg-green-500 transition-colors disabled:opacity-40 aria-busy:disabled:opacity-100 disabled:cursor-not-allowed flex items-center gap-1.5"
									>
										<PlayIcon className="w-3 h-3" />
										{busyMode === "run" ? t("createTask.creating") : t("createTask.createAndRun")}
									</button>
								)}
								<button
									onClick={handleCreate}
									aria-busy={busyMode === "save"}
									disabled={!description.trim() || creating || opsInspecting}
									className="px-4 py-1.5 bg-accent-fill text-white text-sm font-semibold rounded-lg hover:bg-accent-fill-hover transition-colors disabled:opacity-40 aria-busy:disabled:opacity-100 disabled:cursor-not-allowed"
								>
									{busyMode === "save" ? t("createTask.creating") : t("createTask.create")}
								</button>
							</div>
							<div className="flex flex-wrap items-center justify-between gap-2 text-micro">
								{onOpenAutomations ? (
									<button
										type="button"
										onClick={() => onOpenAutomations(project)}
										className="text-accent hover:text-accent-emphasis hover:underline transition-colors flex items-center gap-1"
									>
										<span
											className="text-sm-plus leading-none"
											style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
										>
											{"\u{F0150}"}
										</span>
										{t("automations.newTaskLink")}
									</button>
								) : (
									<span />
								)}
								<div className="text-fg-3 text-right">
									{onCreateAndRun
										? t("createTask.submitHintRun")
										: t("createTask.submitHint")}
								</div>
							</div>
						</>
					)}
				</div>
				{pendingBranchChoice && (
					<div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4">
						<div className="w-full max-w-md max-h-full overflow-y-auto rounded-2xl border border-edge glass-dialog p-5 shadow-2xl space-y-4">
							<div className="space-y-2 [overflow-wrap:anywhere]">
								<h3 className="text-fg text-base font-semibold">
									{t("createTask.branchChoiceTitle")}
								</h3>
								<p className="text-fg-2 text-sm">
									{t("createTask.branchChoiceBody", {
										currentBranch: pendingBranchChoice,
										baseBranch,
									})}
								</p>
								<p className="text-fg-3 text-sm">
									{t("createTask.branchChoiceBaseHint", {
										baseBranch,
										baseRef: `origin/${baseBranch}`,
									})}
								</p>
								<p className="text-fg-3 text-sm">
									{t("createTask.branchChoiceRisk")}
								</p>
								{projectCurrentBranch?.isDirty && (
									<p className="text-danger text-sm">
										{t("createTask.branchChoiceDirty")}
									</p>
								)}
							</div>
							<div className="flex flex-wrap justify-end gap-2">
								<button
									type="button"
									onClick={dismissBranchChoice}
									className="max-w-full [overflow-wrap:anywhere] px-3 py-1.5 text-fg-3 text-sm hover:text-fg transition-colors rounded-lg"
								>
									{t("createTask.keepEditing")}
								</button>
								<button
									type="button"
									onClick={() => handleBranchChoice(null)}
									className="max-w-full [overflow-wrap:anywhere] px-3 py-1.5 bg-elevated border border-edge-active text-fg text-sm font-medium rounded-lg hover:bg-elevated-hover transition-colors"
								>
									{t("createTask.branchChoiceBase", { baseBranch })}
								</button>
								<button
									type="button"
									onClick={() => handleBranchChoice(pendingBranchChoice)}
									className="max-w-full [overflow-wrap:anywhere] px-3 py-1.5 bg-accent-fill text-white text-sm font-semibold rounded-lg hover:bg-accent-fill-hover transition-colors"
								>
									{t("createTask.branchChoiceCurrent", { currentBranch: pendingBranchChoice })}
								</button>
							</div>
						</div>
					</div>
				)}
			</div>
		</div>
	);
}

interface TaskTypePickerProps {
	value: TaskTypeChoice;
	onChange: (next: TaskTypeChoice) => void;
	/** False on virtual projects: there is no branch to review, ever. */
	reviewAvailable: boolean;
}

/**
 * Mutually exclusive task types. A radiogroup rather than two toggles, because a
 * task cannot be both a coordinator and a PR review — and "Standard" makes the
 * default state visible instead of implied by two switches being off.
 */
function TaskTypePicker({ value, onChange, reviewAvailable }: TaskTypePickerProps) {
	const t = useT();
	const options = PRESET_TASK_TYPES.filter((type) => type !== "pr-review" || reviewAvailable);
	const labelKey = {
		standard: "createTask.taskTypeStandard",
		coordinator: "createTask.taskTypeCoordinator",
		"pr-review": "createTask.taskTypeReview",
		"board-cleanup": "createTask.taskTypeCleanup",
	} as const;
	const hintKey = {
		standard: "createTask.taskTypeStandardHint",
		coordinator: "createTask.taskTypeCoordinatorHint",
		"pr-review": "createTask.reviewModeHint",
		"board-cleanup": "createTask.taskTypeCleanupHint",
	} as const;

	return (
		<div className="space-y-1.5">
			{/* One flex row, like the Priority row above: the group is inline-flex, so
			    without it the label and the chips share a line with nothing between them. */}
			<div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
			<span className="text-fg-2 text-sm font-medium">{t("createTask.taskType")}</span>
			<div
				role="radiogroup"
				aria-label={t("createTask.taskType")}
				className="inline-flex flex-wrap items-center gap-0.5 rounded-lg border border-edge bg-raised p-0.5"
				onKeyDown={(event) => handleRadioGroupKeys(event, options, value, onChange)}
			>
				{options.map((type) => {
					const active = type === value;
					return (
						<button
							key={type}
							type="button"
							role="radio"
							aria-checked={active}
							data-testid={`task-type-${type}`}
							onClick={() => onChange(type)}
							title={t(hintKey[type])}
							className={`px-3 py-1 text-xs font-semibold rounded-md transition-[background-color,color,transform] active:scale-[0.96] ${
								active ? "bg-accent-fill text-white" : "text-fg-3 hover:text-fg hover:bg-elevated"
							}`}
						>
							{t(labelKey[type])}
						</button>
					);
				})}
			</div>
			</div>
			<p className="text-xs text-fg-3">
				{t(hintKey[value])}
			</p>
		</div>
	);
}

const WORKSPACE_MODES = [false, true] as const;

/**
 * Where a task of a gitless git project runs: the shared project folder, or a
 * worktree of its own. A radiogroup like the task type, so the default is visible.
 */
function WorkspaceModePicker({ value, onChange }: { value: boolean; onChange: (ownWorktree: boolean) => void }) {
	const t = useT();
	const labelKey = (own: boolean) => own ? "createTask.workspaceOwnWorktree" : "createTask.workspaceProjectFolder";
	return (
		<div className="space-y-1.5">
			<div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
				<span className="text-fg-2 text-sm font-medium">{t("ops.create.workDirLabel")}</span>
				<div
					role="radiogroup"
					aria-label={t("ops.create.workDirLabel")}
					className="inline-flex items-center gap-0.5 rounded-lg border border-edge bg-raised p-0.5"
					onKeyDown={(event) => handleRadioGroupKeys(event, WORKSPACE_MODES, value, onChange)}
				>
					{WORKSPACE_MODES.map((own) => {
						const active = own === value;
						return (
							<button
								key={String(own)}
								type="button"
								role="radio"
								aria-checked={active}
								data-testid={own ? "workspace-own-worktree" : "workspace-project-folder"}
								onClick={() => onChange(own)}
								className={`px-3 py-1 text-xs font-semibold rounded-md transition-[background-color,color,transform] active:scale-[0.96] ${
									active ? "bg-accent-fill text-white" : "text-fg-3 hover:text-fg hover:bg-elevated"
								}`}
							>
								{t(labelKey(own))}
							</button>
						);
					})}
				</div>
			</div>
			<p className="text-xs text-fg-3">
				{t(value ? "createTask.workspaceOwnWorktreeHint" : "createTask.workspaceProjectFolderHint")}
			</p>
		</div>
	);
}

interface PrReviewLinkFieldProps {
	inputRef: React.RefObject<HTMLInputElement | null>;
	/** A PR link already sitting in the description, so it is not pasted twice. */
	initialUrl: string;
	onResolve: (url: string) => Promise<string | null>;
	/** Changes when a save was refused for want of a link: resolve it, or say what is missing. */
	nudge: number;
}

type PrResolveResponse = Awaited<ReturnType<typeof api.request.resolvePrUrl>>;

/** What to tell the user when a PR link does not resolve — the cause and the fix, not gh's stderr. */
function prFailureMessage(result: PrResolveResponse, t: ReturnType<typeof useT>): string {
	switch (result.reason) {
		case "gh-missing":
			return t("createTask.prFailGhMissing");
		case "gh-auth":
			return t("createTask.prFailGhAuth");
		case "no-github-remote":
			return t("createTask.prFailNoGithubRemote");
		case "foreign-repo":
			return t("createTask.prFailForeignRepo", { prRepo: result.prRepo ?? "", projectRepo: result.projectRepo ?? "" });
		case "fork-fetch":
			return t("createTask.prFailForkFetch");
		case "origin-fetch":
			return t("createTask.prFailOriginFetch", { error: result.error ?? "" });
		case "not-found":
			return t("createTask.prFailNotFound");
		default:
			return t("createTask.prResolveFailed", { error: result.error || "" });
	}
}

/**
 * Where a PR review gets its code. Shown only while the review has no branch —
 * once the link resolves, the branch picker below carries the checked-out branch.
 */
function PrReviewLinkField({ inputRef, initialUrl, onResolve, nudge }: PrReviewLinkFieldProps) {
	const t = useT();
	const [url, setUrl] = useState(initialUrl);
	const [resolving, setResolving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const pr = parsePrUrl(url);

	async function resolve(value: string) {
		if (resolving) return;
		const match = parsePrUrl(value);
		if (!match) {
			setError(t(value.trim() ? "createTask.prLinkInvalid" : "createTask.prLinkMissing"));
			return;
		}
		setResolving(true);
		setError(null);
		const failure = await onResolve(match.url);
		setResolving(false);
		if (failure) setError(failure);
	}

	const latestResolve = useRef(resolve);
	latestResolve.current = resolve;
	const latestUrl = useRef(url);
	latestUrl.current = url;
	useEffect(() => {
		if (nudge > 0) void latestResolve.current(latestUrl.current);
	}, [nudge]);

	return (
		<div className="space-y-1.5" data-testid="pr-review-link">
			<label htmlFor="pr-review-link-input" className="block text-fg-2 text-sm font-medium">
				{t("createTask.prLinkLabel")}
			</label>
			<div className="flex gap-2">
				<input
					id="pr-review-link-input"
					ref={inputRef}
					type="url"
					inputMode="url"
					autoComplete="off"
					spellCheck={false}
					value={url}
					onChange={(e) => { setUrl(e.target.value); setError(null); }}
					// A pasted link is the whole intent — resolve it without a second click.
					onPaste={(e) => {
						const pasted = e.clipboardData.getData("text").trim();
						if (parsePrUrl(pasted)) {
							e.preventDefault();
							setUrl(pasted);
							void resolve(pasted);
						}
					}}
					onKeyDown={(e) => {
						if (e.key === "Enter" && !e.metaKey && !e.ctrlKey) {
							e.preventDefault();
							void resolve(url);
						}
					}}
					placeholder="https://github.com/owner/repo/pull/123"
					aria-invalid={!!error || undefined}
					aria-describedby="pr-review-link-hint"
					className="flex-1 min-w-0 px-3 py-2 bg-elevated border border-edge-active rounded-xl text-fg text-sm placeholder-fg-muted outline-none focus:border-accent/50 transition-colors"
				/>
				<button
					type="button"
					onClick={() => void resolve(url)}
					disabled={resolving}
					className="px-3 py-2 bg-accent/15 border border-accent/40 rounded-xl text-accent text-xs font-medium hover:bg-accent/25 transition-[background-color,transform] active:scale-[0.96] disabled:opacity-40 disabled:cursor-not-allowed shrink-0"
				>
					{resolving ? t("createTask.prResolving") : t("createTask.prLinkLoad")}
				</button>
			</div>
			<p id="pr-review-link-hint" className={`text-xs ${error ? "text-danger" : "text-fg-3"}`} role={error ? "alert" : undefined}>
				{error
					? error
					: url.trim() && !pr
						? t("createTask.prLinkInvalid")
						: t("createTask.prLinkHint")}
			</p>
		</div>
	);
}

export default CreateTaskModal;
