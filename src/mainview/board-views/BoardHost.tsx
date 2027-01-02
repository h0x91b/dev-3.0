import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type Dispatch, type ReactNode } from "react";
import type { DevServerSummary, GlobalSettings, PortInfo, Project, ResourceUsage, Space, Task, TaskStatus } from "../../shared/types";
import { getBoardColumns, laneKey } from "../../shared/types";
import { ATTENTION_VIEW_ID, KANBAN_VIEW_ID, type BoardFormFactor, type BoardRef } from "../../shared/board-view-state";
import { getTaskOpenMode, OPEN_SETTINGS_SECTION_EVENT, type AppAction, type OpenSettingsSectionDetail, type Route } from "../state";
import { api } from "../rpc";
import { useWholeBoard } from "../finished-task-details";
import { extensionsRun, getPluginsSnapshot, subscribePlugins } from "../plugins/runtime";
import { isBuiltinItem } from "../plugins/slot-registry";
import { trackEvent } from "../analytics";
import { boardViewTelemetryId } from "../../shared/extensions";
import { ignoreStartupReadFailure, startupRead } from "../startup-read";
import { useT } from "../i18n";
import LabelFilterBar from "../components/LabelFilterBar";
import BoardVisibilitySwitch from "../components/BoardVisibilitySwitch";
import HiddenByVisibilityNotice from "../components/HiddenByVisibilityNotice";
import LineageFilterNotice from "../components/LineageFilterNotice";
import EpicFilterNotice from "../components/EpicFilterNotice";
import StoppedTasksBanner from "../components/StoppedTasksBanner";
import { epicFilterToken } from "../utils/taskEpic";
import { statusFilterValues } from "../utils/taskSearch";
import CreateTaskModal from "../components/CreateTaskModal";
import TaskDetailModal from "../components/TaskDetailModal";
import { CAROUSEL_MAX_WIDTH } from "../components/MobileBoardCarousel";
import { useNarrowViewport } from "../hooks/useNarrowViewport";
import { useAgents } from "../hooks/useAgents";
import { useLatestCallback } from "../hooks/useLatestCallback";
import { sameJson, useStableMap, useVariantGroups } from "../hooks/useStableMap";
import { boardFilterKey, rememberFilter } from "../hooks/useRememberedFilter";
import { childrenFilterToken, lineageChildren, lineageNodeOf, lineageParent, parentSeqLabel, type CardLineage } from "../utils/taskLineage";
import { requestTaskLaunch } from "../utils/moveTaskToStatus";
import { useStreamerMode } from "../streamer-mode";
import { HIDDEN_CONTROLS_CHANGED_EVENT, isSimplifyViewApplied } from "../hidden-controls";
import { BoardService, type BoardLineageNode, type BoardModel, type BoardModelSource, type BoardPreferences } from "./board-service";
import { BoardCardBindingsContext, BoardTaskCard, type BoardCardBindings } from "./BoardTaskCard";
import { getAppRoot } from "../plugins/root";
import { SlotComponent, SlotHost } from "../plugins/SlotHost";
import { useRegisteredBoardViews } from "./react";
import { useBoardFilter } from "./useBoardFilter";
import { useBoardViewState, type BoardViewStateHandle, type NamedChangeFailure } from "./useBoardViewState";
import { SavedViewNameModal } from "./SavedViewNameModal";
import { confirm } from "../confirm";
import { useBoardActions } from "./useBoardActions";
import { BoardViewOptionsButton, BoardViewSwitcher, type SavedViewsSwitcherProps } from "./BoardViewChrome";
import { KanbanView } from "./kanban";
import { TREE_VIEW_ID } from "./tree/TreeView";
import { READABLE_GUTTER } from "./readable-width";
import { flushPendingBoardViewCommand, registerBoardViewCommandHandler, type BoardViewCommand } from "./view-commands";
import type { RegisteredBoardView } from "./registry";
import { toast } from "../toast";
import { dependencyIds, indexDependencies, summarizeDependencies, type DependencySummary } from "../../shared/task-dependencies";


export interface BoardHostProps {
	/** The board's anchor project: the subject of a project board, the zoom-out origin of a space board. */
	project: Project;
	space?: Space | null;
	memberProjects?: Project[];
	tasks: Task[];
	dispatch: Dispatch<AppAction>;
	navigate: (route: Route) => void;
	bellCounts: Map<string, number>;
	bellReasons?: Map<string, string[]>;
	taskPorts: Map<string, PortInfo[]>;
	taskDevServers: Map<string, DevServerSummary>;
	taskResourceUsage?: Map<string, ResourceUsage>;
	activeTaskId?: string;
	disableGlobalFindShortcut?: boolean;
	onOpenUnresolvedComments?: (task: Task) => void;
	detailTaskId?: string;
	onCloseTaskDetail?: () => void;
	allProjects?: Project[];
}

const DEFAULT_PREFERENCES: BoardPreferences = { taskSortOrder: "oldest-first", tipsDisabled: false };

function toPreferences(settings: GlobalSettings): BoardPreferences {
	return { taskSortOrder: settings.taskSortOrder, tipsDisabled: settings.tipsDisabled === true };
}

/** The settings a view honours, following the push so another window's change reorders this board too. */
function useBoardPreferences(): BoardPreferences {
	const [preferences, setPreferences] = useState(DEFAULT_PREFERENCES);
	useEffect(() => {
		let live = true;
		startupRead("global settings", () => api.request.getGlobalSettings(), { isCancelled: () => !live })
			.then((settings) => { if (live) setPreferences(toPreferences(settings)); })
			.catch(ignoreStartupReadFailure);
		function onSettingsUpdated(e: Event) {
			setPreferences(toPreferences((e as CustomEvent<GlobalSettings>).detail));
		}
		window.addEventListener("rpc:globalSettingsUpdated", onSettingsUpdated);
		return () => {
			live = false;
			window.removeEventListener("rpc:globalSettingsUpdated", onSettingsUpdated);
		};
	}, []);
	return preferences;
}

function subscribeHiddenControls(listener: () => void): () => void {
	window.addEventListener(HIDDEN_CONTROLS_CHANGED_EVENT, listener);
	return () => window.removeEventListener(HIDDEN_CONTROLS_CHANGED_EVENT, listener);
}

// The view each board showed before its current one, for `v v`. Session memory, not board state.
const previousViews = new Map<string, string>();

/** Answers the `v` chord, the View → Board View menu and the palette for the board on screen. */
function useBoardViewCommands(boardKey: string, offered: readonly RegisteredBoardView[], activeId: string | undefined, pick: (id: string) => void) {
	const t = useT();
	const lastActive = useRef<{ boardKey: string; id: string } | null>(null);
	useEffect(() => {
		if (!activeId) return;
		const last = lastActive.current;
		if (last && last.boardKey === boardKey && last.id !== activeId) previousViews.set(boardKey, last.id);
		lastActive.current = { boardKey, id: activeId };
	}, [boardKey, activeId]);

	const latest = useRef({ boardKey, offered, pick, t });
	latest.current = { boardKey, offered, pick, t };
	useEffect(() => registerBoardViewCommandHandler((command: BoardViewCommand, queued: boolean) => {
		const { boardKey: key, offered: views, pick: choose, t: translate } = latest.current;
		const isOffered = (id: string | undefined) => !!id && views.some((view) => view.def.id === id);
		let target: string | undefined;
		if (command.kind === "pick") {
			if (!isOffered(command.viewId)) {
				if (queued) return false;
				toast.info(translate("boardView.unavailable"));
				return true;
			}
			target = command.viewId;
		} else if (command.kind === "nth") {
			target = views[command.n - 1]?.def.id;
		} else {
			target = previousViews.get(key);
			if (!isOffered(target)) return true;
		}
		if (target) choose(target);
		return true;
	}), []);
	useEffect(flushPendingBoardViewCommand, [offered]);
}

/** The switcher's saved-view callbacks plus the name dialog they open. */
function useSavedViewActions(viewState: BoardViewStateHandle, query: string, setQuery: (query: string) => void, offered: readonly RegisteredBoardView[]): {
	switcher: SavedViewsSwitcherProps;
	dialog: ReactNode;
} {
	const t = useT();
	const [naming, setNaming] = useState<{ mode: "new" } | { mode: "rename"; id: string } | null>(null);
	const { namedViews, appliedNamedId, appliedNamedModified, saveNamed, applyNamed, updateNamed, renameNamed, deleteNamed, refresh } = viewState;
	const nameOf = (id: string) => namedViews.find((view) => view.id === id)?.name ?? "";

	const unavailable = (id: string) => toast.info(t("boardView.saved.unavailable", { name: nameOf(id) }));
	const apply = (id: string) => {
		const viewType = namedViews.find((view) => view.id === id)?.viewType;
		if (!viewType || !offered.some((view) => view.def.id === viewType)) return unavailable(id);
		const savedQuery = applyNamed(id);
		if (savedQuery !== null) setQuery(savedQuery);
	};
	const switcher: SavedViewsSwitcherProps = {
		named: namedViews.map((view) => ({ id: view.id, name: view.name ?? "", viewType: view.viewType })),
		appliedId: appliedNamedId,
		modified: appliedNamedModified(query),
		onApply: apply,
		onUnavailable: unavailable,
		onSave: () => setNaming({ mode: "new" }),
		onUpdate: (id) => {
			const name = nameOf(id);
			void updateNamed(id, query).then((ok) => ok && toast.success(t("boardView.saved.updatedToast", { name })));
		},
		onRevert: apply,
		onRename: (id) => setNaming({ mode: "rename", id }),
		onDelete: (id) => {
			const name = nameOf(id);
			void confirm({
				title: t("boardView.saved.deleteTitle", { name }),
				message: t("boardView.saved.deleteMessage", { name }),
				confirmLabel: t("boardView.saved.deleteConfirm"),
				danger: true,
			}).then((ok) => {
				if (!ok) return;
				void deleteNamed(id).then((deleted) => deleted && toast.success(t("boardView.saved.deletedToast", { name })));
			});
		},
		onOpen: refresh,
	};
	const renamingId = naming?.mode === "rename" ? naming.id : null;
	const dialog = naming ? (
		<SavedViewNameModal
			mode={naming.mode}
			initialName={renamingId ? nameOf(renamingId) : ""}
			takenNames={namedViews.filter((view) => view.id !== renamingId).map((view) => view.name ?? "")}
			onSubmit={(name) => {
				if (renamingId) return void renameNamed(renamingId, name);
				void saveNamed(name, query).then((ok) => ok && toast.success(t("boardView.saved.savedToast", { name })));
			}}
			onClose={() => setNaming(null)}
		/>
	) : null;
	return { switcher, dialog };
}

export function resetPreviousBoardViewsForTests(): void {
	previousViews.clear();
}

/**
 * A project or space board: the shared filter row, the active board view and
 * the `ctx.board` service every view reads (spec §4.1). Which view is active is
 * board state, not navigation — it never touches the route (D15).
 */
function BoardHost(props: BoardHostProps) {
	const { project, space, tasks, dispatch, navigate, taskPorts, allProjects, disableGlobalFindShortcut = false } = props;
	const t = useT();
	const agents = useAgents();
	const isNarrow = useNarrowViewport(CAROUSEL_MAX_WIDTH);
	const formFactor: BoardFormFactor = isNarrow ? "narrow" : "wide";
	const simplified = useSyncExternalStore(subscribeHiddenControls, isSimplifyViewApplied);
	const filter = useBoardFilter({ project, space, memberProjects: props.memberProjects, tasks, agents, taskPorts, allProjects });
	const { boardProjects } = filter;

	const boardRef = useMemo<BoardRef>(
		() => (space ? { kind: "space", id: space.id } : { kind: "project", id: project.id }),
		[space, project.id],
	);
	const onNamedChangeFailed = useCallback(
		(reason: NamedChangeFailure) => toast.error(t(reason === "name-taken" ? "boardView.saved.nameTakenElsewhere" : "boardView.saved.saveFailed")),
		[t],
	);
	const viewState = useBoardViewState(boardRef, formFactor, { onNamedChangeFailed });

	const preferences = useBoardPreferences();
	const isStreamerOn = useStreamerMode();

	const projectById = useMemo(() => new Map(boardProjects.map((p) => [p.id, p])), [boardProjects]);
	const projectOf = useCallback((task: Task) => projectById.get(task.projectId) ?? project, [projectById, project]);

	const columns = useMemo(() => getBoardColumns(boardProjects), [boardProjects]);
	// A task sits in a custom lane only while its own project still has that column;
	// otherwise it falls back to its status, which then counts as occupied.
	const occupiedColumns = useMemo(() => {
		const customColumnKeys = new Set<string>();
		for (const slot of columns) {
			if (slot.type === "custom") for (const member of slot.members) customColumnKeys.add(`${member.projectId}::${member.columnId}`);
		}
		const occupiedStatuses = new Set<TaskStatus>();
		for (const task of tasks) {
			if (!task.customColumnId || !customColumnKeys.has(`${task.projectId}::${task.customColumnId}`)) occupiedStatuses.add(task.status);
		}
		return getBoardColumns(boardProjects, { occupiedStatuses });
	}, [boardProjects, columns, tasks]);
	const laneOrderRef = useRef<string[]>([]);
	laneOrderRef.current = occupiedColumns.map(laneKey);

	const { actions, overlay } = useBoardActions({
		tasks,
		projects: boardProjects,
		projectOf,
		dispatch,
		navigate,
		spaceId: space?.id,
		columnOwner: space ? null : project,
		laneOrder: () => [...laneOrderRef.current],
	});

	// The one streamer-mode rule for lineage titles: card clusters and ghost parents both ask it.
	const lineageTitleHidden = useCallback(
		(projectId: string) => isStreamerOn && !!filter.knownProjects.find((p) => p.id === projectId)?.sensitive,
		[filter.knownProjects, isStreamerOn],
	);
	const lineageNode = useCallback((id: string): BoardLineageNode | "deleted" | null => {
		const node = lineageNodeOf(id, filter.lineage);
		if (!node || node === "deleted") return node;
		return { ...node, title: lineageTitleHidden(node.projectId) ? null : node.title };
	}, [filter.lineage, lineageTitleHidden]);

	const model = useMemo<BoardModel>(() => ({
		scope: { kind: boardRef.kind, id: boardRef.id, projectIds: boardProjects.map((p) => p.id) },
		formFactor,
		query: filter.query,
		setQuery: filter.setQuery,
		scopeTasks: tasks,
		tasks: filter.displayTasks,
		visibility: filter.visibility,
		matches: filter.matches,
		lineageNode,
		columns,
		occupiedColumns,
		labels: filter.labels,
		agents,
		projects: boardProjects,
		epics: filter.epics,
		layout: viewState.layout,
		setLayout: viewState.setLayout,
		preferences,
		actions,
	}), [boardRef, boardProjects, formFactor, filter.query, filter.setQuery, tasks, filter.displayTasks, filter.visibility, filter.matches, lineageNode, columns, occupiedColumns, filter.labels, agents, filter.epics, viewState.layout, viewState.setLayout, preferences, actions]);

	// Draft being edited: reopens the New Task popup prefilled from the card.
	// Resolved from the live list, so it closes by itself once the draft is promoted or deleted.
	const [editDraftTaskId, setEditDraftTaskId] = useState<string | null>(null);
	const editDraftTask = editDraftTaskId ? tasks.find((task) => task.id === editDraftTaskId && task.draft === true) ?? null : null;
	// Resolved from the full board, so a filter never decides whether a requested task opens.
	const detailTask = props.detailTaskId ? tasks.find((task) => task.id === props.detailTaskId) ?? null : null;

	const launch = useCallback((task: Task, targetStatus: TaskStatus, mode?: "addAttempts") => {
		void requestTaskLaunch({ task, project: projectOf(task), targetStatus, dispatch, t, mode });
	}, [projectOf, dispatch, t]);

	const siblingMap = useVariantGroups(tasks);

	const freshDependencyMap = useMemo(() => {
		const map = new Map<string, DependencySummary>();
		const index = indexDependencies(tasks);
		for (const task of tasks) {
			if (dependencyIds(task).length > 0) map.set(task.id, summarizeDependencies(task, index));
		}
		return map;
	}, [tasks]);
	const dependencyMap = useStableMap(freshDependencyMap, sameJson);

	const { lineage, knownProjects } = filter;
	// Cards are memoized: hand each one the same lineage object (and closures) until its data changes.
	const applyChildrenFilter = useLatestCallback(filter.applyChildrenFilter);
	const lineageCache = useRef(new Map<string, { key: string; value: CardLineage }>());
	useEffect(() => {
		const live = new Set(tasks.map((task) => task.id));
		for (const id of lineageCache.current.keys()) if (!live.has(id)) lineageCache.current.delete(id);
	}, [tasks]);
	const lineageFor = useCallback((task: Task): CardLineage | undefined => {
		const parent = lineageParent(task, lineage);
		const childCount = lineageChildren(task, lineage).length;
		if (parent === null && childCount === 0) return undefined;
		const parentNode = parent && parent !== "deleted" ? parent : null;
		const parentProject = parentNode ? knownProjects.find((p) => p.id === parentNode.projectId) : undefined;
		const shareable = parentNode && !lineageTitleHidden(parentNode.projectId);
		const parentLabel = parent === "deleted" ? "deleted" : parentNode ? parentSeqLabel(parentNode) : null;
		const parentTitle = shareable && parentNode
			? (parentNode.projectId === task.projectId ? parentNode.title : `${parentProject?.name ?? ""} · ${parentNode.title}`)
			: null;
		const parentRef = parentNode ? { projectId: parentNode.projectId, seq: parentNode.seq } : null;
		const selfRef = { projectId: task.projectId, seq: task.seq };
		const key = JSON.stringify([parentLabel, parentTitle, childCount, parentRef, selfRef]);
		const cached = lineageCache.current.get(task.id);
		if (cached?.key === key) return cached.value;
		const value: CardLineage = {
			parentLabel,
			parentTitle,
			childCount,
			onFilterByParent: parentRef ? () => applyChildrenFilter(parentRef) : null,
			onFilterByChildren: childCount > 0 ? () => applyChildrenFilter(selfRef) : null,
		};
		lineageCache.current.set(task.id, { key, value });
		return value;
	}, [lineage, knownProjects, applyChildrenFilter, lineageTitleHidden]);

	// Stable identities: every card receives these, and a new closure would re-render all of them.
	const onLaunchVariants = useLatestCallback((task: Task, targetStatus: TaskStatus) => launch(task, targetStatus));
	const onAddAttempts = useLatestCallback((task: Task) => launch(task, task.status, "addAttempts"));
	const onEditDraft = useLatestCallback((task: Task) => setEditDraftTaskId(task.id));

	const cardBindings = useMemo<BoardCardBindings>(() => ({
		projectOf,
		showProjectMark: !!space,
		dispatch,
		navigate,
		agents,
		bellCounts: props.bellCounts,
		bellReasons: props.bellReasons,
		taskPorts,
		taskDevServers: props.taskDevServers,
		taskResourceUsage: props.taskResourceUsage,
		activeTaskId: props.activeTaskId,
		siblingMap,
		dependencyMap,
		taskPrMap: filter.taskPrMap,
		lineageFor,
		onFilterByEpic: filter.applyEpicFilter,
		onLaunchVariants,
		onAddAttempts,
		onEditDraft,
		onOpenUnresolvedComments: props.onOpenUnresolvedComments,
	}), [projectOf, space, dispatch, navigate, agents, props.bellCounts, props.bellReasons, taskPorts, props.taskDevServers, props.taskResourceUsage, props.activeTaskId, siblingMap, dependencyMap, filter.taskPrMap, lineageFor, filter.applyEpicFilter, onLaunchVariants, onAddAttempts, onEditDraft, props.onOpenUnresolvedComments]);

	// Written during render so a view rendering in this same pass already reads it.
	const sourceRef = useRef<BoardModelSource | null>(null);
	if (!sourceRef.current) sourceRef.current = { current: model };
	sourceRef.current.current = model;

	const registered = useRegisteredBoardViews();
	const offered = useMemo(
		() => registered.filter((view) => formFactor === "wide" || view.def.supportsNarrow),
		[registered, formFactor],
	);
	const active = offered.find((view) => view.def.id === viewState.viewType)
		?? offered.find((view) => view.def.id === KANBAN_VIEW_ID);
	const setWholeTasks = useCallback((projectId: string, whole: Task[]) => dispatch({ type: "setTasks", projectId, tasks: whole }), [dispatch]);
	// A palette command or a panel of an extension reads the board too, whichever view is on screen.
	const readByExtension = extensionsRun(useSyncExternalStore(subscribePlugins, getPluginsSnapshot)) || (!!active && !isBuiltinItem(active.def.id));
	const holdsCards = useWholeBoard(tasks, readByExtension, setWholeTasks);
	// An extension may read the board once, when it starts, so its first look at each board waits for the long texts.
	const shownWhole = useRef("");
	const boardKey = `${boardRef.kind}:${boardRef.id}`;
	if (readByExtension && !holdsCards) shownWhole.current = boardKey;
	const waitsForTexts = readByExtension && shownWhole.current !== boardKey;

	// `ctx.board` exists while the host is mounted and has the texts an extension may ask for. A layout effect, so the
	// provision lands before the first paint and the view never renders without it.
	const root = getAppRoot();
	const [provided, setProvided] = useState(false);
	useLayoutEffect(() => {
		if (waitsForTexts) return;
		const dispose = root.provide("board", new BoardService(sourceRef.current!, BoardTaskCard));
		setProvided(true);
		return () => {
			setProvided(false);
			void dispose();
		};
	}, [root, waitsForTexts]);
	useEffect(() => {
		if (provided) root.emit("board/changed");
	}, [root, provided, model]);

	const kanbanFallback = <SlotComponent ctx={root} component={KanbanView} />;

	const { setViewType, clearApplied } = viewState;
	const savedViewType = viewState.viewType;
	const pickView = useCallback((viewId: string) => {
		// Picking a view type leaves the applied saved view: the switcher then shows that view type.
		clearApplied();
		if (viewId === savedViewType) return;
		setViewType(viewId);
		// Telemetry rule 1: a built-in id or `third_party`, never an extension's id or name.
		trackEvent("board_view_selected", { view: boardViewTelemetryId(viewId) });
	}, [setViewType, clearApplied, savedViewType]);
	useBoardViewCommands(`${boardRef.kind}:${boardRef.id}`, offered, active?.def.id, pickView);
	const manageViews = useCallback(() => {
		window.dispatchEvent(new CustomEvent<OpenSettingsSectionDetail>(OPEN_SETTINGS_SECTION_EVENT, { detail: "extensions" }));
	}, []);
	const savedViews = useSavedViewActions(viewState, filter.query, filter.setQuery, offered);
	const showSwitcher = !simplified && (offered.length > 1 || viewState.namedViews.length > 0);
	const switcher = showSwitcher && active ? (
		<BoardViewSwitcher views={offered} activeId={active.def.id} onPick={pickView} onManage={manageViews} saved={savedViews.switcher} />
	) : null;
	const leading = (
		<>
			{switcher}
			{/* Always rendered so the search box never shifts; a click before the read lands wins over it. */}
			<BoardVisibilitySwitch visibility={filter.visibility} onChange={filter.setVisibility} narrow={isNarrow} confirmed={filter.visibilityConfirmed} overridden={statusFilterValues(filter.query).length > 0} />
		</>
	);
	const options = active?.def.Options ? <BoardViewOptionsButton view={active} /> : null;

	return (
		<BoardCardBindingsContext.Provider value={cardBindings}>
			<LabelFilterBar
				labels={filter.labels}
				searchQuery={filter.query}
				onSearchChange={filter.setQuery}
				filterGroups={filter.filterGroups}
				disableGlobalFindShortcut={disableGlobalFindShortcut}
				leading={leading}
				trailing={options}
				gutterClassName={active?.def.id === TREE_VIEW_ID ? READABLE_GUTTER : undefined}
			/>
			{filter.descriptionsLoading && (
				<div role="status" className="px-6 pb-1 text-xs text-fg-3">{t("task.descriptionsLoading")}</div>
			)}
			<LineageFilterNotice
				searchQuery={filter.query}
				lineage={filter.lineage}
				allProjects={filter.knownProjects}
				boardProjectIds={filter.boardProjectIds}
				currentProjectId={filter.lineageProjectId}
				onPickProject={filter.applyChildrenFilter}
				onOpenProject={(projectId, parent) => {
					rememberFilter(boardFilterKey(projectId), childrenFilterToken(parent, filter.knownProjects, projectId));
					navigate({ screen: "project", projectId });
				}}
			/>
			<EpicFilterNotice
				searchQuery={filter.query}
				epics={filter.epics}
				members={filter.epicMembers}
				allProjects={filter.knownProjects}
				boardProjectIds={filter.boardProjectIds}
				onOpenProject={(projectId, epic) => {
					rememberFilter(boardFilterKey(projectId), epicFilterToken(epic));
					navigate({ screen: "project", projectId });
				}}
			/>
			{/* Attention buckets that name a status show finished tasks themselves, so a count here would lie. */}
			{active?.def.id !== ATTENTION_VIEW_ID && (
				<HiddenByVisibilityNotice
					visibility={filter.visibility}
					searchQuery={filter.query}
					tasks={tasks}
					shownCount={filter.displayTasks.length}
					matches={filter.matches}
					onShowAll={() => filter.setVisibility("all")}
				/>
			)}
			<StoppedTasksBanner tasks={tasks} projectIds={filter.boardProjectIds} />
			{provided && (
				<SlotHost
					slot="boardViews"
					requestedId={viewState.viewType}
					active={active}
					fallback={kanbanFallback}
					ready={filter.visibilityReady}
					crashedMessage={t("boardView.crashed")}
					builtinCrashedMessage={t("boardView.builtinCrashed")}
					failedMessage={(name) => t("boardView.extensionFailed", { name })}
					manageAction={{ label: t("boardView.manage"), onClick: manageViews }}
				/>
			)}
			{overlay}
			{savedViews.dialog}
			{editDraftTask && (
				<CreateTaskModal
					project={projectOf(editDraftTask)}
					dispatch={dispatch}
					draftTask={editDraftTask}
					onClose={() => setEditDraftTaskId(null)}
					onCreateAndRun={(task) => {
						setEditDraftTaskId(null);
						launch(task, "in-progress");
					}}
				/>
			)}
			{detailTask && (
				<TaskDetailModal
					task={detailTask}
					project={projectOf(detailTask)}
					dispatch={dispatch}
					onClose={() => props.onCloseTaskDetail?.()}
					navigate={navigate}
					onOpenTask={() => {
						const taskProject = projectOf(detailTask);
						props.onCloseTaskDetail?.();
						navigate(getTaskOpenMode() === "fullscreen"
							? { screen: "task", projectId: taskProject.id, taskId: detailTask.id }
							: { screen: "project", projectId: taskProject.id, activeTaskId: detailTask.id });
					}}
					onLaunchVariants={(task, targetStatus) => {
						props.onCloseTaskDetail?.();
						launch(task, targetStatus);
					}}
				/>
			)}
		</BoardCardBindingsContext.Provider>
	);
}

export default BoardHost;
