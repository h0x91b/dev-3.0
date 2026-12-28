import { gitErrorText } from "../utils/gitErrorText";
import { useState, useEffect, useCallback, useMemo } from "react";
import type { Dispatch } from "react";
import type { HarnessReadinessReport, Project, Space, Task, TaskStatus } from "../../shared/types";
import { isSpaceSensitive } from "../../shared/types";
import { compareTaskSortRank, getTaskTitle, isBuiltinOpsProject, isCoordinatorTask, isTaskAgentless, isTaskDisconnected, isTaskWorking, orderProjectsForDisplay, projectDisplayName } from "../../shared/types";
import type { AppAction, Route } from "../state";
import { api } from "../rpc";
import { deleteSpaceWithConfirm, moveSpace, renameSpace, toggleSpaceSensitive } from "../utils/spaceActions";
import { useT } from "../i18n";
import { FIRST_TASK_TOUR_ID, startTour } from "../tour";
import { toast } from "../toast";
import { MASK_CLASS, useProjectPrivacy } from "../sensitive-projects";
import { useSpaces } from "../useSpaces";
import { filterDashboardGroups, groupProjectsForDashboard } from "../utils/spaceGroups";
import { ProjectFoldersRows, ProjectFoldersToggle } from "./DashboardProjectFolders";
import ProjectSpaceChips from "./ProjectSpaceChips";
import SpacePicker from "./SpacePicker";
import { useProjectSpaceMembership } from "../useProjectSpaceMembership";
import { lastProjectForSpace } from "../utils/spaceBoardMemory";
import SpaceGroupedProjects, { DigitHint, MIXED_SCOPE_KEY, type RowReorderCtx } from "./SpaceGroupedProjects";
import { DIGIT_KEY_GROUP, DigitKeyControl, DigitKeysContext, type DigitKeys } from "./DigitKeyControl";
import { digitPinPool, digitTargets, mixedEntryId, movedIds, pinnedSlots, resolveDigitPins, resolveMixedOrder, steppedIds } from "../utils/digitOrder";
import { commitDigitSlots, commitMixedOrder, useDigitSpacesFile, useMixedPending, withPendingMixedOrder } from "../mixed-order-store";
import { digitKeyLabel, isRemote } from "../utils/platform";
import { getStatusLabel } from "../utils/statusLabel";
import { useReorderDrag, type ReorderScope } from "../hooks/useReorderDrag";
import { statusKey } from "../i18n/status";
import { useStatusColors } from "../hooks/useStatusColors";
import { moveTaskToStatus } from "../utils/moveTaskToStatus";
import ProjectActionButtons from "./ProjectActionButtons";
import { runMenuItem, type MenuRow } from "../plugins/menu-rows";
import { resolveProjectActions, type ProjectActionItem, type ProjectActionRows, type ProjectActionScope } from "../project-actions/registry";
import { useProjectActionEntries } from "../project-actions/useProjectActions";
import BottomSheet from "./BottomSheet";
import HelpSpot from "./HelpSpot";
import PriorityBadge from "./PriorityBadge";
import Tooltip from "./Tooltip";
import { CompleteCheckIcon } from "./PipelineRing";
import { StatsIcon } from "./HeaderIcons";
import { useNarrowViewport } from "../hooks/useNarrowViewport";
import { useIsControlHidden } from "../hooks/useIsControlHidden";
import { CAROUSEL_MAX_WIDTH } from "./MobileBoardCarousel";
import DashboardCoordinatorRows from "./DashboardCoordinatorRows";
import { coordinatorCandidates } from "../utils/coordinatorFinder";
import { setTaskPriority } from "../utils/setTaskPriority";

interface ActivityOverviewProps {
	projects: Project[];
	dispatch: Dispatch<AppAction>;
	navigate: (route: Route) => void;
	bellCounts: Map<string, number>;
	onRemoveProject?: (projectId: string) => void | Promise<void>;
	onOpenAddProject?: (spaceIds?: string[]) => void;
	onReorderProjects?: (projectIds: string[]) => void | Promise<void>;
	/** Rail filter: null = all, `HOME_GROUP_ID` = the computed Home group. */
	selectedSpaceId?: string | null;
	onNewSpace?: () => void;
	/** Opens the space's membership editor — the dialog is hosted one level up,
	 *  because the rail's own menu opens the same one. */
	onEditSpaceProjects?: (space: Space) => void;
	/** Present only while the rail is off screen: the filter's stand-in control,
	 *  showing what is currently filtered and opening the picker sheet. */
	spaceFilter?: { label: string; masked?: boolean; onOpen: () => void };
	/** "Number keys follow spaces": one top-level list of spaces and standalone projects, draggable. */
	digitsFollowSpaces?: boolean;
}

const NO_PROJECT_ACTIONS: ProjectActionRows = { actions: [], foreign: [], danger: [] };
/** Extension actions a project's sheet shows before Remove; the rest are cut (docs/extensions-platform.md). */
const SHEET_EXTENSION_ACTION_LIMIT = 5;

/** Statuses worth their own row — they're waiting on a human (questions, your
 * review, or an open PR review). Tasks parked in a custom column always get a
 * row too, regardless of status (see columnOf below). */
const ATTENTION_STATUSES: TaskStatus[] = ["user-questions", "review-by-user", "review-by-colleague"];

/** Statuses that are "background work" — collapsed into a summary line. */
const BACKGROUND_STATUSES: TaskStatus[] = ["in-progress", "review-by-ai"];

/** Statuses that mean "it's your turn" — surfaced above colleague reviews and
 * given an accent strip on narrow viewports. */
const NEEDS_ME_STATUSES: TaskStatus[] = ["user-questions", "review-by-user"];

/** Narrow-viewport ordering of attention rows so the cap never hides your turn:
 * your questions → your review → colleague PR review → custom-column tasks. */
const ATTENTION_RANK: Partial<Record<TaskStatus, number>> = {
	"user-questions": 0,
	"review-by-user": 1,
	"review-by-colleague": 2,
};

/** Max attention rows shown per project on narrow before the "show more" fold. */
const NARROW_ROW_CAP = 3;

type DropSide = "before" | "after";

function timeAgo(isoDate: string | undefined, t: (key: any, vars?: any) => string): string {
	if (!isoDate) return "";
	const diff = Date.now() - new Date(isoDate).getTime();
	const mins = Math.floor(diff / 60_000);
	if (mins < 1) return t("activity.justNow");
	if (mins < 60) return t("activity.minutesAgo", { count: String(mins) });
	const hours = Math.floor(mins / 60);
	if (hours < 24) return t("activity.hoursAgo", { count: String(hours) });
	const days = Math.floor(hours / 24);
	return t("activity.daysAgo", { count: String(days) });
}

/** A full-width, touch-sized (≥44px) row inside the per-project action sheet —
 * the narrow-viewport replacement for the inline icon-button cluster. */
function ActionSheetButton({
	glyph,
	label,
	onClick,
	disabled,
	danger,
}: {
	glyph: string;
	label: string;
	onClick: () => void;
	disabled?: boolean;
	danger?: boolean;
}) {
	return (
		<button
			type="button"
			onClick={onClick}
			disabled={disabled}
			className={`flex w-full items-center gap-3 rounded-lg px-2 py-3 min-h-[44px] text-left text-sm transition-colors disabled:opacity-40 ${danger ? "text-danger hover:bg-danger/10" : "text-fg-2 hover:bg-overlay-hover hover:text-fg"}`}
		>
			<span
				aria-hidden="true"
				className="w-5 flex-shrink-0 text-center text-lg leading-none"
				style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
			>
				{glyph}
			</span>
			<span className="flex-1">{label}</span>
		</button>
	);
}

function ActivityOverview({ projects, dispatch, navigate, bellCounts, onRemoveProject, onOpenAddProject, onReorderProjects, selectedSpaceId = null, onNewSpace, onEditSpaceProjects, spaceFilter, digitsFollowSpaces = false }: ActivityOverviewProps) {
	const t = useT();
	const statusColors = useStatusColors();
	const narrow = useNarrowViewport(CAROUSEL_MAX_WIDTH);
	const statsNavHidden = useIsControlHidden("stats-nav");
	const [tasksByProject, setTasksByProject] = useState<Map<string, Task[]>>(new Map());
	// Work parked on each board that this screen never lists — the number that
	// makes "Open board" worth clicking instead of a decorative arrow.
	const [todoByProject, setTodoByProject] = useState<Map<string, number>>(new Map());
	const [loading, setLoading] = useState(true);
	const reorderDrag = useReorderDrag();
	// Narrow viewport: HTML5 drag and the up/down step buttons are unusable on
	// touch, so per-project actions + reorder collapse into a single kebab that
	// opens this action sheet (the project whose id is set here).
	const [actionSheetProjectId, setActionSheetProjectId] = useState<string | null>(null);
	// One subscription per dashboard: every row's cluster and the sheet draw from these entries.
	const projectActionEntries = useProjectActionEntries(true);
	// The space whose block the sheet's row sat in, if any: its Move up / down steps there.
	const [actionSheetSpaceId, setActionSheetSpaceId] = useState<string | null>(null);
	// The order the sheet just sent for a space, while that request is out: taps
	// step from it, and Move is off until the host answers.
	const [sheetSpaceWrite, setSheetSpaceWrite] = useState<{ spaceId: string; ids: string[] } | null>(null);
	// Narrow viewport: per-project task lists are capped to NARROW_ROW_CAP rows;
	// these are the projects the user has explicitly expanded past the cap.
	const [expandedProjects, setExpandedProjects] = useState<Set<string>>(new Set());
	// Tasks whose row ✓ is in flight — the confirmation dialog it opens runs a git
	// check, so the row has to acknowledge the click before the move lands.
	const [completingTasks, setCompletingTasks] = useState<Set<string>>(new Set());

	const privacy = useProjectPrivacy();
	const { spaces, file: spacesFile } = useSpaces();
	const [projectQuery, setProjectQuery] = useState("");
	// The row whose Spaces… picker is open, with the button it is anchored to.
	const [spacesPicker, setSpacesPicker] = useState<{ projectId: string; anchor: HTMLElement } | null>(null);
	const membership = useProjectSpaceMembership(spacesFile);
	const mixedPending = useMixedPending();
	const mixedEntries = useMemo(
		() => (digitsFollowSpaces ? resolveMixedOrder(projects, withPendingMixedOrder(spacesFile, mixedPending)) : []),
		[digitsFollowSpaces, projects, spacesFile, mixedPending],
	);
	const sensitiveProjectIds = useMemo(() => new Set(projects.filter((p) => p.sensitive).map((p) => p.id)), [projects]);
	// What ⌘1–9 open (pins over the default order). Every row and space header
	// shows its key as a chip that opens the keypad to change it.
	const digitFile = useDigitSpacesFile(spacesFile);
	const digitKeys = useMemo<DigitKeys>(() => {
		const pins = resolveDigitPins(projects, digitFile);
		// Written from the pins that resolve, so an id that no longer does is dropped, not carried forward.
		const live = pins.map((pin) => (pin ? mixedEntryId(pin) : null));
		return {
			targets: digitTargets(projects, digitFile, digitsFollowSpaces),
			pins,
			anyStored: (digitFile.digitSlots ?? []).some((id) => id !== null),
			pinnable: new Set(digitPinPool(projects, digitFile).map(mixedEntryId)),
			isMasked: (entry) => privacy.streamerMode && (entry.kind === "space" ? isSpaceSensitive(entry.space, sensitiveProjectIds) : privacy.isLocked(entry.project)),
			onPin: (index, id) => commitDigitSlots(pinnedSlots(live, index, id)),
			onUnpinAll: () => commitDigitSlots([]),
		};
	}, [projects, digitFile, digitsFollowSpaces, privacy, sensitiveProjectIds]);

	const mixedOrder = {
		entries: mixedEntries,
		reorder: (sourceId: string, targetId: string, side: "before" | "after") => {
			const next = movedIds(mixedEntries.map(mixedEntryId), sourceId, targetId, side);
			if (next) commitMixedOrder(next);
		},
		step: (id: string, delta: -1 | 1) => {
			const next = steppedIds(mixedEntries.map(mixedEntryId), id, delta);
			if (next) commitMixedOrder(next);
		},
	};

	const openSpacesPicker = useCallback((project: Project, anchor: HTMLElement) => {
		setSpacesPicker({ projectId: project.id, anchor });
	}, []);

	function openProject(projectId: string) {
		navigate({ screen: "project", projectId });
	}

	// A space board is still a project route carrying a space, so it needs a member
	// to anchor on: the one last used here, else the first that still exists.
	function openSpaceBoard(space: Space) {
		const members = space.projectIds.filter((id) => projects.some((p) => p.id === id && !p.deleted));
		if (members.length === 0) return;
		const remembered = lastProjectForSpace(space.id);
		const anchor = remembered && members.includes(remembered) ? remembered : members[0];
		navigate({ screen: "project", projectId: anchor, spaceId: space.id });
	}

	// A brand-new install is never at zero projects — the builtin Operations board
	// is created on first boot — so the dashboard's own zero-projects empty state
	// can never render. This is the state that actually happens: an install with
	// no repository in it yet.
	const noRepositoryYet = !projects.some((p) => !p.deleted && !isBuiltinOpsProject(p));

	const [creatingSandbox, setCreatingSandbox] = useState(false);
	// Whether any agent CLI is installed AND holding credentials. `null` while the
	// probe is in flight — the sandbox button stays disabled until we know, because
	// handing a newcomer a repo whose tasks cannot run is the worst first minute
	// the app can offer.
	const [harness, setHarness] = useState<HarnessReadinessReport | null>(null);
	// Only a KNOWN-empty list blocks. An in-flight probe keeps the neutral copy so
	// the strip never accuses a perfectly configured machine of having no agent.
	const harnessBlocked = harness !== null && harness.usable.length === 0;

	/** Creates dev3's own throwaway repo (or re-opens it), lands on its board and
	 *  hands the newcomer over to the guided tour. */
	const openSandbox = useCallback(async () => {
		setCreatingSandbox(true);
		try {
			const result = await api.request.createSandboxProject();
			if (!result.ok) {
				toast.error(t("dashboard.firstRun.sandboxFailed", { error: gitErrorText(t, result.error) }));
				return;
			}
			dispatch({ type: "addProject", project: result.project });
			navigate({ screen: "project", projectId: result.project.id });
			startTour(FIRST_TASK_TOUR_ID);
		} catch (err) {
			toast.error(t("dashboard.firstRun.sandboxFailed", { error: gitErrorText(t, err) }));
		} finally {
			setCreatingSandbox(false);
		}
	}, [dispatch, navigate, t]);

	// Probed when the first-run strip is the thing on screen, and re-probed on
	// focus: the fix is "go log in", which happens outside the app.
	useEffect(() => {
		if (!noRepositoryYet) return;
		let alive = true;
		const probe = () => {
			api.request.checkHarnessReadiness()
				.then((report) => { if (alive) setHarness(report); })
				.catch(() => { if (alive) setHarness(null); });
		};
		probe();
		window.addEventListener("focus", probe);
		return () => { alive = false; window.removeEventListener("focus", probe); };
	}, [noRepositoryYet]);

	/** One background-work summary segment. A count cannot be glued onto a status
	 * label — that produced "3 agent is working" — so each background status owns a
	 * pluralised sentence. A project that renames the status falls back to
	 * "{count} × {label}", which keeps the custom name verbatim. */
	function summaryLabel(status: TaskStatus, count: number, project: Project): string {
		const label = getStatusLabel(status, t, project);
		const renamed = label !== t(statusKey(status));
		if (renamed) return t("activity.summaryCustom", { count: String(count), label });
		if (status === "in-progress") return t.plural("activity.summaryInProgress", count);
		if (status === "review-by-ai") return t.plural("activity.summaryAiReview", count);
		return t("activity.summaryCustom", { count: String(count), label });
	}

	function toggleProjectExpanded(projectId: string) {
		setExpandedProjects((prev) => {
			const next = new Set(prev);
			if (next.has(projectId)) next.delete(projectId);
			else next.add(projectId);
			return next;
		});
	}

	function markCompleting(taskId: string, active: boolean) {
		setCompletingTasks((prev) => {
			const next = new Set(prev);
			if (active) next.add(taskId);
			else next.delete(taskId);
			return next;
		});
	}

	/** Drop / restore a row in this screen's own task list — `dispatch` only
	 *  reverts the shared task state, which the dashboard never reads from. */
	function setRowPresent(task: Task, present: boolean) {
		setTasksByProject((prev) => {
			const next = new Map(prev);
			const tasks = next.get(task.projectId) ?? [];
			if (present) {
				if (!tasks.some((t) => t.id === task.id)) next.set(task.projectId, [...tasks, task]);
			} else {
				next.set(task.projectId, tasks.filter((t) => t.id !== task.id));
			}
			return next;
		});
	}

	function openTask(task: Task, project: Project) {
		navigate({ screen: "project", projectId: project.id, activeTaskId: task.id });
	}

	/** The row's one object action. Always confirms: this is a one-click ✓ on a
	 *  triage list, so a mis-click must never silently complete a task. */
	async function completeTask(task: Task, project: Project) {
		markCompleting(task.id, true);
		try {
			await moveTaskToStatus({
				task,
				project,
				newStatus: "completed",
				dispatch,
				t,
				afterOptimistic: () => setRowPresent(task, false),
				onFailure: () => setRowPresent(task, true),
				alwaysConfirm: true,
			});
		} finally {
			markCompleting(task.id, false);
		}
	}

	const fetchAllTasks = useCallback(async () => {
		try {
			const results = await api.request.getAllProjectTasks();
			const map = new Map<string, Task[]>();
			const todo = new Map<string, number>();
			for (const { projectId, tasks, todoCount } of results) {
				map.set(projectId, tasks);
				todo.set(projectId, todoCount);
			}
			setTasksByProject(map);
			setTodoByProject(todo);
		} catch (err) {
			console.error("Failed to load all project tasks:", err);
		}
		setLoading(false);
	}, []);

	useEffect(() => {
		fetchAllTasks();
	}, [fetchAllTasks]);

	// Stay live: update when tasks change across any project
	useEffect(() => {
		function onTaskUpdated(e: Event) {
			const { task } = (e as CustomEvent).detail as { task: Task };
			setTasksByProject((prev) => {
				const next = new Map(prev);
				const projectTasks = [...(next.get(task.projectId) ?? [])];
				const idx = projectTasks.findIndex((t) => t.id === task.id);
				const isActive = ["in-progress", "user-questions", "review-by-ai", "review-by-user", "review-by-colleague"].includes(task.status);
				if (isActive) {
					if (idx >= 0) {
						projectTasks[idx] = task;
					} else {
						projectTasks.push(task);
					}
				} else if (idx >= 0) {
					projectTasks.splice(idx, 1);
				}
				next.set(task.projectId, projectTasks);
				return next;
			});
		}
		window.addEventListener("rpc:taskUpdated", onTaskUpdated);
		return () => window.removeEventListener("rpc:taskUpdated", onTaskUpdated);
	}, []);

	if (loading) {
		return (
			<div className="h-full overflow-hidden p-3 md:p-7" aria-busy="true">
				<div className="max-w-5xl mx-auto space-y-4 animate-pulse">
					<div className="h-[4.75rem] rounded-2xl border border-edge bg-glass-card" />
					<div className="flex items-center justify-between gap-4">
						<div className="h-4 w-24 rounded bg-raised" />
						<div className="h-11 md:h-8 w-28 rounded-xl bg-raised" />
					</div>
					{[0, 1, 2].map((i) => (
						<div key={i} className="h-[5.5rem] rounded-2xl border border-edge bg-glass-card" />
					))}
				</div>
			</div>
		);
	}

	// The built-in Operations board is pinned first; ordinary projects keep order.
	const visibleProjects = orderProjectsForDisplay(projects.filter((p) => !p.deleted));
	// null with zero spaces — the legacy flat render below stays byte-identical.
	const allSpaceGroups = groupProjectsForDashboard(visibleProjects, spacesFile);
	const spaceGroups = filterDashboardGroups(allSpaceGroups, {
		selectedSpaceId,
		query: projectQuery,
		spaces: spacesFile.spaces,
	});
	// Search and the rail filter show a subset, so there is no whole list to drag in.
	const mixedActive = digitsFollowSpaces && selectedSpaceId === null && projectQuery.trim() === "";
	// ⌘0 is Operations whenever the setting is on, search and filter included.
	const opsDigitHint = digitsFollowSpaces && !isRemote();
	// With the setting on, the flat project order is not what ⌘1–9 follow, so the
	// rows outside the mixed list and outside a space block offer no reorder.
	const flatReorderOff = digitsFollowSpaces && !mixedActive;
	const hasPinnedBuiltin = visibleProjects.length > 0 && isBuiltinOpsProject(visibleProjects[0]);
	const totalActive = Array.from(tasksByProject.values()).reduce((sum, tasks) => sum + tasks.length, 0);

	// The project backing the open action sheet, with its reorder constraints
	// recomputed live (so "Move up/down" disable as the project hits an edge).
	const sheetProject = actionSheetProjectId
		? visibleProjects.find((p) => p.id === actionSheetProjectId) ?? null
		: null;
	const sheetIndex = sheetProject ? visibleProjects.findIndex((p) => p.id === sheetProject.id) : -1;
	const sheetIsVirtual = sheetProject?.kind === "virtual";
	// A standalone project in the mixed list steps within that list, not the flat project order.
	const sheetMixedIndex = mixedActive && sheetProject
		? mixedOrder.entries.findIndex((e) => e.kind === "project" && e.project.id === sheetProject.id)
		: -1;
	const sheetInMixed = sheetMixedIndex !== -1;
	// A project inside a space block steps within that block (setting on). Not under
	// search: a hidden neighbour would swap off screen.
	const sheetSpaceMembers = digitsFollowSpaces && actionSheetSpaceId && sheetProject && projectQuery.trim() === ""
		? sheetSpaceWrite?.spaceId === actionSheetSpaceId
			? sheetSpaceWrite.ids
			: allSpaceGroups?.find((g) => g.space?.id === actionSheetSpaceId)?.projects.map((p) => p.id) ?? []
		: [];
	const sheetSpaceIndex = sheetProject ? sheetSpaceMembers.indexOf(sheetProject.id) : -1;
	const sheetInSpace = sheetSpaceIndex !== -1;
	const sheetCannotMoveUp = sheetInSpace
		? sheetSpaceIndex === 0
		: sheetInMixed
			? sheetMixedIndex === 0
			: sheetIndex <= 0 || (hasPinnedBuiltin && sheetIndex === 1) || !!sheetIsVirtual;
	const sheetCannotMoveDown = sheetInSpace
		? sheetSpaceIndex === sheetSpaceMembers.length - 1
		: sheetInMixed
			? sheetMixedIndex === mixedOrder.entries.length - 1
			: sheetIndex === visibleProjects.length - 1 || !!sheetIsVirtual;
	const sheetOffersReorder = !!onReorderProjects && (sheetInSpace || sheetInMixed || !digitsFollowSpaces);
	// The sheet's actions come from the projectActions slot; reorder stays the dashboard's own list mechanics.
	const sheetScope: ProjectActionScope | null = sheetProject && {
		project: sheetProject,
		placement: "sheet",
		t,
		navigate,
		removeProject: onRemoveProject ? () => onRemoveProject(sheetProject.id) : undefined,
		anchor: null,
	};
	const sheetRows = sheetScope ? resolveProjectActions(projectActionEntries, sheetScope) : NO_PROJECT_ACTIONS;
	function sheetButton(row: MenuRow<ProjectActionItem>, danger = false) {
		return (
			<ActionSheetButton
				key={row.key}
				glyph={row.item.glyph}
				label={row.label}
				danger={danger}
				onClick={() => {
					closeActionSheet();
					if (sheetScope) runMenuItem("projectActions", row.item.id, row.item.run, sheetScope);
				}}
			/>
		);
	}

	function moveProject(sourceProjectId: string, targetProjectId: string, side: DropSide): string[] {
		const ids = visibleProjects.map((project) => project.id);
		const sourceIndex = ids.indexOf(sourceProjectId);
		if (sourceIndex === -1) return ids;
		ids.splice(sourceIndex, 1);
		const targetIndex = ids.indexOf(targetProjectId);
		if (targetIndex === -1) return visibleProjects.map((project) => project.id);
		ids.splice(side === "after" ? targetIndex + 1 : targetIndex, 0, sourceProjectId);
		return ids;
	}

	function closeActionSheet() {
		setActionSheetProjectId(null);
		setActionSheetSpaceId(null);
	}

	/** The action sheet's Move up / down: within its space block, within the mixed list, or in the flat order. */
	function stepSheetProject(projectId: string, step: -1 | 1) {
		if (sheetInSpace && actionSheetSpaceId) {
			const ids = steppedIds(sheetSpaceMembers, projectId, step);
			if (!ids || sheetSpaceWrite) return;
			const spaceId = actionSheetSpaceId;
			setSheetSpaceWrite({ spaceId, ids });
			api.request.reorderSpaceProjects({ spaceId, projectIds: ids })
				.catch((err) => {
					toast.error(t("spaces.failedUpdate", { error: String(err) }));
				})
				.finally(() => setSheetSpaceWrite(null));
		} else if (sheetInMixed) mixedOrder.step(projectId, step);
		else moveProjectByStep(projectId, step);
	}

	function reorderProject(sourceProjectId: string, targetProjectId: string, side: DropSide) {
		if (!onReorderProjects || sourceProjectId === targetProjectId) return;
		const projectIds = moveProject(sourceProjectId, targetProjectId, side);
		void onReorderProjects(projectIds);
	}

	function moveProjectByStep(projectId: string, step: -1 | 1) {
		const index = visibleProjects.findIndex((project) => project.id === projectId);
		const target = visibleProjects[index + step];
		if (!target) return;
		reorderProject(projectId, target.id, step < 0 ? "before" : "after");
	}

	/** Flat order: every visible row, with the pinned Operations board held at the top. */
	function flatScope(ids: string[], key = "projects"): ReorderScope {
		return { key, ids, minIndex: key === "projects" && hasPinnedBuiltin ? 1 : 0, commit: reorderProject };
	}

	function renderProjectRow(project: Project, index: number, reorder?: RowReorderCtx, groupSpaceId?: string | null, scope: ReorderScope = reorder?.scope ?? flatScope(visibleProjects.map((p) => p.id))) {
		const tasks = tasksByProject.get(project.id) ?? [];
		const hasActiveTasks = tasks.length > 0;
		const todoCount = todoByProject.get(project.id) ?? 0;
		const dragScopeActive = reorderDrag.active?.scope === scope.key;
		const isDragged = dragScopeActive && reorderDrag.active?.id === project.id;
		// A drag is in flight in this row's reorder scope: every row that can take
		// the drop shrinks to one line for the duration. A row with five tasks is
		// ~300px tall, so a list of them never fits on one screen — the drop target
		// was somewhere the user had to scroll to while holding the pointer down.
		const compact = dragScopeActive;
		// Also picks this row's help topic: the git project-row copy does not
		// describe a board that has no git, and "Code-driven tasks · no git" was
		// the whole explanation a first-run user got for it.
		const isBuiltinOps = isBuiltinOpsProject(project);
		const locked = privacy.isLocked(project);
		// Virtual boards (builtin and user-created) cannot be reordered:
		// reorderProjects only persists git project order; dragging a virtual
		// board would silently snap back after the API call. The project right
		// below the pinned builtin also cannot move above the pin.
		// The mixed list is its own order, so a virtual board can move in it.
		const cannotReorder = (project.kind === "virtual" && reorder?.scope.key !== MIXED_SCOPE_KEY) || (!reorder && flatReorderOff);
		// Grouped rows reorder within their space (RowReorderCtx); flat rows keep
		// the global projects.json order machinery below.
		const dragEnabled = reorder ? reorder.dragEnabled : !!onReorderProjects && !cannotReorder;
		const cannotMoveUp = reorder
			? !reorder.canMoveUp
			: index === 0 || (hasPinnedBuiltin && index === 1) || cannotReorder;
		const cannotMoveDown = reorder
			? !reorder.canMoveDown
			: !onReorderProjects || index === visibleProjects.length - 1 || cannotReorder;

		// A task is "in" a custom column only when its customColumnId still
		// resolves to a live column; a dangling id (deleted column) falls back
		// to status-based bucketing, mirroring the kanban (PR #737).
		const customColumnById = new Map((project.customColumns ?? []).map((c) => [c.id, c] as const));
		const columnOf = (task: Task) =>
			task.customColumnId ? customColumnById.get(task.customColumnId) ?? null : null;

		// Rows shown individually: attention statuses (questions / your review /
		// PR review) plus any task parked in a custom column. Custom-column
		// tasks carry the column's identity, not their underlying status, and
		// are never collapsed into the summary line below.
		// Coordinators get their own pinned rows whatever their status, so they are
		// taken out of both the attention rows and the footer counts below.
		const coordinators = coordinatorCandidates(tasks, null, []);
		const ordinaryTasks = tasks.filter((task) => !isCoordinatorTask(task));
		// A parked task still in a working status (hibernated, no agent) has nothing to
		// summarize as "working", so it keeps a row with its badge.
		const rowTasks = ordinaryTasks.filter(
			(task) => columnOf(task) !== null
				|| ATTENTION_STATUSES.includes(task.status)
				|| (BACKGROUND_STATUSES.includes(task.status) && (task.hibernated || isTaskAgentless(task))),
		);
		// A shuttingDown task is in neither list on purpose: it is leaving the board.
		const backgroundTasks = ordinaryTasks.filter(
			(task) => columnOf(task) === null && isTaskWorking(task),
		);

		// Build summary segments: "3 in-progress · 2 AI review"
		const summarySegments: { status: TaskStatus; count: number }[] = [];
		for (const status of BACKGROUND_STATUSES) {
			const count = backgroundTasks.filter((t) => t.status === status).length;
			if (count > 0) {
				summarySegments.push({ status, count });
			}
		}

		// Order every visible row by priority first (hibernated tasks sink
		// below every live band). On narrow viewports, keep
		// "your turn" ahead of colleague reviews within the same priority band,
		// then cap the list to NARROW_ROW_CAP behind a "show more" fold.
		const rankOf = (task: Task) =>
			columnOf(task) !== null ? 3 : ATTENTION_RANK[task.status] ?? 3;
		const orderedRowTasks = [...rowTasks].sort((a, b) => {
			const byPriority = compareTaskSortRank(a, b);
			if (byPriority !== 0) return byPriority;
			return narrow ? rankOf(a) - rankOf(b) : 0;
		});
		const isExpanded = expandedProjects.has(project.id);
		const canCollapse = narrow && orderedRowTasks.length > NARROW_ROW_CAP;
		const visibleRowTasks =
			canCollapse && !isExpanded ? orderedRowTasks.slice(0, NARROW_ROW_CAP) : orderedRowTasks;
		const hiddenRowCount = orderedRowTasks.length - visibleRowTasks.length;

		return (
			<div
				key={project.id}
				data-help-id={isBuiltinOps ? "dashboard.ops-board" : "dashboard.project-row"}
				ref={reorderDrag.rowRef(scope.key, project.id)}
				className={`relative bg-glass-card border border-edge overflow-hidden ${compact ? "rounded-xl" : "rounded-2xl"}`}
				data-compact={compact || undefined}
				data-reorder-placeholder={isDragged || undefined}
			>
				{/* Project header */}
				<div data-project-row-header className={`group ${DIGIT_KEY_GROUP} flex items-center gap-2 px-3 md:px-5 ${compact ? "py-1.5" : hasActiveTasks ? "py-3" : "py-2.5"} hover:bg-raised-hover transition-colors`}>
					{/* Reorder cluster — desktop only. On touch, drag and the
					    step buttons are unusable; reorder lives in the action sheet. */}
					{/* A grouped row alone in its space has nothing to reorder. */}
					{(!reorder || reorder.showReorder) && (
					/* A virtual board cannot be reordered at all, so its cluster carried
					   a dead grip and two permanently disabled buttons. Hidden with
					   `invisible`, not removed: the row is pinned above the grouped rows
					   and their names have to start at the same x. `visibility: hidden`
					   also takes the two buttons out of the tab order, which
					   `opacity-0` would not. */
					<div
						aria-hidden={cannotReorder || undefined}
						className={`hidden md:flex -ml-1.5 items-center gap-0.5 select-none ${cannotReorder ? "invisible" : ""}`}
					>
						{/* Pointer-only drag affordance. Deliberately NOT a button: it has
						    no click or key handler, and the step buttons beside it are the
						    keyboard path, so a focusable control here would be a dead tab
						    stop telling keyboard users to perform a gesture. */}
						<span
							role="presentation"
							onPointerDown={dragEnabled ? (event) => reorderDrag.begin(event, scope, project.id) : undefined}
							data-reorder-grip={dragEnabled || undefined}
							className={`p-1.5 rounded-lg text-fg-3 transition-colors touch-none ${dragEnabled ? "cursor-grab active:cursor-grabbing hover:text-fg hover:bg-elevated" : "cursor-default opacity-60"}`}
							title={dragEnabled ? t("dashboard.reorderProject") : undefined}
						>
							<span
								aria-hidden="true"
								className="text-base leading-none"
								style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
							>
								{"\u{F01DB}"}
							</span>
						</span>
						<button
							type="button"
							onClick={() => (reorder ? reorder.onMoveUp() : moveProjectByStep(project.id, -1))}
							className="hidden md:flex text-fg-3 hover:text-fg transition-colors p-1.5 rounded-lg hover:bg-elevated disabled:opacity-60 disabled:hover:text-fg-3 disabled:hover:bg-transparent"
							title={t("dashboard.moveProjectUp")}
							aria-label={t("dashboard.moveProjectUp")}
							disabled={reorder ? cannotMoveUp : !onReorderProjects || cannotMoveUp}
						>
							<span
								aria-hidden="true"
								className="text-sm leading-none"
								style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
							>
								{"\uF062"}
							</span>
						</button>
						<button
							type="button"
							onClick={() => (reorder ? reorder.onMoveDown() : moveProjectByStep(project.id, 1))}
							className="hidden md:flex text-fg-3 hover:text-fg transition-colors p-1.5 rounded-lg hover:bg-elevated disabled:opacity-60 disabled:hover:text-fg-3 disabled:hover:bg-transparent"
							title={t("dashboard.moveProjectDown")}
							aria-label={t("dashboard.moveProjectDown")}
							disabled={cannotMoveDown}
						>
							<span
								aria-hidden="true"
								className="text-sm leading-none"
								style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
							>
								{"\uF063"}
							</span>
						</button>
					</div>
					)}
					<button
						type="button"
						data-hint-id={`project:${project.id}`}
						onClick={() => openProject(project.id)}
						aria-disabled={locked || undefined}
						title={locked ? t("streamer.projectLocked") : undefined}
						className={`min-w-0 flex-1 flex items-center gap-3 text-left ${locked ? "cursor-not-allowed" : ""}`}
					>
						<div className={`${compact ? "hidden" : hasActiveTasks ? "w-8 h-8" : "w-6 h-6"} rounded-lg bg-accent/15 flex items-center justify-center flex-shrink-0`}>
							<svg aria-hidden="true" focusable="false" className={`${hasActiveTasks ? "w-4 h-4" : "w-3 h-3"} text-accent`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
								<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" />
							</svg>
						</div>
						<div className="min-w-0 flex-1">
							<div className={`${hasActiveTasks ? "text-fg font-semibold" : "text-fg-3"} text-sm truncate flex items-center gap-2`}>
								{isBuiltinOps && (
									<span aria-hidden="true" className="text-accent flex-shrink-0" style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}>{""}</span>
								)}
								{locked && (
							<span
								aria-hidden="true"
								className="text-fg-muted flex-shrink-0"
								style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
							>
								{"\u{F033E}"}
							</span>
						)}
						{/* The row's one navigation is into the board, so the name carries
						    link emphasis on row hover. Without it the only cue was the
						    background lifting one step, which reads as "row", not "link". */}
						<span className={`truncate select-text ${locked || compact ? "" : "group-hover:text-accent group-hover:underline decoration-accent/50 underline-offset-2"} ${privacy.maskClass(project)}`} title={locked || isBuiltinOps ? undefined : project.name}>{projectDisplayName(project, t("ops.boardName"))}</span>
									{!isBuiltinOps && !compact && (
										<ProjectSpaceChips
											spaces={spacesFile.spaces}
											projectId={project.id}
											omitSpaceId={groupSpaceId ?? undefined}
											sensitiveProjectIds={sensitiveProjectIds}
										/>
									)}
								{project.kind === "virtual" && (
									<span className="px-1.5 py-0.5 rounded bg-raised text-fg-3 text-dense font-medium uppercase tracking-[0.06em] flex items-center gap-1 flex-shrink-0">
										<span aria-hidden="true" style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}>{""}</span>
										{isBuiltinOps ? t("ops.badgeSystem") : t("ops.badge")}
									</span>
								)}
								{isBuiltinOps && !compact && opsDigitHint && (
									<span className="hidden md:inline-flex"><DigitHint digit="0" /></span>
								)}
								{isBuiltinOps && !compact && !opsDigitHint && (
									<span className="hidden md:inline-flex text-fg-3 text-nano font-mono border border-edge rounded px-1 py-0.5 leading-none flex-shrink-0">{digitKeyLabel(0)}</span>
								)}
							</div>
							{/* Subtitle (path / virtual hint) is dead weight on a phone —
							    name + badge already identify the board. Desktop only. */}
							{compact ? null : project.kind === "virtual" ? (
								<div className="hidden md:block text-fg-3 text-xs mt-0.5 truncate">{t("ops.tileSubtitle")}</div>
							) : (
								<div className="hidden md:block text-fg-3 text-xs mt-0.5 truncate font-mono select-text streamer-private" title={project.path}>{project.path}</div>
							)}
						</div>
					</button>
					{!compact && !isBuiltinOps && <DigitKeyControl id={project.id} name={project.name} masked={locked} />}
					{!compact && <ProjectFoldersToggle project={project} />}
					{/* Desktop: resting-visible inline icon cluster, hover-emphasised. */}
					<div className={compact ? "hidden" : "hidden md:flex"}>
						<ProjectActionButtons
							project={project}
							entries={projectActionEntries}
							navigate={navigate}
							onRemove={onRemoveProject}
							onOpenSpaces={allSpaceGroups !== null ? openSpacesPicker : undefined}
						/>
					</div>
					<span className={`items-center gap-3 ${compact ? "hidden" : "flex"}`}>
						{hasActiveTasks ? (
							<span className="text-fg-3 text-xs tabular-nums whitespace-nowrap">{t.plural(narrow ? "activity.taskCountShort" : "activity.taskCount", tasks.length)}</span>
						) : (
							<span className="hidden md:inline text-fg-3 text-xs whitespace-nowrap">{t("activity.noActiveInProject")}</span>
						)}
						{/* Chevron is redundant on narrow — the name + count already
						    navigate, so it only crowds the row end where the kebab sits. */}
						<svg aria-hidden="true" focusable="false" className="hidden md:block w-4 h-4 text-fg-muted group-hover:text-accent group-hover:translate-x-0.5 transition-[color,transform] flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
							<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 5l7 7-7 7" />
						</svg>
					</span>
					{/* Narrow: a single kebab folds every per-project action + reorder
					    into a bottom sheet. Rendered last so it sits at the true row end. */}
					{narrow && !compact && (
						<button
							type="button"
							onClick={(event) => {
								event.stopPropagation();
								setActionSheetProjectId(project.id);
								setActionSheetSpaceId(groupSpaceId ?? null);
							}}
							className="flex h-11 w-11 items-center justify-center rounded-lg text-fg-3 hover:text-fg hover:bg-elevated transition-colors flex-shrink-0"
							title={t("activity.projectActions")}
							aria-label={t("activity.projectActions")}
							aria-haspopup="dialog"
						>
							<span aria-hidden="true" className="text-lg leading-none" style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}>{"\u{F01D9}"}</span>
						</button>
					)}
				</div>

				{!compact && <ProjectFoldersRows project={project} navigate={navigate} />}
				{hasActiveTasks && !compact && (
					<div className="border-t border-edge">
						<DashboardCoordinatorRows
							project={project}
							coordinators={coordinators}
							narrow={narrow}
							statusColors={statusColors}
							bellCounts={bellCounts}
							maskClass={privacy.maskClass(project)}
							timeAgo={(iso) => timeAgo(iso, t)}
							onOpen={(task) => navigate({ screen: "project", projectId: project.id, activeTaskId: task.id })}
						/>
						{/* Attention + custom-column tasks — shown individually. On narrow
						    each row stacks (title on its own line, meta below) so the title
						    is readable instead of squeezed by the status + time cluster. */}
						{visibleRowTasks.map((task) => {
							const col = columnOf(task);
							const rowColor = col ? col.color : statusColors[task.status];
							const rowLabel = col ? col.name : getStatusLabel(task.status, t, project);
							// A parked task in a working status keeps its label, muted: no status colour for an agent that is not there.
							const parkedWorking = col === null && BACKGROUND_STATUSES.includes(task.status) && (task.hibernated || isTaskAgentless(task));
							// A user-picked column colour has no per-theme variant, so it is
							// shown as a swatch instead of as text colour (see comment above).
							const labelAsSwatch = col !== null;
							const needsMe = !col && NEEDS_ME_STATUSES.includes(task.status);
							// The row's single object action. A hibernated task refuses column
							// changes in the lifecycle machine, so it gets no ✓ at all.
							// A locked project's rows are blurred, so completing from one would
							// mutate a task the user cannot read.
							const canComplete = !task.hibernated && !locked;
							const completing = completingTasks.has(task.id);
							return (
							<div
								key={task.id}
								className={`group/row relative flex items-stretch hover:bg-raised-hover transition-colors border-b border-edge last:border-b-0 ${task.hibernated || isTaskAgentless(task) ? "grayscale" : ""}`}
							>
							{/* "Your turn" accent strip — narrow only (keeps desktop intact). */}
							{narrow && needsMe && (
								<span
									className="absolute left-0 top-0 bottom-0 w-0.5"
									style={{ backgroundColor: rowColor }}
								/>
							)}
							{/* Priority replaces the status dot in the leading marker slot. It is
							    the row's picker, so it sits beside the row button, not inside it. */}
							<span
								className="flex flex-shrink-0 items-start md:items-center pl-3 md:pl-5 py-3 md:py-2.5"
								onClick={() => openTask(task, project)}
							>
								<PriorityBadge
									priority={task.priority}
									// Same rule as the ✓: a blurred row must not mutate a task the user cannot read.
									onChange={locked ? undefined : (priority) => void setTaskPriority({ taskId: task.id, projectId: task.projectId }, priority, t, dispatch)}
									className={narrow ? "mt-0.5" : ""}
								/>
							</span>
							<button
								data-hint-id={`task:${task.id}`}
								onClick={() => openTask(task, project)}
								className={`min-w-0 flex-1 flex items-start md:items-center gap-3 pl-3 py-3 md:py-2.5 min-h-[44px] text-left ${canComplete ? "pr-1" : "pr-3 md:pr-5"}`}
							>
								<span className="min-w-0 flex-1 flex flex-col md:flex-row md:items-center gap-0.5 md:gap-3">
									<span
										title={getTaskTitle(task)}
										className={`text-fg-2 text-sm min-w-0 md:flex-1 select-text ${narrow ? "line-clamp-2" : "truncate"} ${privacy.maskClass(project)}`}
									>
										{getTaskTitle(task)}
									</span>
									<span className="flex items-center gap-2 md:gap-3 flex-shrink-0">
										{task.hibernated && (
											<span
												data-testid="activity-hibernated-badge"
												className="inline-flex flex-shrink-0 items-center rounded border border-dashed border-edge-active px-1 py-px text-nano font-semibold uppercase tracking-[0.06em] text-fg-3"
											>
												{t("task.hibernatedBadge")}
											</span>
										)}
										{isTaskAgentless(task) && (
											<span
												data-testid="activity-no-agent-badge"
												title={isTaskDisconnected(task) ? t("task.disconnectedHint") : t("task.agentExitedHint")}
												className="inline-flex flex-shrink-0 items-center rounded border border-dashed border-edge-active px-1 py-px text-nano font-semibold uppercase tracking-[0.06em] text-fg-3"
											>
												{t("task.noAgentBadge")}
											</span>
										)}
										{bellCounts.has(task.id) && (
											<>
												<span className="sr-only">
													{t.plural("activity.unreadUpdates", bellCounts.get(task.id) ?? 1)}
												</span>
												<span
													aria-hidden="true"
													className="w-2 h-2 rounded-full bg-accent motion-safe:animate-pulse flex-shrink-0"
												/>
											</>
										)}
										{labelAsSwatch ? (
											<span className="flex items-center gap-1.5 min-w-0 flex-shrink">
												<span
													aria-hidden="true"
													className="w-2 h-2 rounded-full flex-shrink-0"
													style={{ backgroundColor: rowColor }}
												/>
												<span className="text-fg-3 text-xs truncate max-w-[8rem]" title={rowLabel}>
													{rowLabel}
												</span>
											</span>
										) : (
											<span
												className={`text-xs flex-shrink-0 ${parkedWorking ? "text-fg-muted" : ""}`}
												style={parkedWorking ? undefined : { color: rowColor }}
											>
												{rowLabel}
											</span>
										)}
										{task.movedAt && (
											<span className="text-fg-3 text-xs flex-shrink-0 tabular-nums whitespace-nowrap md:w-16 md:text-right">
												{timeAgo(task.movedAt, t)}
											</span>
										)}
									</span>
								</span>
							</button>
							{canComplete && (
								<Tooltip content={t("pipeline.completeTooltip")} disabled={completing}>
									<button
										type="button"
										data-testid="activity-row-complete"
										onClick={() => void completeTask(task, project)}
										disabled={completing}
										aria-label={`${t("pipeline.completeTooltip")} — ${getTaskTitle(task)}`}
										className={`task-anim flex flex-shrink-0 items-center justify-center self-stretch pr-1 md:pr-2 text-success transition-[opacity,background-color,transform] duration-150 ease-out hover:bg-success/10 motion-safe:active:scale-[0.96] ${narrow ? "w-11" : "w-9"} ${
											completing ? "opacity-100" : "md:opacity-0 md:group-hover/row:opacity-100 md:group-focus-within/row:opacity-100"
										}`}
									>
										{/* Both glyphs stay mounted and cross-fade — a hard swap on a
										    14px target reads as a flicker. The hidden spinner must not spin
										    (issue #1949). */}
										<span className="relative flex h-4 w-4 items-center justify-center rounded-md">
											<span
												className={`absolute inset-0 h-4 w-4 rounded-full border-2 border-success/30 border-t-success transition-[opacity,transform,filter] duration-300 ease-[cubic-bezier(0.2,0,0,1)] ${completing ? "animate-spin opacity-100 scale-100 blur-0" : "opacity-0 scale-[0.25] blur-[4px]"}`}
											/>
											<CompleteCheckIcon
												className={`absolute inset-0 h-4 w-4 transition-[opacity,transform,filter] duration-300 ease-[cubic-bezier(0.2,0,0,1)] ${completing ? "opacity-0 scale-[0.25] blur-[4px]" : "opacity-100 scale-100 blur-0"}`}
											/>
										</span>
									</button>
								</Tooltip>
							)}
							</div>
							);
						})}

						{/* Narrow: fold the long tail behind a touch-sized toggle. */}
						{canCollapse && (
							<button
								type="button"
								onClick={() => toggleProjectExpanded(project.id)}
								aria-expanded={isExpanded}
								className="w-full flex items-center justify-center gap-2 px-3 md:px-5 py-3 min-h-[44px] text-xs text-fg-3 hover:text-fg hover:bg-raised-hover transition-colors border-b border-edge last:border-b-0"
							>
								{isExpanded
									? t("activity.showFewerTasks")
									: t.plural("activity.showMoreTasks", hiddenRowCount)}
							</button>
						)}

					</div>
				)}

				{/* Board footer. Always present, including on a project with nothing
				    active: this is the row's honest statement of what it is NOT
				    showing, and the only place the word "board" appears on desktop.
				    It replaces the old background-summary line, which carried the
				    same counts but led nowhere. */}
				{!compact && (
				<button
					type="button"
					onClick={() => openProject(project.id)}
					aria-disabled={locked || undefined}
					className={`group/board w-full flex items-center gap-3 px-3 md:px-5 py-2.5 min-h-[44px] md:min-h-0 border-t border-edge text-left transition-colors ${locked ? "cursor-not-allowed" : "hover:bg-raised-hover"}`}
					data-testid={`project-open-board-${project.id}`}
				>
					<span className="flex items-center gap-1.5 flex-shrink-0 text-xs font-medium text-fg-3 group-hover/board:text-accent transition-colors">
						<svg aria-hidden="true" focusable="false" className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24">
							<path strokeLinecap="round" strokeLinejoin="round" d="M7 17L17 7m0 0H9m8 0v8" />
						</svg>
						{t("activity.openBoard")}
					</span>
					<span className={`flex-1 min-w-0 flex items-center justify-end gap-3 ${privacy.maskClass(project)}`}>
						{summarySegments.map(({ status, count }) => (
							<span key={status} className="flex items-center gap-1.5 text-xs text-fg-3 flex-shrink-0">
								<span
									aria-hidden="true"
									className="w-2 h-2 rounded-full"
									style={{ backgroundColor: statusColors[status] }}
								/>
								<span className="tabular-nums">{summaryLabel(status, count, project)}</span>
							</span>
						))}
						{todoCount > 0 && (
							<span className="text-xs text-fg-3 tabular-nums flex-shrink-0" data-testid={`project-todo-count-${project.id}`}>
								{t.plural("activity.todoOnBoard", todoCount)}
							</span>
						)}
					</span>
				</button>
				)}
			</div>
		);
	}

	return (
		<DigitKeysContext.Provider value={digitKeys}>
		<div className="h-full overflow-y-auto p-3 md:p-7">
			<div className="max-w-5xl mx-auto space-y-4">
				{noRepositoryYet ? (
					/* Takes the stats card's slot rather than adding one: a Velocity Cockpit
					   with nothing in it is the wrong first thing to read. Kept to one strip —
					   the centre of the screen belongs to the dashboard, and the `?` earns
					   attention next to itself (bible §5.4a), not in a plate here. */
					<div
						data-help-id="dashboard.first-run"
						data-testid="dashboard-first-run"
						className="rounded-2xl border border-edge bg-glass-card px-4 md:px-5 py-3.5"
					>
						<h2 className="text-fg text-sm font-semibold text-pretty">{t("dashboard.firstRun.title")}</h2>
						<p className="text-fg-3 text-sm leading-relaxed text-pretty max-w-3xl mt-0.5">{t("dashboard.firstRun.body")}</p>
						{/* The sandbox lives here rather than beside `Add project`: the dashboard's
						    action row must not grow a third permanent button, and this strip is
						    already gone the moment a repository exists. */}
						<div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 mt-3">
							<button
								type="button"
								onClick={harnessBlocked ? () => navigate({ screen: "settings", section: "accounts" }) : openSandbox}
								disabled={creatingSandbox || harness === null}
								data-testid="dashboard-first-run-sandbox"
								className="flex items-center gap-1.5 flex-shrink-0 px-4 py-1.5 min-h-[44px] md:min-h-0 border border-edge rounded-xl text-fg-2 text-sm hover:text-fg hover:border-edge-active transition-[color,border-color,transform] active:scale-[0.96] disabled:opacity-60 disabled:cursor-default"
							>
								{t(harnessBlocked ? "dashboard.firstRun.connectAgentAction" : "dashboard.firstRun.sandboxAction")}
							</button>
							{/* The sandbox is worse than nothing without a working agent: the task
							    would be created, launched, and die on a login prompt. So the button
							    turns into the way out instead of staying a trap. */}
							<span className="text-fg-muted text-xs leading-5 text-pretty" data-testid="dashboard-first-run-sandbox-hint">
								{t(
									!harnessBlocked
										? "dashboard.firstRun.sandboxHint"
										: harness?.noneInstalled
											? "dashboard.firstRun.noAgentInstalled"
											: "dashboard.firstRun.noAgentSignedIn",
								)}
							</span>
						</div>
					</div>
				) : statsNavHidden ? null : (
				<button
					type="button"
					data-hint-id="dashboard-stats"
					data-help-id="dashboard.stats-entry"
					onClick={() => navigate({ screen: "stats" })}
					className="header-anim group w-full flex items-center gap-4 rounded-2xl border border-edge bg-glass-card hover:bg-glass-card-hover hover:border-edge-active px-3 md:px-5 py-4 transition-[background-color,border-color] text-left"
				>
					<StatsIcon className="w-[1.875rem] h-[1.875rem] text-accent shrink-0" />
					<div className="flex-1 min-w-0">
						<div className="text-fg font-semibold">{t("stats.cardTitle")}</div>
						<div className="text-fg-3 text-xs mt-0.5 truncate">{t("stats.cardSubtitle")}</div>
					</div>
					<svg aria-hidden="true" focusable="false" className="w-4 h-4 text-fg-muted group-hover:text-accent transition-colors shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
						<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 5l7 7-7 7" />
					</svg>
				</button>
				)}
				{/* Stacks below `md`: the count plus both actions do not fit one phone
				    row, and letting them overflow pushed `Add project` off-screen. */}
				<div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2 md:gap-4">
					<div className="min-w-0">
						<h2 className="flex items-center gap-1.5 text-fg-2 text-sm font-medium">
							{t.plural("dashboard.projectCount", visibleProjects.length)}
							<HelpSpot topicId="dashboard.projects" />
						</h2>
						{totalActive === 0 && (
							<div className="text-fg-3 text-xs mt-1">{t("activity.noActiveTasks")}</div>
						)}
					</div>
					<div className="flex items-center gap-2 md:flex-shrink-0">
						{/* Fallback only — the rail owns `New space` and passes no handler
						    while it is on screen. When it does render there is no rail at
						    all (commonly a first run with zero spaces), so it stays a full
						    secondary rather than a whisper: it is the only way in. */}
						{onNewSpace && (
							<button
								type="button"
								onClick={onNewSpace}
								/* The rail carries this topic today, and the rail does not exist
								   until a space does — so on a first run Spaces was unexplained
								   exactly when it is hardest to grasp. */
								data-help-id="dashboard.spaces"
								className="flex-1 md:flex-none flex items-center justify-center md:justify-start gap-1.5 min-w-0 px-3 md:px-4 py-1.5 min-h-[44px] md:min-h-0 border border-edge rounded-xl text-fg-2 text-sm hover:text-fg hover:border-edge-active transition-[color,border-color,transform] active:scale-[0.96]"
								data-testid="dashboard-new-space"
							>
								<svg aria-hidden="true" focusable="false" className="w-3.5 h-3.5 flex-shrink-0" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
									<path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
								</svg>
								<span className="truncate">{t("spaces.newSpace")}</span>
							</button>
						)}
						{onOpenAddProject && (
							<button
								type="button"
								onClick={() => onOpenAddProject()}
								data-help-id="dashboard.add-project"
								className="flex-1 md:flex-none min-w-0 truncate px-3 md:px-4 py-1.5 min-h-[44px] md:min-h-0 bg-accent-fill text-white text-sm font-semibold rounded-xl hover:bg-accent-fill-hover shadow-lg shadow-accent/20 transition-[background-color,transform] active:scale-[0.96]"
							>
								{t("dashboard.addProject")}
							</button>
						)}
					</div>
				</div>
				{/* Search over projects AND their space names — the same rule as the
				    ⇧⌘K palette. Only meaningful once spaces group the list. */}
				{allSpaceGroups !== null && (
					<div className="flex items-center gap-2">
					{/* The filter sits with the search field, not in the header beside
					    `Add project`: both narrow what the list shows, and a filter is
					    not an action (§10). Only rendered while the rail is away. */}
					{spaceFilter && (
						<button
							type="button"
							onClick={spaceFilter.onOpen}
							className="flex items-center gap-1.5 flex-shrink-0 max-w-[45%] px-3 py-2 min-h-[44px] md:min-h-0 bg-raised border border-edge rounded-xl text-fg-2 text-sm hover:text-fg hover:border-edge-active transition-colors"
							data-testid="dashboard-space-filter"
						>
							<span aria-hidden="true" className="text-fg-muted text-sm leading-none flex-shrink-0" style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}>
								{"\u{F0233}"}
							</span>
							<span className={`truncate ${spaceFilter.masked ? MASK_CLASS : ""}`}>{spaceFilter.label}</span>
						</button>
					)}
					<div className="relative flex-1 min-w-0">
						<input
							type="text"
							value={projectQuery}
							onChange={(e) => setProjectQuery(e.target.value)}
							placeholder={t("spaces.searchPlaceholderDashboard")}
							className="w-full bg-raised border border-edge rounded-xl pl-9 pr-3 py-2 min-h-[44px] md:min-h-0 text-sm text-fg placeholder:text-fg-muted focus:border-edge-active transition-colors"
							data-testid="dashboard-project-search"
							aria-label={t("spaces.searchPlaceholderDashboard")}
						/>
						<span
							aria-hidden="true"
							className="absolute left-3 top-1/2 -translate-y-1/2 text-fg-muted text-sm leading-none"
							style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
						>
							{""}
						</span>
					</div>
				</div>
				)}
				{spaceGroups === null && !mixedActive ? (
					visibleProjects.map((project, index) => renderProjectRow(project, index))
				) : (
					<>
						{visibleProjects.filter(isBuiltinOpsProject).map((p) => renderProjectRow(p, 0))}
						<SpaceGroupedProjects
							groups={spaceGroups ?? []}
							sensitiveProjectIds={sensitiveProjectIds}
							needsYouCountOf={(projectId) =>
								(tasksByProject.get(projectId) ?? []).filter((task) => NEEDS_ME_STATUSES.includes(task.status)).length
							}
							workingCountOf={(projectId) =>
								(tasksByProject.get(projectId) ?? []).filter(isTaskWorking).length
							}
							onEditProjects={onEditSpaceProjects}
							onOpenSpaceBoard={openSpaceBoard}
							onRenameSpace={(space, name) => void renameSpace(space, name, t)}
							onDeleteSpace={(space) => void deleteSpaceWithConfirm(space, t)}
							// The rail order is not what the mixed list shows, so the grouped
							// fallback under search / filter must not reorder it either.
							onMoveSpace={digitsFollowSpaces ? undefined : (space, delta) => void moveSpace(space, delta, spaces, t)}
							onToggleSensitive={(space, next) => void toggleSpaceSensitive(space, next, t)}
							spaceOrder={spaces.map((s) => s.id)}
							selectedSpaceId={selectedSpaceId}
							mixed={mixedActive ? {
								entries: mixedOrder.entries,
								onReorder: mixedOrder.reorder,
								onStep: mixedOrder.step,
								drag: reorderDrag,
							} : undefined}
							renderProject={(p, ctx, spaceId) => renderProjectRow(p, visibleProjects.findIndex((v) => v.id === p.id), ctx, spaceId)}
							renderBottomBlockProject={(p, block) => renderProjectRow(p, visibleProjects.findIndex((v) => v.id === p.id), undefined, undefined, flatScope(block.map((b) => b.id), "no-space"))}
						/>
					</>
				)}

				{spacesPicker && (
					<SpacePicker
						spaces={spaces}
						selectedIds={membership.selectedIdsOf(spacesPicker.projectId)}
						onToggle={(spaceId) => void membership.toggle(spacesPicker.projectId, spaceId)}
						onCreateNew={(name) => void membership.createWithProject(name, spacesPicker.projectId)}
						anchorEl={spacesPicker.anchor}
						onClose={() => setSpacesPicker(null)}
					/>
				)}
				{/* Narrow-viewport per-project action sheet — the touch surface for
				    actions that are hover-only / drag-only on desktop. */}
				{narrow && sheetProject && (
					<BottomSheet
						open={!!sheetProject}
						onClose={closeActionSheet}
						title={projectDisplayName(sheetProject, t("ops.boardName"))}
						ariaLabel={t("activity.projectActions")}
						testId="activity-project-action-sheet"
					>
						<div className="flex flex-col">
							{sheetRows.actions.map((row) => sheetButton(row))}
							{sheetOffersReorder && (
								<>
									<ActionSheetButton
										glyph={"\u{F062}"}
										label={t("dashboard.moveProjectUp")}
										disabled={sheetCannotMoveUp || (sheetInSpace && sheetSpaceWrite !== null)}
										onClick={() => stepSheetProject(sheetProject.id, -1)}
									/>
									<ActionSheetButton
										glyph={"\u{F063}"}
										label={t("dashboard.moveProjectDown")}
										disabled={sheetCannotMoveDown || (sheetInSpace && sheetSpaceWrite !== null)}
										onClick={() => stepSheetProject(sheetProject.id, 1)}
									/>
								</>
							)}
							{sheetRows.foreign.slice(0, SHEET_EXTENSION_ACTION_LIMIT).map((row) => sheetButton(row))}
							{sheetRows.danger.map((row) => sheetButton(row, true))}
						</div>
					</BottomSheet>
				)}
			</div>
		</div>
		</DigitKeysContext.Provider>
	);
}

export default ActivityOverview;
