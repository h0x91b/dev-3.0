import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, type Dispatch, type MutableRefObject } from "react";
import type { DevServerSummary, PortInfo, Project, Task, ResourceUsage } from "../../shared/types";
import { useSpaces } from "../useSpaces";
import { toast } from "../toast";
import { getTaskOpenMode, type AppAction, type Route } from "../state";
import type { NavigationGuard } from "../navigation-guard";
import { api } from "../rpc";
import { useWholeTask } from "../finished-task-details";
import BoardHost from "../board-views/BoardHost";
import { useBoardViewStateReady } from "../board-views/useBoardViewState";
import { useTaskVisibility } from "../board-views/useTaskVisibility";
import type { BoardRef } from "../../shared/board-view-state";
import KanbanBoardSkeleton from "./KanbanBoardSkeleton";
import BoardLoadFailed from "./BoardLoadFailed";
import { useRpcStatus } from "../hooks/useDiagnostics";
import TaskHeader from "./TaskHeader";
import SplitLayout from "./SplitLayout";
import { Sidebar } from "../sidebar/Sidebar";
import { useState } from "react";
import { useT } from "../i18n";
import TaskWorkspacePane from "./TaskWorkspacePane";
import BackToKanbanEmptyState from "./BackToKanbanEmptyState";
import { createUnresolvedCommentsDiffRequest, useTaskInlineDiffState } from "./task-inline-diff";
import { trackDiffView } from "../analytics";
import { useNarrowViewport } from "../hooks/useNarrowViewport";
import { useAgents } from "../hooks/useAgents";
import { CAROUSEL_MAX_WIDTH } from "./MobileBoardCarousel";

interface ProjectViewProps {
	projectId: string;
	/**
	 * The space this board is about, when the user zoomed out. The board still
	 * belongs to `projectId` for every other purpose — a space is a subject, not
	 * a destination.
	 */
	spaceId?: string;
	projects: Project[];
	tasks: Task[];
	/** Last fetched tasks per project: a board seen before renders from these while its refetch runs. */
	taskSnapshots: Record<string, Task[]>;
	dispatch: Dispatch<AppAction>;
	/** The live route — the inline diff's open/closed state rides on it. */
	route: Route;
	navigate: (route: Route) => void;
	bellCounts: Map<string, number>;
	bellReasons?: Map<string, string[]>;
	taskPorts: Map<string, PortInfo[]>;
	taskDevServers: Map<string, DevServerSummary>;
	taskResourceUsage?: Map<string, ResourceUsage>;
	activeTaskId?: string;
	returnToBoardOnActiveTaskClick?: boolean;
	taskView?: boolean;
	navigationGuardRef?: MutableRefObject<NavigationGuard | null>;
	isTerminalFullscreen?: boolean;
	onToggleTerminalFullscreen?: () => void;
	skipCopyModeReset?: boolean;
	openUnresolvedComments?: boolean;
	/** Open the board's task-detail modal for this task once the board has loaded. */
	taskDetailId?: string;
}

/** How long the board waits for its task snapshot before offering a retry. */
export const TASKS_FETCH_TIMEOUT_MS = 20_000;

function ProjectView({
	projectId,
	spaceId,
	projects,
	tasks,
	taskSnapshots,
	dispatch,
	route,
	navigate,
	bellCounts,
	bellReasons,
	taskPorts,
	taskDevServers,
	taskResourceUsage,
	activeTaskId,
	returnToBoardOnActiveTaskClick,
	taskView,
	navigationGuardRef,
	isTerminalFullscreen,
	onToggleTerminalFullscreen,
	skipCopyModeReset,
	openUnresolvedComments,
	taskDetailId,
}: ProjectViewProps) {
	const t = useT();
	const project = projects.find((p) => p.id === projectId);
	const { spaces, loading: spacesLoading } = useSpaces();
	const space = spaceId ? spaces.find((candidate) => candidate.id === spaceId) ?? null : null;
	// Dangling member ids (a project deleted, or one this machine never had) are
	// skipped rather than rendered as a ghost column of nothing.
	const memberProjects = useMemo(
		() => (space ? space.projectIds.map((id) => projects.find((p) => p.id === id)).filter((p): p is Project => !!p) : []),
		[space, projects],
	);
	// One fetch per member project; a project board keeps its single fetch.
	const boardProjectIds = useMemo(
		() => (space ? [...new Set([projectId, ...memberProjects.map((p) => p.id)])] : [projectId]),
		[space, memberProjects, projectId],
	);
	// The in-flight push listener mounts once; a ref keeps it reading the live set.
	const boardProjectIdsRef = useRef<string[]>(boardProjectIds);
	boardProjectIdsRef.current = boardProjectIds;
	const agents = useAgents();
	const inlineDiff = useTaskInlineDiffState(route, dispatch);
	const isNarrow = useNarrowViewport(CAROUSEL_MAX_WIDTH);
	const inFlightTaskUpdatesRef = useRef(new Map<string, Task>());
	const tasksFetchInFlightRef = useRef(false);
	const unresolvedRouteKeyRef = useRef<string | null>(null);
	// Board fetch state — drives the skeleton / retry panel instead of letting a
	// failed or slow load render as an empty board (remote/mobile).
	const [tasksStatus, setTasksStatus] = useState<"loading" | "ready" | "error">("loading");
	// Which board the "ready" belongs to. Switching projects keeps this view mounted,
	// so for one commit the status still says "ready" about the PREVIOUS board's tasks.
	const [readyBoardKey, setReadyBoardKey] = useState<string | null>(null);
	const [tasksReloadNonce, setTasksReloadNonce] = useState(0);
	// Tasks already on screen at mount are a real snapshot (e.g. back from a full-page
	// task). Cards that arrive later by push alone are not — they only fill a fragment.
	const [cachedBoardKey, setCachedBoardKey] = useState<string | null>(() => (tasks.length > 0 ? boardProjectIds.join(",") : null));
	// Leaving a board forgets what was loaded for it: the store empties on a switch,
	// so coming back must not read that empty list as a loaded board.
	const [shownBoardKey, setShownBoardKey] = useState(boardProjectIds.join(","));
	if (shownBoardKey !== boardProjectIds.join(",")) {
		setShownBoardKey(boardProjectIds.join(","));
		setReadyBoardKey(null);
		setCachedBoardKey(null);
	}

	const rpcState = useRpcStatus();
	const transportWasDownRef = useRef(false);

	const openUnresolvedFromBoard = useCallback((task: Task) => {
		if (getTaskOpenMode() === "fullscreen") {
			navigate({ screen: "task", projectId, taskId: task.id, openUnresolvedComments: true });
		} else {
			navigate({ screen: "project", projectId, activeTaskId: task.id, openUnresolvedComments: true });
		}
	}, [navigate, projectId]);

	// Closing the detail modal leaves the task's own board on screen — the route
	// keeps the space it was reached through, it just stops asking for the modal.
	const closeTaskDetail = useCallback(() => {
		navigate(spaceId ? { screen: "project", projectId, spaceId } : { screen: "project", projectId });
	}, [navigate, projectId, spaceId]);

	// A scheduled launch can push a new or changed task while this view's fetch is
	// in flight. Collect those pushes and overlay them onto the snapshot instead of
	// letting the older disk state overwrite them — dropping the whole snapshot
	// would leave the board showing only the pushed cards until the next remount.
	// Recording is limited to the in-flight window; outside it the normal
	// `updateTask` path owns the card and the map would only retain dead objects.
	useEffect(() => {
		function onTaskUpdated(e: Event) {
			if (!tasksFetchInFlightRef.current) return;
			const { task } = (e as CustomEvent<{ task: Task }>).detail;
			if (task && boardProjectIdsRef.current.includes(task.projectId)) {
				inFlightTaskUpdatesRef.current.set(task.id, task);
			}
		}
		window.addEventListener("rpc:taskUpdated", onTaskUpdated);
		return () => window.removeEventListener("rpc:taskUpdated", onTaskUpdated);
	}, []);

	const boardProjectKey = boardProjectIds.join(",");
	// Both saved preferences are read while the tasks load, so the first render
	// of the board already has its final view and Active | All choice.
	const boardRef = useMemo<BoardRef>(
		() => (space ? { kind: "space", id: space.id } : { kind: "project", id: projectId }),
		[space, projectId],
	);
	const viewStateReady = useBoardViewStateReady(boardRef);
	const { ready: visibilityReady } = useTaskVisibility(boardRef);
	// Until the board is fetched, tasks stored from an earlier fetch stand in for the emptied task store.
	const boardFetched = readyBoardKey === boardProjectKey;
	const storedTasks = useMemo(
		() => boardFetched || !boardProjectIds.every((id) => taskSnapshots[id])
			? null
			: boardProjectIds.flatMap((id) => taskSnapshots[id]),
		[boardFetched, boardProjectIds, taskSnapshots],
	);
	const currentTasks = storedTasks ?? tasks;
	useWholeTask(activeTaskId ? currentTasks.find((task) => task.id === activeTaskId) : undefined);
	// App-level consumers (Cmd+O, the task switcher) read the store, so fill it before paint.
	// Snapshots already carry every push, so one fill per board switch is enough.
	const snapshotsRef = useRef(taskSnapshots);
	snapshotsRef.current = taskSnapshots;
	const hasStoredTasks = storedTasks !== null;
	useLayoutEffect(() => {
		if (!hasStoredTasks) return;
		for (const id of boardProjectIdsRef.current) {
			const list = snapshotsRef.current[id];
			if (list) dispatch({ type: "setTasks", projectId: id, tasks: list });
		}
	}, [boardProjectKey, hasStoredTasks, dispatch]);
	// A project that left the space must not keep its cards on screen until the
	// next fetch; membership decides what the board holds, not the task store.
	const boardTasks = space ? currentTasks.filter((task) => boardProjectIds.includes(task.projectId)) : currentTasks;
	useEffect(() => {
		const pushed = inFlightTaskUpdatesRef.current;
		pushed.clear();
		tasksFetchInFlightRef.current = true;
		let cancelled = false;
		setTasksStatus("loading");
		const ids = boardProjectKey.split(",");
		// A response lost across a socket reconnect never settles; surface the retry
		// panel instead of a board stuck on "loading". A late answer still lands.
		const timeout = setTimeout(() => {
			if (cancelled) return;
			console.warn(`Task fetch for ${ids.length} board project(s) timed out`);
			setTasksStatus((status) => (status === "loading" ? "error" : status));
		}, TASKS_FETCH_TIMEOUT_MS);
		(async () => {
			try {
				const snapshots = await Promise.all(
					ids.map(async (id) => [id, await api.request.getTasks({ projectId: id })] as const),
				);
				// A superseded fetch must not touch the flag — a newer one owns it now.
				if (cancelled) return;
				clearTimeout(timeout);
				tasksFetchInFlightRef.current = false;
				for (const [id, tasks] of snapshots) {
					// Fast path: nothing raced the fetch, so the snapshot ships untouched.
					let merged = tasks;
					if (pushed.size > 0) {
						merged = tasks.map((task) => pushed.get(task.id) ?? task);
						const known = new Set(tasks.map((task) => task.id));
						for (const [pushedId, task] of pushed) {
							if (!known.has(pushedId) && task.projectId === id) merged.push(task);
						}
					}
					dispatch({ type: "setTasks", projectId: id, tasks: merged });
				}
				pushed.clear();
				setTasksStatus("ready");
				setReadyBoardKey(boardProjectKey);
			} catch (err) {
				console.error("Failed to load tasks:", err);
				if (cancelled) return;
				clearTimeout(timeout);
				tasksFetchInFlightRef.current = false;
				setTasksStatus("error");
			}
		})();
		return () => {
			cancelled = true;
			clearTimeout(timeout);
			tasksFetchInFlightRef.current = false;
			pushed.clear();
		};
	}, [boardProjectKey, dispatch, tasksReloadNonce]);

	// A remote socket that dropped mid-session leaves the board frozen on a stale
	// snapshot (or on the error state above). Refetch as soon as the transport is
	// healthy again so recovery needs no user action.
	useEffect(() => {
		if (rpcState !== "connected") {
			transportWasDownRef.current = true;
			return;
		}
		if (!transportWasDownRef.current) return;
		transportWasDownRef.current = false;
		setTasksReloadNonce((n) => n + 1);
	}, [rpcState]);

	// The diff is a history step on the task route, not its own screen — fire its
	// page view explicitly (once per open) so it shows up alongside navigation.
	useEffect(() => {
		if (!inlineDiff.isOpen || !activeTaskId) return;
		trackDiffView();
	}, [inlineDiff.isOpen, activeTaskId]);

	// A space board whose space is gone is a route that lost its subject — the same
	// class as a deleted task, handled the same way: leave for the dashboard and
	// say why. A RENAME is not a disappearance: the space object is still there,
	// so the breadcrumb just re-reads its name and the user stays put.
	useEffect(() => {
		if (!spaceId || spacesLoading || space) return;
		toast.info(t("spaces.boardGone"));
		navigate({ screen: "dashboard" });
	}, [spaceId, spacesLoading, space, navigate, t]);

	// The empty "select a task" pane is a dead end on narrow viewports — there is
	// no split task list to pick from — so bounce straight back to the Kanban board.
	const showingEmptyTaskPane = Boolean(taskView) && !activeTaskId;
	useEffect(() => {
		if (isNarrow && showingEmptyTaskPane) navigate({ screen: "project", projectId });
	}, [isNarrow, showingEmptyTaskPane, navigate, projectId]);

	useEffect(() => {
		if (!openUnresolvedComments) {
			unresolvedRouteKeyRef.current = null;
			return;
		}
		if (!activeTaskId || !project) return;
		const task = currentTasks.find((candidate) => candidate.id === activeTaskId);
		if (!task) return;
		const routeKey = `${project.id}:${task.id}`;
		if (unresolvedRouteKeyRef.current === routeKey) return;
		unresolvedRouteKeyRef.current = routeKey;
		inlineDiff.open(createUnresolvedCommentsDiffRequest(task, project));
	}, [activeTaskId, inlineDiff.open, openUnresolvedComments, project, currentTasks]);

	// A task asked for by id can be gone for good (deleted, or its board never
	// held it). Say so once the board has actually loaded — a silent no-op would
	// read as "the click did nothing".
	useEffect(() => {
		if (!taskDetailId || tasksStatus !== "ready" || readyBoardKey !== boardProjectKey) return;
		if (currentTasks.some((candidate) => candidate.id === taskDetailId)) return;
		toast.info(t("task.detailGone"));
		closeTaskDetail();
	}, [taskDetailId, tasksStatus, readyBoardKey, boardProjectKey, currentTasks, closeTaskDetail, t]);

	if (!project) {
		return (
			<div className="h-full w-full flex items-center justify-center">
				<span className="text-danger text-base">{t("project.notFound")}</span>
			</div>
		);
	}

	if (activeTaskId || taskView) {
		const activeTask = activeTaskId ? currentTasks.find((t) => t.id === activeTaskId) : undefined;

		// Terminal pane: a selected task shows its workspace; otherwise (task-view
		// reached via a project switch with no task picked yet) an empty placeholder.
		const terminalPane = activeTaskId ? (
			<TaskWorkspacePane
				projectId={projectId}
				spaceId={spaceId}
				taskId={activeTaskId}
				tasks={currentTasks}
				projects={projects}
				navigate={navigate}
				dispatch={dispatch}
				inlineDiffRequest={inlineDiff.request}
				onCloseInlineDiff={inlineDiff.close}
				navigationGuardRef={navigationGuardRef}
				skipCopyModeReset={skipCopyModeReset}
			/>
		) : (
			<BackToKanbanEmptyState
				message={t("project.selectTaskForTerminal")}
				onBack={() => navigate({ screen: "project", projectId })}
			/>
		);

		// Narrow (mobile) viewports keep the terminal full-width — there is no room
		// for the active-tasks split. Task switching stays available via the
		// breadcrumb/board carousel and the task-switcher overlay. Wide viewports
		// (desktop and remote/browser alike) get the standard SplitLayout below.
		if (isNarrow) {
			return (
				<div className="flex-1 min-h-0 flex flex-col">
					{activeTask && (
						<TaskHeader
							task={activeTask}
							project={project}
							dispatch={dispatch}
							navigate={navigate}
							taskPorts={taskPorts}
							taskResourceUsage={taskResourceUsage}
							tasks={currentTasks}
							isTerminalFullscreen={isTerminalFullscreen}
							onToggleTerminalFullscreen={onToggleTerminalFullscreen}
							onOpenInlineDiff={inlineDiff.open}
						/>
					)}
					<div className="flex-1 min-h-0 min-w-0 flex flex-col overflow-hidden">
						{terminalPane}
					</div>
				</div>
			);
		}

		return (
			<div className="flex-1 min-h-0 flex flex-col">
				{activeTask && (
					<TaskHeader
						task={activeTask}
						project={project}
						dispatch={dispatch}
						navigate={navigate}
						taskPorts={taskPorts}
						taskResourceUsage={taskResourceUsage}
						tasks={currentTasks}
						isTerminalFullscreen={isTerminalFullscreen}
						onToggleTerminalFullscreen={onToggleTerminalFullscreen}
						onOpenInlineDiff={inlineDiff.open}
					/>
				)}
				<SplitLayout
					kanbanContent={
						<Sidebar
							project={project}
							spaceId={spaceId}
							tasks={currentTasks}
							allProjects={projects}
							activeTaskId={activeTaskId}
							returnToBoardOnActiveTaskClick={returnToBoardOnActiveTaskClick}
							dispatch={dispatch}
							navigate={navigate}
							agents={agents}
							bellCounts={bellCounts}
							bellReasons={bellReasons}
							taskPorts={taskPorts}
							disableGlobalFindShortcut={inlineDiff.isOpen}
						/>
					}
					terminalContent={terminalPane}
				/>
			</div>
		);
	}

	// A board with tasks on screen, or stored from an earlier fetch, shows them while the
	// refetch runs; push-only cards are not a full list and keep the skeleton (or retry panel).
	const hasSnapshot = boardFetched || cachedBoardKey === boardProjectKey || storedTasks !== null;
	if (!hasSnapshot || !viewStateReady || !visibilityReady) {
		return (
			<div className="flex-1 min-h-0 w-full overflow-hidden flex flex-col">
				{hasSnapshot || tasksStatus === "loading" ? (
					<KanbanBoardSkeleton />
				) : (
					<BoardLoadFailed onRetry={() => setTasksReloadNonce((n) => n + 1)} />
				)}
			</div>
		);
	}

	return (
		<div className="flex-1 min-h-0 w-full overflow-hidden flex flex-col">
			<BoardHost
				project={project}
				space={space}
				memberProjects={memberProjects}
				tasks={boardTasks}
				dispatch={dispatch}
				navigate={navigate}
				bellCounts={bellCounts}
				bellReasons={bellReasons}
				taskPorts={taskPorts}
				taskDevServers={taskDevServers}
				taskResourceUsage={taskResourceUsage}
				onOpenUnresolvedComments={openUnresolvedFromBoard}
				detailTaskId={taskDetailId}
				onCloseTaskDetail={closeTaskDetail}
				allProjects={projects}
			/>
		</div>
	);
}

export default ProjectView;
