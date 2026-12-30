import { useState, useEffect, useRef, useCallback, useMemo, type Dispatch } from "react";
import { TaskDescriptionMarkdown } from "./pr-review/markdown";
import { toast } from "../toast";
import TaskOriginRow from "./TaskOriginRow";
import TaskEpicRow from "./TaskEpicRow";
import { useEscapeKey } from "../hooks/useEscapeKey";
import type { Project, Task, TaskPriority, TaskStatus } from "../../shared/types";
import { titleFromDescription, getAllowedTransitions, getTaskTitle, taskOrigin } from "../../shared/types";
import { useStatusColors } from "../hooks/useStatusColors";
import LabelChip from "./LabelChip";
import LabelPicker from "./LabelPicker";
import MoveToProjectPicker from "./MoveToProjectPicker";
import PriorityBadge from "./PriorityBadge";
import { ImageAttachmentsStrip } from "./ImageAttachmentsStrip";
import { TaskDetailNoteActionsContext } from "../task-detail-sections/builtins";
import { addedNoteId } from "./NoteItem";
import { TaskDetailMain, TaskDetailMeta, useTaskDetailEntries } from "../task-detail-sections/TaskDetailSections";
import TaskArtifacts from "./task-info-panel/TaskArtifacts";
import TaskSharedImages from "./task-info-panel/TaskSharedImages";
import TaskTerminalBackendRow from "./TaskTerminalBackendRow";
import type { AppAction, Route } from "../state";
import { api } from "../rpc";
import { useWholeTask } from "../finished-task-details";
import { confirm } from "../confirm";
import { useT } from "../i18n";
import { createProjectLabel } from "../utils/createProjectLabel";
import HelpSpot from "./HelpSpot";
import { getStatusLabel } from "../utils/statusLabel";
import { moveTaskToStatus } from "../utils/moveTaskToStatus";
import { trackEvent } from "../analytics";
import { agentTelemetryId } from "../../shared/telemetry-agent";
import { useFocusTrap } from "../utils/useFocusTrap";
import { useClipboardPaste } from "../hooks/useClipboardPaste";
import { useFileDrop } from "../hooks/useFileDrop";
import { removeImagePath } from "../utils/imageAttachments";
import { PlayIcon } from "./TaskIcons";
import { isTouchPrimary, modifierLabel } from "../utils/platform";
import { setTaskPriority } from "../utils/setTaskPriority";
import { forgetUnsentEdit, hasUnsentEdit, openUnsentEdit, type UnsentEdit, useUnsentEdit } from "../unsent-edits";
import { startErrorMessage } from "../utils/preparationFailureMessage";

interface TaskDetailModalProps {
	task: Task;
	project: Project;
	dispatch: Dispatch<AppAction>;
	onClose: () => void;
	/** Opens the task workspace from a terminal-state confirmation card. */
	onOpenTask?: () => void;
	/** Opens the LaunchVariantsModal to start a todo task (agent + variant picker).
	 *  Absent on surfaces that only ever open the modal for a running task. */
	onLaunchVariants?: (task: Task, targetStatus: TaskStatus) => void;
	/** Opens straight into title editing — the context menu's "Rename…". */
	autoRename?: boolean;
	/** Makes the "Created by" parent a link; plain text without it. */
	navigate?: (route: Route) => void;
}

function TaskDetailModal({ task, project, dispatch, onClose, onOpenTask, onLaunchVariants, autoRename, navigate }: TaskDetailModalProps) {
	const t = useT();
	const detailsLoading = useWholeTask(task);
	const statusColors = useStatusColors();
	const trapRef = useFocusTrap<HTMLDivElement>();
	const navigateAway = navigate ? (route: Route) => { onClose(); navigate(route); } : undefined;
	const isTodo = task.status === "todo";
	const isArchived = task.status === "completed" || task.status === "cancelled";
	const [isEditing, setIsEditing] = useState(false);
	const [editValue, setEditValue] = useState(task.description);
	const [edit, setEdit] = useState<UnsentEdit<string> | null>(null);
	useUnsentEdit(isEditing ? edit : null, editValue, task.description);
	const [focusNoteId, setFocusNoteId] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);
	const [statusMenuOpen, setStatusMenuOpen] = useState(false);
	const [movingStatus, setMovingStatus] = useState(false);
	const [isRenaming, setIsRenaming] = useState(false);
	const [renameValue, setRenameValue] = useState("");
	const [renameSaving, setRenameSaving] = useState(false);
	const [pickerOpen, setPickerOpen] = useState(false);
	const [moveOpen, setMoveOpen] = useState(false);
	const [moving, setMoving] = useState(false);
	const [deleting, setDeleting] = useState(false);
	const textareaRef = useRef<HTMLTextAreaElement>(null);
	const renameInputRef = useRef<HTMLInputElement>(null);
	const pickerAnchorRef = useRef<HTMLButtonElement>(null);
	const moveAnchorRef = useRef<HTMLButtonElement>(null);

	useEscapeKey(() => {
		if (moveOpen) {
			setMoveOpen(false);
		} else if (pickerOpen) {
			setPickerOpen(false);
		} else if (statusMenuOpen) {
			setStatusMenuOpen(false);
		} else if (isRenaming) {
			setIsRenaming(false);
		} else if (isEditing) {
			stopEditing();
		} else {
			onClose();
		}
	});

	useEffect(() => {
		if (isEditing) {
			setTimeout(() => {
				const el = textareaRef.current;
				if (!el) return;
				el.focus();
				el.setSelectionRange(el.value.length, el.value.length);
			}, 0);
		}
	}, [isEditing]);

	function handleStartEdit() {
		// A finished task just put back in To Do may still lack its description: saving would replace the real one.
		if (task.cardOnly) return;
		const next = openUnsentEdit(task.id, "description", task.description);
		setEdit(next);
		setEditValue(next.left ?? task.description);
		setIsEditing(true);
	}

	/** Saved or cancelled: nothing of this edit comes back. */
	function stopEditing() {
		forgetUnsentEdit(edit);
		setIsEditing(false);
	}

	// An edit cut off by a restart opens by itself: nobody remembers which task it was in.
	const canEdit = isTodo && !task.cardOnly;
	useEffect(() => {
		if (canEdit && hasUnsentEdit(task.id, "description", task.description)) handleStartEdit();
	}, [task.id, canEdit]); // eslint-disable-line react-hooks/exhaustive-deps

	// Insert an uploaded/pasted path into the edit textarea at the caret, mirroring
	// CreateTaskModal so editing a todo task supports drag-drop and paste image upload.
	const insertPathAtCursor = useCallback((path: string) => {
		setEditValue((prev) => {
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

	const handleRemovePath = useCallback((path: string) => {
		setEditValue((prev) => removeImagePath(prev, path));
	}, []);

	const { handlePaste, isPasting, pasteKind } = useClipboardPaste(project.id, insertPathAtCursor);
	const { handleDragOver, handleDragEnter, handleDragLeave, handleDrop, isDragging } = useFileDrop(project.id, insertPathAtCursor, task.id);

	async function handleSetPriority(priority: TaskPriority) {
		await setTaskPriority({ taskId: task.id, projectId: project.id }, priority, t, dispatch);
	}

	/** Resolves to the task as persisted after the save, or null when saving failed. */
	async function handleSave(): Promise<Task | null> {
		const trimmed = editValue.trim();
		if (!trimmed || trimmed === task.description) {
			stopEditing();
			return task;
		}
		setSaving(true);
		try {
			const updated = await api.request.editTask({
				taskId: task.id,
				projectId: project.id,
				description: trimmed,
			});
			dispatch({ type: "updateTask", task: updated });
			trackEvent("task_edited");
			stopEditing();
			return updated;
		} catch (err) {
			toast.error(t("task.failedEdit", { error: String(err) }), { taskId: task.id });
			return null;
		} finally {
			setSaving(false);
		}
	}

	function handleStartRename() {
		setRenameValue(getTaskTitle(task));
		setIsRenaming(true);
		setTimeout(() => renameInputRef.current?.focus(), 0);
	}

	/** An auto title is the description's first line, so on a todo task clicking it edits the
	 *  description the agent receives; the pencil still sets a custom title. */
	function handleTitleClick() {
		if (isTodo && !task.customTitle) handleStartEdit();
		else handleStartRename();
	}

	// Opened from "Rename…": land in the title editor, not on the modal body.
	useEffect(() => {
		if (autoRename) handleStartRename();
	}, [autoRename]);

	/** Resolves to false when saving failed, so callers can keep the editor open. */
	async function handleRenameSave(): Promise<boolean> {
		const trimmed = renameValue.trim();
		if (!trimmed || trimmed === getTaskTitle(task)) {
			setIsRenaming(false);
			return true;
		}
		setRenameSaving(true);
		try {
			const updated = await api.request.renameTask({
				taskId: task.id,
				projectId: project.id,
				customTitle: trimmed,
			});
			dispatch({ type: "updateTask", task: updated });
			trackEvent("task_renamed");
			setIsRenaming(false);
			return true;
		} catch (err) {
			toast.error(t("task.failedRename", { error: String(err) }), { taskId: task.id });
			return false;
		} finally {
			setRenameSaving(false);
		}
	}

	async function handleResetTitle() {
		setRenameSaving(true);
		try {
			const updated = await api.request.renameTask({
				taskId: task.id,
				projectId: project.id,
				customTitle: null,
			});
			dispatch({ type: "updateTask", task: updated });
			setIsRenaming(false);
		} catch (err) {
			toast.error(t("task.failedRename", { error: String(err) }), { taskId: task.id });
		}
		setRenameSaving(false);
	}

	function handleRenameKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
		if (e.key === "Escape") {
			e.preventDefault();
			setIsRenaming(false);
		} else if (e.key === "Enter") {
			e.preventDefault();
			handleRenameSave();
		}
	}

	function handleEditKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
		if (e.key === "Escape") {
			e.preventDefault();
			stopEditing();
		} else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
			e.preventDefault();
			handleSave();
		}
	}

	async function handleMoveToCustomColumn(customColumnId: string) {
		setMovingStatus(true);
		setStatusMenuOpen(false);
		try {
			const updated = await api.request.moveTaskToCustomColumn({
				taskId: task.id,
				projectId: project.id,
				customColumnId,
			});
			dispatch({ type: "updateTask", task: updated });
			trackEvent("task_moved", { from_status: task.status, to_status: "custom", agent_name: agentTelemetryId(task.agentId) });
			onClose();
		} catch (err) {
			toast.error(t("task.failedMove", { error: startErrorMessage(err, t) }), { taskId: task.id });
		}
		setMovingStatus(false);
	}

	async function handleStatusMove(newStatus: TaskStatus) {
		setStatusMenuOpen(false);
		await moveTaskToStatus({
			task,
			project,
			newStatus,
			dispatch,
			t,
			onOpenTask,
			afterOptimistic: () => onClose(),
		});
	}

	// ---- Footer action handlers (todo) ----

	/** Start the task: close this modal and hand off to the launch-variants flow.
	 *  An open description edit is saved first, so the agent never gets the stale text. */
	async function handleRun() {
		if (!onLaunchVariants) return;
		const launchTask = isEditing ? await handleSave() : task;
		if (!launchTask) return;
		onClose();
		onLaunchVariants(launchTask, "in-progress");
	}

	/** The close button saves an open title or description edit first; a failed save keeps the modal open. */
	async function handleCloseButton() {
		if (isRenaming && !(await handleRenameSave())) return;
		if (isEditing && !(await handleSave())) return;
		onClose();
	}

	async function handleDelete() {
		const confirmed = await confirm({
			title: t("task.delete"),
			message: t("task.confirmDelete", { title: getTaskTitle(task) }),
			confirmLabel: t("task.deleteConfirmLabel"),
			danger: true,
		});
		if (!confirmed) return;
		setDeleting(true);
		try {
			await api.request.deleteTask({ taskId: task.id, projectId: project.id });
			dispatch({ type: "removeTask", taskId: task.id });
			trackEvent("task_deleted");
			onClose();
		} catch (err) {
			toast.error(t("task.failedDelete", { error: String(err) }), { taskId: task.id });
			setDeleting(false);
		}
	}

	async function handleMoveToProject(target: Project) {
		setMoveOpen(false);
		setMoving(true);
		try {
			await api.request.moveTaskToProject({
				taskId: task.id,
				fromProjectId: project.id,
				toProjectId: target.id,
			});
			dispatch({ type: "removeTask", taskId: task.id });
			trackEvent("task_moved_to_project");
			toast.success(t("task.movedToProject", { project: target.name }));
			onClose();
		} catch (err) {
			toast.error(t("task.failedMoveToProject", { error: String(err) }), { taskId: task.id });
			setMoving(false);
		}
	}

	async function handleRemoveLabel(labelId: string) {
		try {
			const updated = await api.request.setTaskLabels({
				taskId: task.id,
				projectId: project.id,
				labelIds: (task.labelIds ?? []).filter((id) => id !== labelId),
			});
			dispatch({ type: "updateTask", task: updated });
		} catch (err) {
			toast.error(t("labels.failedSetLabels", { error: String(err) }), { taskId: task.id });
		}
	}

	async function handleToggleLabel(labelId: string) {
		const ids = task.labelIds ?? [];
		const newIds = ids.includes(labelId)
			? ids.filter((id) => id !== labelId)
			: [...ids, labelId];
		try {
			const updated = await api.request.setTaskLabels({
				taskId: task.id,
				projectId: project.id,
				labelIds: newIds,
			});
			dispatch({ type: "updateTask", task: updated });
		} catch (err) {
			toast.error(t("labels.failedSetLabels", { error: String(err) }), { taskId: task.id });
		}
	}

	// ---- Notes handlers ----

	async function handleAddNote() {
		try {
			const updated = await api.request.addTaskNote({
				taskId: task.id,
				projectId: project.id,
				content: "",
				source: "user",
			});
			setFocusNoteId(addedNoteId(task.notes, updated.notes));
			dispatch({ type: "updateTask", task: updated });
		} catch (err) {
			toast.error(t("notes.failedAdd", { error: String(err) }), { taskId: task.id });
		}
	}

	async function handleUpdateNote(noteId: string, content: string) {
		try {
			const updated = await api.request.updateTaskNote({
				taskId: task.id,
				projectId: project.id,
				noteId,
				content,
			});
			dispatch({ type: "updateTask", task: updated });
		} catch (err) {
			console.error("Failed to auto-save note:", err);
		}
	}

	async function handleDeleteNote(noteId: string) {
		try {
			const updated = await api.request.deleteTaskNote({
				taskId: task.id,
				projectId: project.id,
				noteId,
			});
			dispatch({ type: "updateTask", task: updated });
		} catch (err) {
			toast.error(t("notes.failedDelete", { error: String(err) }), { taskId: task.id });
		}
	}

	const color = statusColors[task.status];
	const generatedTitle = editValue.trim() ? titleFromDescription(editValue) : "";
	const descriptionDirty = isEditing && !!editValue.trim() && editValue.trim() !== task.description.trim();
	// Touch has no Esc, so it keeps an explicit way to throw an edit away.
	const touch = isTouchPrimary();
	const runLabel = descriptionDirty ? t("task.saveAndRun") : t("task.run");
	const assignedLabels = (task.labelIds ?? [])
		.map((id) => (project.labels ?? []).find((l) => l.id === id))
		.filter(Boolean) as NonNullable<typeof project.labels>[number][];

	if (isArchived) {
		return <ArchivedView
			task={task}
			detailsLoading={detailsLoading}
			project={project}
			color={color}
			onSetPriority={handleSetPriority}
			statusMenuOpen={statusMenuOpen}
			setStatusMenuOpen={setStatusMenuOpen}
			movingStatus={movingStatus}
			onStatusMove={handleStatusMove}
			onMoveToCustomColumn={handleMoveToCustomColumn}
			onAddNote={handleAddNote}
			onUpdateNote={handleUpdateNote}
			onDeleteNote={handleDeleteNote}
			focusNoteId={focusNoteId}
			onClose={onClose}
			navigate={navigateAway}
		/>;
	}

	return (
		<div
			className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 glass-scrim"
			onClick={(e) => e.stopPropagation()}
			onMouseDown={(e) => {
				if (e.target === e.currentTarget && !isEditing) onClose();
			}}
		>
			<div
				ref={trapRef}
				role="dialog"
				aria-modal="true"
				aria-labelledby="task-detail-title"
				tabIndex={-1}
				className="glass-dialog border border-edge rounded-2xl shadow-2xl w-[35rem] max-h-[80vh] flex flex-col outline-none"
			>
				{/* Header */}
				<div className="flex items-center justify-between px-6 pt-5 pb-3">
					<div className="flex items-center gap-3">
						<span className="text-fg-muted text-xs font-mono">#{task.seq}</span>
						<PriorityBadge priority={task.priority} onChange={handleSetPriority} size="sm" />
						<div className="flex items-center gap-2 px-2.5 py-1 rounded-lg bg-fg/5">
							<div
								className="w-2 h-2 rounded-full flex-shrink-0"
								style={{ background: color }}
							/>
							<span className="text-xs text-fg-2">
								{getStatusLabel(task.status, t, project)}
							</span>
						</div>
						<HelpSpot topicId="modal.task-detail" />
					</div>
					<button
						onClick={handleCloseButton}
						className="w-7 h-7 flex items-center justify-center rounded-lg text-fg-3 hover:text-fg hover:bg-fg/8 transition-colors"
						title={t("task.close")}
					>
						<svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
							<path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
						</svg>
					</button>
				</div>

				{/* Content */}
				<div className={`px-6 overflow-y-auto flex-1 ${isEditing ? "" : "pb-5"}`}>
					<div className="mb-3 grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-1.5 text-xs">
						{taskOrigin(task).kind !== "user" && <TaskOriginRow task={task} testId="task-detail-origin" navigate={navigateAway} />}
						<TaskEpicRow task={task} testId="task-detail-epic" />
					</div>
					{/* Title with rename */}
					{isRenaming ? (
						<div className="mb-4 space-y-1.5">
							<input
								ref={renameInputRef}
								type="text"
								value={renameValue}
								onChange={(e) => setRenameValue(e.target.value)}
								onKeyDown={handleRenameKeyDown}
								className="w-full bg-elevated border border-edge-active rounded-lg px-3 py-2 text-base text-fg font-semibold leading-relaxed outline-none focus:border-accent/60 transition-colors"
								disabled={renameSaving}
							/>
							<div className="flex items-center justify-between">
								<span className="text-xs text-fg-muted">{touch ? t("task.closingSavesHint") : t("task.renameHint")}</span>
								<div className="flex gap-1.5">
									{touch && (
										<button
											onClick={() => setIsRenaming(false)}
											className="text-xs px-2.5 py-1 rounded-lg text-fg-2 hover:bg-fg/8 transition-colors"
											disabled={renameSaving}
										>
											{t("task.editCancel")}
										</button>
									)}
									{task.customTitle && (
										<button
											onClick={handleResetTitle}
											className="text-xs px-2.5 py-1 rounded-lg text-fg-3 hover:text-danger hover:bg-danger/10 transition-colors"
											disabled={renameSaving}
										>
											{t("task.resetTitle")}
										</button>
									)}
								</div>
							</div>
						</div>
					) : (
						<div className="group/title flex items-start gap-2 mb-4">
							<div
								id="task-detail-title"
								className={`text-fg text-base font-semibold leading-relaxed flex-1 ${!isEditing ? "cursor-pointer hover:text-fg-2" : ""}`}
								onClick={!isEditing ? handleTitleClick : undefined}
								title={!isEditing && isTodo && !task.customTitle ? t("task.autoTitleEditsDescription") : undefined}
							>
								{isEditing && !task.customTitle ? (generatedTitle || task.title) : getTaskTitle(task)}
							</div>
							{!isEditing && (
								<button
									onClick={handleStartRename}
									className="flex-shrink-0 mt-0.5 text-fg-muted hover:text-fg p-1 rounded-md hover:bg-fg/8 transition-[color,background-color]"
									title={t("task.renameTitle")}
								>
									<svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
										<path strokeLinecap="round" strokeLinejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" />
									</svg>
								</button>
							)}
						</div>
					)}

					{/* Description */}
					<div className="space-y-2">
						<div className="flex items-center justify-between">
							<span className="text-fg-3 text-xs font-medium uppercase tracking-wider">
								{t("task.descriptionLabel")}
							</span>
							{isTodo && !isEditing && !isRenaming && (
								<button
									onClick={handleStartEdit}
									className="text-xs text-accent hover:text-accent-emphasis transition-colors font-medium"
								>
									{t("task.edit")}
								</button>
							)}
						</div>

						{isEditing ? (
							<div className="space-y-2">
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
										ref={textareaRef}
										value={editValue}
										onChange={(e) => setEditValue(e.target.value)}
										onKeyDown={handleEditKeyDown}
										onPaste={handlePaste}
										rows={8}
										className="w-full bg-elevated border border-edge-active rounded-xl px-3 py-2.5 text-sm text-fg leading-relaxed resize-y outline-none focus:border-accent/60 transition-colors min-h-[7.5rem] max-h-[25rem]"
										disabled={saving}
									/>
								</div>
								{isPasting && (
									<span className="text-micro text-accent animate-pulse">{t(pasteKind === "text" ? "paste.savingText" : "images.pasting")}</span>
								)}
								<ImageAttachmentsStrip text={editValue} onRemovePath={handleRemovePath} />
								{!task.customTitle && generatedTitle && generatedTitle !== editValue.trim() && (
									<div className="text-fg-3 text-xs">
										{t("createTask.generatedTitle")}{" "}
										<span className="text-fg-2 font-medium">{generatedTitle}</span>
									</div>
								)}
								{/* Pinned to the scroll area's bottom edge so the hint stays in view. Spans the full scroll
								    width so it covers the textarea's focus outline, and owns the area's pb-5. */}
								<div className="sticky bottom-0 -mx-6 px-6 pb-5 pt-2 bg-overlay flex items-center" data-testid="description-edit-hint">
									<span className="text-xs text-fg-muted">
										{touch ? t("task.closingSavesHint") : t("task.editHint", { mod: modifierLabel() })}
									</span>
									{touch && (
										<button
											onClick={() => stopEditing()}
											className="ml-auto text-xs px-2.5 py-1 rounded-lg text-fg-2 hover:bg-fg/8 transition-colors"
											disabled={saving}
										>
											{t("task.editCancel")}
										</button>
									)}
								</div>
							</div>
						) : (
							<TaskDescriptionMarkdown body={task.description} projectId={task.projectId} taskId={task.id} />
						)}
					</div>

					{!isEditing && <TaskTerminalBackendRow task={task} project={project} dispatch={dispatch} />}
				</div>

				{/* Footer — actions for a not-yet-started task */}
				{isTodo && (
					<div className="flex-shrink-0 border-t border-edge px-6 py-4 space-y-3">
						{/* Labels */}
						<div className="flex flex-wrap items-center gap-1.5">
							{assignedLabels.map((label) => (
								<LabelChip
									key={label.id}
									label={label}
									size="xs"
									onRemove={(e) => {
										e.stopPropagation();
										handleRemoveLabel(label.id);
									}}
								/>
							))}
							<button
								ref={pickerAnchorRef}
								type="button"
								onClick={() => setPickerOpen(true)}
								className="flex flex-shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-fg-3 transition-colors hover:bg-fg/8 hover:text-fg"
							>
								{t("labels.addLabel")}
							</button>
							{pickerOpen && pickerAnchorRef.current && (
								<LabelPicker
									project={project}
									onCreateLabel={(name) => createProjectLabel({ project, name, dispatch, t, taskId: task.id })}
									onClose={() => setPickerOpen(false)}
									anchorEl={pickerAnchorRef.current}
									selectedIds={task.labelIds ?? []}
									onToggle={handleToggleLabel}
								/>
							)}
						</div>

						{/* Primary + destructive actions */}
						<div className="flex items-center justify-between">
							<div className="flex items-center gap-1">
								<button
									onClick={handleDelete}
									disabled={deleting || moving}
									className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-fg-3 transition-colors hover:bg-danger/10 hover:text-danger disabled:opacity-50"
								>
									{t("task.delete")}
								</button>
								<div className="relative">
									<button
										ref={moveAnchorRef}
										onClick={() => setMoveOpen((v) => !v)}
										disabled={deleting || moving}
										aria-haspopup="dialog"
										aria-expanded={moveOpen}
										className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-fg-3 transition-colors hover:bg-fg/8 hover:text-fg disabled:opacity-50"
									>
										{t("task.moveToProject")}
									</button>
									{moveOpen && moveAnchorRef.current && (
										<MoveToProjectPicker
											currentProjectId={project.id}
											anchorEl={moveAnchorRef.current}
											onSelect={handleMoveToProject}
											onClose={() => setMoveOpen(false)}
										/>
									)}
								</div>
							</div>
							{onLaunchVariants && (
								<button
									onClick={handleRun}
									disabled={deleting || moving || saving || (isEditing && !editValue.trim())}
									className="task-anim flex items-center gap-1.5 rounded-lg bg-green-600 px-4 py-2 text-sm font-semibold text-white shadow-sm shadow-green-900/30 transition-colors hover:bg-green-500 disabled:opacity-50"
									title={runLabel}
								>
									<PlayIcon className="h-3.5 w-3.5" />
									{runLabel}
								</button>
							)}
						</div>
					</div>
				)}
			</div>
		</div>
	);
}

// ---- Full-screen archived task view ----

interface ArchivedViewProps {
	task: Task;
	/** The browser board holds only the task's card; the sections wait for the rest. */
	detailsLoading: boolean;
	project: Project;
	color: string;
	statusMenuOpen: boolean;
	setStatusMenuOpen: (open: boolean) => void;
	movingStatus: boolean;
	onStatusMove: (status: TaskStatus) => void;
	onMoveToCustomColumn: (customColumnId: string) => void;
	onAddNote: () => void;
	onUpdateNote: (noteId: string, content: string) => void;
	onDeleteNote: (noteId: string) => void;
	focusNoteId: string | null;
	onClose: () => void;
	navigate?: (route: Route) => void;
	onSetPriority: (priority: TaskPriority) => void;
}

function ArchivedView({
	task, detailsLoading, project, color, onSetPriority,
	statusMenuOpen, setStatusMenuOpen,
	movingStatus, onStatusMove, onMoveToCustomColumn,
	onAddNote, onUpdateNote, onDeleteNote, focusNoteId,
	onClose, navigate,
}: ArchivedViewProps) {
	const t = useT();
	const statusColors = useStatusColors();
	const menuRef = useRef<HTMLDivElement>(null);
	const trapRef = useFocusTrap<HTMLDivElement>();
	const entries = useTaskDetailEntries();
	const scope = useMemo(() => ({ task, project, navigate }), [task, project, navigate]);
	const noteActions = useMemo(
		() => ({ onAddNote, onUpdateNote, onDeleteNote, focusNoteId }),
		[onAddNote, onUpdateNote, onDeleteNote, focusNoteId],
	);

	// Close status menu on click outside
	useEffect(() => {
		if (!statusMenuOpen) return;
		function handleClick(e: MouseEvent) {
			if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
				setStatusMenuOpen(false);
			}
		}
		document.addEventListener("mousedown", handleClick);
		return () => document.removeEventListener("mousedown", handleClick);
	}, [statusMenuOpen, setStatusMenuOpen]);

	const labels = (task.labelIds ?? [])
		.map((id) => (project.labels ?? []).find((l) => l.id === id))
		.filter(Boolean) as NonNullable<typeof project.labels>[number][];

	return (
		<TaskDetailNoteActionsContext.Provider value={noteActions}>
		<div
			className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 glass-scrim"
			data-testid="archived-task-modal"
			onClick={(e) => e.stopPropagation()}
			onMouseDown={(e) => {
				if (e.target === e.currentTarget) onClose();
			}}
		>
			<div
				ref={trapRef}
				role="dialog"
				aria-modal="true"
				aria-labelledby="archived-task-title"
				tabIndex={-1}
				className="glass-dialog border border-edge rounded-2xl shadow-2xl w-[90vw] max-w-4xl max-h-[90vh] flex flex-col outline-none"
			>
				{/* Header */}
				<div className="flex items-center justify-between px-6 pt-5 pb-3 border-b border-edge">
					<div className="flex items-center gap-3">
						<span className="text-fg-muted text-xs font-mono">#{task.seq}</span>
						<PriorityBadge priority={task.priority} onChange={onSetPriority} size="sm" />

						{/* Status badge with dropdown */}
						<div className="relative" ref={menuRef}>
							<button
								onClick={() => setStatusMenuOpen(!statusMenuOpen)}
								disabled={movingStatus}
								className="flex items-center gap-2 px-2.5 py-1 rounded-lg bg-fg/5 hover:bg-fg/10 transition-colors"
							>
								<div
									className="w-2 h-2 rounded-full flex-shrink-0"
									style={{ background: color }}
								/>
								<span className="text-xs text-fg-2">
									{getStatusLabel(task.status, t, project)}
								</span>
								<svg className="w-3 h-3 text-fg-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
									<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
								</svg>
							</button>

							{statusMenuOpen && (
								<div className="absolute top-full left-0 mt-1 z-10 glass-float rounded-xl shadow-2xl shadow-black/40 border border-edge-active py-1.5 min-w-[11.25rem]">
									<div className="px-3 py-2 text-xs text-fg-3 uppercase tracking-wider font-semibold">
										{t("task.reopenTo")}
									</div>
									{getAllowedTransitions(task.status).map((s) => (
										<button
											key={s}
											onClick={() => onStatusMove(s)}
											className="w-full text-left px-3 py-2 text-sm text-fg-2 hover:bg-overlay-hover hover:text-fg flex items-center gap-2.5 transition-colors"
										>
											<div
												className="w-2.5 h-2.5 rounded-full flex-shrink-0"
												style={{ background: statusColors[s] }}
											/>
											{getStatusLabel(s, t, project)}
										</button>
									))}
									{project.customColumns && project.customColumns.length > 0 && (
										<>
											<div className="border-t border-edge-active mt-1.5 pt-1.5" />
											{project.customColumns
												.filter((col) => col.id !== task.customColumnId)
												.map((col) => (
													<button
														key={col.id}
														onClick={() => onMoveToCustomColumn(col.id)}
														className="w-full text-left px-3 py-2 text-sm text-fg-2 hover:bg-overlay-hover hover:text-fg flex items-center gap-2.5 transition-colors"
													>
														<div
															className="w-2.5 h-2.5 rounded-full flex-shrink-0"
															style={{ background: col.color }}
														/>
														{col.name}
													</button>
												))}
										</>
									)}
								</div>
							)}
						</div>

						{/* Labels */}
						{labels.map((label) => (
							<LabelChip key={label.id} label={label} size="xs" />
						))}

						{/* What the agent shared — the usual reason to reopen a finished
						    task, so it gets a signal above the fold like a live task has. */}
						<TaskArtifacts task={task} projectId={project.id} paneless />
						<TaskSharedImages task={task} projectId={project.id} />
					</div>

					<div className="flex items-center gap-2 flex-shrink-0">
						{/* The status menu also reopens, but reads as a label: this is the obvious way back.
						    Agent is Working resumes the saved conversation; To Do would reset the task. */}
						<button
							onClick={() => onStatusMove("in-progress")}
							disabled={movingStatus}
							data-testid="archived-task-reopen"
							className="px-3 py-1.5 rounded-lg bg-accent-fill text-white text-sm hover:bg-accent-fill-hover transition-colors disabled:opacity-50"
						>
							{t("task.reopenTask")}
						</button>
						<button
							onClick={onClose}
							className="w-7 h-7 flex items-center justify-center rounded-lg text-fg-3 hover:text-fg hover:bg-fg/8 transition-colors"
							title={t("task.close")}
						>
							<svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
								<path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
							</svg>
						</button>
					</div>
				</div>

				{/* Body */}
				<div className="flex-1 overflow-y-auto">
					<div className="flex flex-col lg:flex-row">
						{/* Left: title, then the main sections (shared outputs, description, notes) */}
						<div className="flex-1 px-6 py-5 min-w-0">
							<div id="archived-task-title" className="text-fg text-lg font-semibold leading-relaxed mb-4">
								{getTaskTitle(task)}
							</div>
							{detailsLoading
								? <p role="status" className="text-sm text-fg-3">{t("task.detailsLoading")}</p>
								: <TaskDetailMain scope={scope} entries={entries} />}
						</div>
						{/* Right: metadata sidebar */}
						<div className="w-full lg:w-72 flex-shrink-0 border-t lg:border-t-0 lg:border-l border-edge px-6 py-5">
							<div className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2.5 text-xs">
								<TaskDetailMeta scope={scope} entries={entries} />
							</div>
						</div>
					</div>
				</div>
			</div>
		</div>
		</TaskDetailNoteActionsContext.Provider>
	);
}

export default TaskDetailModal;
