import { useState, useRef, useEffect, useMemo, useCallback, type Dispatch, type ReactNode } from "react";
import { useEpics } from "../hooks/useEpics";
import { useTaskSortOrder } from "../hooks/useTaskSortOrder";
import type { CodingAgent, Label, PortInfo, Project, Task, TaskPriority, TaskStatus } from "../../shared/types";
import { ACTIVE_STATUSES, ALL_PRIORITIES, getTaskTitle, parentTaskIdOf } from "../../shared/types";
import { PRIORITY_NAME_KEYS } from "./priorityStyles";
import { groupTasksIntoTiers } from "./sidebarTiers";
import { descendants, flatTiers, nestTiers, parentsHolding, visibleTasks, type SidebarNode } from "./sidebarNesting";
import SidebarViewMenu from "./SidebarViewMenu";
import { toast } from "../toast";
import { useStatusColors } from "../hooks/useStatusColors";
import { useTaskPrBadges } from "../hooks/useTaskPrBadges";
import { useTerminalPreview } from "../hooks/useTerminalPreview";
import { useLatestCallback } from "../hooks/useLatestCallback";
import { useVariantGroups } from "../hooks/useStableMap";
import { api } from "../rpc";
import type { AppAction, Route } from "../state";
import { useT } from "../i18n";
import { getStatusLabel } from "../utils/statusLabel";
import { isFacetTokenActive, matchesTaskQuery, pruneStaleFacetTokens, toggleFacetToken } from "../utils/taskSearch";
import { buildFilterGroups, taskQueryContext, isAttentionTask, isTaskNotRunning, type FacetResolver, type FilterFunnelOption } from "../utils/taskFacets";
import { buildFacetResolver } from "../utils/facetResolver";
import { useTaskLineage } from "../hooks/useTaskLineage";
import FilterFunnel from "./FilterFunnel";
import { useRememberedFilter } from "../hooks/useRememberedFilter";
import TipCard from "./TipCard";
import { useTipRotation } from "../hooks/useTipRotation";
import TerminalPreviewPopover from "./TerminalPreviewPopover";
import { getTaskAgentMeta } from "../utils/taskAgentMeta";
import Tooltip from "./Tooltip";
import { PanelLeftIcon } from "./TaskIcons";
import ActiveTaskRow from "./ActiveTaskRow";
import { useRevealSelectedRow } from "../hooks/useRevealSelectedRow";
import { useRevealRowWhile } from "../hooks/useRevealRowWhile";
import { useCompletionAskOnScreen } from "../completion-offers";
import { useSpaces } from "../useSpaces";
import SpaceIcon from "./SpaceIcon";
import { spaceScopeProjectIds } from "../utils/spaceScope";
import { setTaskPriority } from "../utils/setTaskPriority";

type SidebarScope = "project" | "global" | "space";
/** Shared so a project without labels hands every row the same array. */
const NO_LABELS: Label[] = [];
const LS_SIDEBAR_SCOPE = "dev3-sidebar-scope";
const LS_SIDEBAR_SHOW_HIDDEN = "dev3-sidebar-show-hidden";
const LS_SIDEBAR_NESTED = "dev3-sidebar-nested";
const LS_SIDEBAR_COLLAPSED = "dev3-sidebar-collapsed-parents";
/** Finished parents never leave the stored list by themselves, so the oldest entries go. */
const MAX_COLLAPSED = 200;
/** The sidebar is 240px wide at its narrowest: deeper levels stop indenting. */
const MAX_INDENT_DEPTH = 3;

/** Build a translucent fill from a "#rrggbb" status color for subtle tints. */
function statusTint(hex: string, alpha: number): string {
	const r = parseInt(hex.slice(1, 3), 16);
	const g = parseInt(hex.slice(3, 5), 16);
	const b = parseInt(hex.slice(5, 7), 16);
	return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** null = the user never picked a scope, so the default is derived per project. */
function readScope(): SidebarScope | null {
	try {
		const v = localStorage.getItem(LS_SIDEBAR_SCOPE);
		if (v === "global" || v === "project" || v === "space") return v;
	} catch { /* ignore */ }
	return null;
}

function writeScope(scope: SidebarScope) {
	try {
		localStorage.setItem(LS_SIDEBAR_SCOPE, scope);
	} catch { /* ignore */ }
}

function readShowHidden(): boolean {
	try {
		return localStorage.getItem(LS_SIDEBAR_SHOW_HIDDEN) === "true";
	} catch {
		return false;
	}
}

function writeShowHidden(showHidden: boolean) {
	try {
		localStorage.setItem(LS_SIDEBAR_SHOW_HIDDEN, String(showHidden));
	} catch { /* ignore */ }
}

function readNested(): boolean {
	try {
		return localStorage.getItem(LS_SIDEBAR_NESTED) === "true";
	} catch {
		return false;
	}
}

function writeNested(nested: boolean) {
	try {
		localStorage.setItem(LS_SIDEBAR_NESTED, String(nested));
	} catch { /* ignore */ }
}

function readCollapsed(): string[] {
	try {
		const stored: unknown = JSON.parse(localStorage.getItem(LS_SIDEBAR_COLLAPSED) ?? "[]");
		return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === "string") : [];
	} catch {
		return [];
	}
}

function writeCollapsed(ids: string[]) {
	try {
		localStorage.setItem(LS_SIDEBAR_COLLAPSED, JSON.stringify(ids));
	} catch { /* ignore */ }
}

/** Out of the default list: hidden by the user, or not running (hibernated or
 *  without an agent). "Show hidden tasks" brings both back; nothing about the task changes. */
function isOutOfDefaultList(task: Task): boolean {
	return task.hidden === true || isTaskNotRunning(task);
}

const removedKey = (projectId: string, taskId: string) => `${projectId}\u0000${taskId}`;

export interface ActiveTasksSidebarProps {
	/** Absent means no current project: the scope locks to global ("across all
	 *  spaces") and the scope switcher is not rendered. */
	project?: Project;
	/**
	 * The space the user came through, when there is one. A project can sit in
	 * several spaces, so `space` scope cannot be derived from the project alone —
	 * without this it pools every space the project belongs to.
	 */
	spaceId?: string;
	tasks?: Task[];
	allProjects?: Project[];
	activeTaskId?: string;
	returnToBoardOnActiveTaskClick?: boolean;
	dispatch: Dispatch<AppAction>;
	navigate: (route: Route) => void;
	agents: CodingAgent[];
	bellCounts: Map<string, number>;
	bellReasons?: Map<string, string[]>;
	taskPorts: Map<string, PortInfo[]>;
	disableGlobalFindShortcut?: boolean;
}

/**
 * Active statuses offered by the token-DSL filter funnel (the funnel pool only —
 * card grouping is by readiness tier, see {@link groupTasksIntoTiers}). Ordered
 * most-actionable-first for a tidy dropdown.
 */
const STATUS_ORDER: TaskStatus[] = [
	"review-by-user",
	"review-by-colleague",
	"user-questions",
	"in-progress",
	"review-by-ai",
];

/**
 * Nerd Font scope glyph: outline variant by default, filled variant when the
 * scope is active. Both glyphs stay mounted and cross-fade, so the swap
 * animates in both directions without a motion dependency.
 *
 * `struck` strikes the glyph through — the button's own `line-through` cannot
 * reach here, an inline-flex box stops text-decoration propagation.
 */
function ScopeGlyph({ outline, filled, active, struck }: { outline: string; filled: string; active: boolean; struck?: boolean }) {
	const motion = "transition-[opacity,filter,scale] duration-300 ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none";
	const shown = "scale-100 opacity-100 blur-0";
	const hidden = "scale-[0.25] opacity-0 blur-[4px]";
	return (
		<span
			aria-hidden
			className={`relative inline-flex items-center justify-center text-sm leading-none ${struck ? "line-through" : ""}`}
			style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
		>
			<span className={`${motion} ${active ? hidden : shown}`}>{outline}</span>
			<span className={`absolute inset-0 flex items-center justify-center ${motion} ${active ? shown : hidden}`}>
				{filled}
			</span>
		</span>
	);
}

/**
 * The space scope wears the app's space glyph rather than a ring, so the control
 * says which pool it selects. It is an SVG, so it cannot cross-fade two font
 * glyphs like {@link ScopeGlyph} — weight carries the on state instead, and the
 * disabled strike is a drawn rule (`line-through` does nothing to an `<svg>`).
 */
function SpaceScopeGlyph({ active, struck }: { active: boolean; struck?: boolean }) {
	return (
		<span aria-hidden className="relative inline-flex items-center justify-center">
			<SpaceIcon className={`w-3.5 h-3.5 transition-[stroke-width] duration-300 ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none ${active ? "[stroke-width:2.2]" : ""}`} />
			{struck && (
				<span
					data-testid="sidebar-scope-space-struck"
					className="pointer-events-none absolute left-0 right-0 top-1/2 h-px -translate-y-1/2 rotate-[-20deg] bg-current"
				/>
			)}
		</span>
	);
}

/** Shared chrome for the three scope toggles — press feedback included. */
const SCOPE_BUTTON_CLASS =
	"inline-flex items-center justify-center h-5 w-5 rounded-md leading-none transition-[color,background-color,scale] duration-150 ease-out active:scale-[0.96]";

/**
 * The glyph swap alone reads as noise at 20px — the selected scope carries an
 * accent-tinted pill, the same "this control is on" language as the rest of the app.
 */
const SCOPE_STATE_CLASS = (active: boolean) =>
	active ? "bg-accent/20 text-accent" : "text-fg-muted hover:text-fg-2 hover:bg-fg/5";

function ActiveTasksSidebar({
	project,
	spaceId,
	tasks = [],
	allProjects,
	activeTaskId,
	returnToBoardOnActiveTaskClick = true,
	dispatch,
	navigate,
	agents,
	bellCounts,
	bellReasons,
	taskPorts,
	disableGlobalFindShortcut = false,
}: ActiveTasksSidebarProps) {
	const t = useT();
	const statusColors = useStatusColors();
	const preview = useTerminalPreview({ canOpen: (taskId) => tasks.find((task) => task.id === taskId)?.shuttingDown !== true });
	// Feature-discovery tips in the task view (terminal context leads the rotation).
	const { tip, tipState, applyTipState } = useTipRotation("terminal");
	// Most tips are about code and branches: a folder without git shows none.
	const currentTip = project?.gitWorkflow === false ? null : tip;
	const { spaces, loading: spacesLoading } = useSpaces();
	// A restored filter loses the labels and spaces deleted since, once both lists have loaded.
	const reconcileRestored = useMemo(() => {
		if (spacesLoading || !allProjects?.length) return null;
		const labels = allProjects.flatMap((p) => (p.labels ?? []).map((l) => l.name));
		return (q: string) => pruneStaleFacetTokens(q, { labels, spaces: spaces.map((s) => s.name) });
	}, [spacesLoading, allProjects, spaces]);
	// One filter for the whole sidebar, like its scope: it follows the user across tasks, projects and restarts.
	const [searchQuery, setSearchQuery] = useRememberedFilter("active-tasks", reconcileRestored);
	const [scope, setScopeState] = useState<SidebarScope | null>(readScope);
	const [showHidden, setShowHiddenState] = useState(readShowHidden);
	const [nested, setNestedState] = useState(readNested);
	const [collapsedIds, setCollapsedIds] = useState(readCollapsed);
	const [globalTasks, setGlobalTasks] = useState<Task[]>([]);
	const [globalLoading, setGlobalLoading] = useState(false);
	const searchRef = useRef<HTMLInputElement>(null);

	// null = the current project is in no space → the button disables and a
	// stored "space" scope falls back to project below. With a space on the route
	// the pool is that one space; without one (arrived from the dashboard, ⇧⌘K, a
	// deep link) it stays the union of the project's spaces.
	const siblingIds = useMemo(
		() => (project ? spaceScopeProjectIds(spaces, project.id, spaceId ?? null) : null),
		[spaces, project, spaceId],
	);

	const setScope = useCallback((next: SidebarScope) => {
		setScopeState(next);
		writeScope(next);
	}, []);
	const setShowHidden = useCallback((next: boolean) => {
		setShowHiddenState(next);
		writeShowHidden(next);
	}, []);
	const setNested = useCallback((next: boolean) => {
		setNestedState(next);
		writeNested(next);
	}, []);
	const toggleCollapsed = (taskId: string) => {
		const next = collapsedIds.includes(taskId)
			? collapsedIds.filter((id) => id !== taskId)
			: [...collapsedIds, taskId].slice(-MAX_COLLAPSED);
		setCollapsedIds(next);
		writeCollapsed(next);
	};

	// No current project → the dashboard mount: global is the only meaningful scope.
	// Never picked a scope → a project that lives in a space opens on its space,
	// a standalone (Home) project on itself.
	const effectiveScope: SidebarScope = !project
		? "global"
		: scope === null
			? (siblingIds !== null ? "space" : "project")
			: scope === "space" && siblingIds === null && !spacesLoading
				? "project"
				: scope;

	// Ctrl/Cmd+F focuses the search input when sidebar is visible
	useEffect(() => {
		if (disableGlobalFindShortcut) {
			return;
		}

		function handleKeyDown(e: KeyboardEvent) {
			if ((e.metaKey || e.ctrlKey) && e.key === "f") {
				e.preventDefault();
				searchRef.current?.focus();
			}
		}
		window.addEventListener("keydown", handleKeyDown);
		return () => window.removeEventListener("keydown", handleKeyDown);
	}, [disableGlobalFindShortcut]);

	const removedDuringFetch = useRef<Set<string>>(new Set());

	// Always fetch global tasks and re-fetch when switching into global scope.
	// Loading spinner only shows in scoped views so project-scope mounts are silent.
	useEffect(() => {
		let cancelled = false;
		const isScoped = effectiveScope !== "project";
		if (isScoped) setGlobalLoading(true);
		removedDuringFetch.current = new Set();
		(async () => {
			try {
				const results = await api.request.getAllProjectTasks();
				if (cancelled) return;
				// A removal pushed while the read was in flight must not come back with the snapshot.
				const removed = removedDuringFetch.current;
				const flat: Task[] = [];
				for (const { tasks: projectTasks } of results) {
					for (const task of projectTasks) {
						if (!removed.has(removedKey(task.projectId, task.id))) flat.push(task);
					}
				}
				setGlobalTasks(flat);
			} catch (err) {
				if (!cancelled) {
					console.error("Failed to load global active tasks:", err);
				}
			} finally {
				if (!cancelled && isScoped) setGlobalLoading(false);
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [effectiveScope]);

	// Keep global tasks live across all projects.
	useEffect(() => {
		if (effectiveScope === "project") return;
		function onTaskUpdated(e: Event) {
			const { task } = (e as CustomEvent).detail as { task: Task };
			setGlobalTasks((prev) => {
				const idx = prev.findIndex((t) => t.id === task.id);
				const isActive = ACTIVE_STATUSES.includes(task.status);
				if (isActive) {
					if (idx >= 0) {
						const next = prev.slice();
						next[idx] = task;
						return next;
					}
					return [...prev, task];
				}
				if (idx >= 0) {
					const next = prev.slice();
					next.splice(idx, 1);
					return next;
				}
				return prev;
			});
		}
		// Scoped to the project: a move to another project has already re-homed the row via `taskUpdated`.
		function onTaskRemoved(e: Event) {
			const { taskId, projectId } = (e as CustomEvent).detail as { taskId: string; projectId: string };
			removedDuringFetch.current.add(removedKey(projectId, taskId));
			setGlobalTasks((prev) => {
				const next = prev.filter((t) => t.id !== taskId || t.projectId !== projectId);
				return next.length === prev.length ? prev : next;
			});
		}
		window.addEventListener("rpc:taskUpdated", onTaskUpdated);
		window.addEventListener("rpc:taskRemoved", onTaskRemoved);
		return () => {
			window.removeEventListener("rpc:taskUpdated", onTaskUpdated);
			window.removeEventListener("rpc:taskRemoved", onTaskRemoved);
		};
	}, [effectiveScope]);

	// On a space board the task store also holds sibling and foreign-project tasks.
	const projectTasks = useMemo(
		() => tasks.filter((task) => task.projectId === project?.id),
		[tasks, project?.id],
	);
	const sourceTasks = effectiveScope === "project" ? projectTasks : globalTasks;
	// A space scope with unresolved spaces has no pool yet — it must not fall back to every project.
	const spacePoolPending = effectiveScope === "space" && siblingIds === null;

	let activeTasks = sourceTasks.filter((task) => ACTIVE_STATUSES.includes(task.status));
	if (effectiveScope === "space") {
		activeTasks = siblingIds ? activeTasks.filter((task) => siblingIds.has(task.projectId)) : [];
	}
	// `is:hidden` / `is:hibernated` reveal on their own: a token that selects those tasks must not
	// search a pool they were already filtered out of.
	const queryWantsHidden = isFacetTokenActive(searchQuery, "is", "hidden") || isFacetTokenActive(searchQuery, "is", "hibernated");
	const revealHidden = showHidden || queryWantsHidden;
	// Pool BEFORE visibility filtering — feeds the funnel and the header counts.
	const scopedTasks = activeTasks;
	const manuallyHiddenCount = scopedTasks.filter((task) => task.hidden).length;
	const hibernatedOnlyCount = scopedTasks.filter((task) => isTaskNotRunning(task) && !task.hidden).length;
	const hiddenTaskCount = manuallyHiddenCount + hibernatedOnlyCount;
	const hiddenAttentionCount = scopedTasks.filter((task) => isOutOfDefaultList(task) && isAttentionTask(task)).length;
	if (!revealHidden) {
		activeTasks = activeTasks.filter((task) => !isOutOfDefaultList(task));
	}
	const allTasksHidden = !revealHidden && hiddenTaskCount > 0 && activeTasks.length === 0;
	const hiddenCountDetail = [
		manuallyHiddenCount > 0 ? t.plural("sidebar.hiddenTaskCount", manuallyHiddenCount) : null,
		hibernatedOnlyCount > 0 ? t.plural("sidebar.hibernatedTaskCount", hibernatedOnlyCount) : null,
	].filter(Boolean).join(" · ");
	// The dot exists because the row is absent. Once revealed, the row carries
	// its own attention marker and a second one on View is noise.
	const flagHiddenAttention = !revealHidden && hiddenAttentionCount > 0;

	const projectById = useMemo(() => {
		const map = new Map<string, Project>();
		if (allProjects) {
			for (const p of allProjects) map.set(p.id, p);
		}
		if (project) map.set(project.id, project);
		return map;
	}, [allProjects, project]);

	// PR badges from what each task already carries, kept fresh by the
	// `taskPrStatus` push. No `discoverProjectIds`: this surface spans EVERY
	// project in global scope, so the board's branch->PR lookup would fan out to
	// one `gh` call per project per minute instead of one. See
	// decisions/2026/08/30/sidebar-pr-badge-without-discovery-poll.md.
	const knowsProject = useCallback((projectId: string) => projectById.has(projectId), [projectById]);
	const taskPrMap = useTaskPrBadges({ tasks: activeTasks, knowsProject });

	// Token-DSL facet resolver, shared with the "Go to" palette (the Kanban board
	// keeps its own board-scoped one). Labels/statuses/spaces resolve per the
	// task's OWN project, so this cross-project pool filters correctly.
	const lineage = useTaskLineage();
	const { byId: epicsById } = useEpics();
	const resolver: FacetResolver = useMemo(
		() => buildFacetResolver({ agents, projectById, taskPorts, spaces, t, prNumberFor: (task) => taskPrMap.get(task.id)?.number ?? null, prStateFor: (task) => taskPrMap.get(task.id)?.mergeState?.state ?? null, lineage, currentProjectId: project?.id ?? null, epicsById }),
		[agents, projectById, taskPorts, spaces, t, taskPrMap, lineage, project, epicsById],
	);

	const priorityCandidates = useMemo<FilterFunnelOption[]>(
		() => ALL_PRIORITIES.map((p) => ({ facet: "priority" as const, value: p, label: `${p} — ${t(PRIORITY_NAME_KEYS[p])}` })),
		[t],
	);
	// Projects whose custom columns the sidebar renders and filters: all in global
	// scope, the space's members in space scope, just the current one otherwise.
	const scopeProjects = useMemo(() => {
		if (effectiveScope === "global") return Array.from(projectById.values());
		if (effectiveScope === "space" && siblingIds) return Array.from(projectById.values()).filter((p) => siblingIds.has(p.id));
		return project ? [project] : [];
	}, [effectiveScope, siblingIds, projectById, project]);

	// The sidebar offers only the active statuses it displays (STATUS_ORDER),
	// plus the custom columns of the projects in scope.
	const statusCandidates = useMemo<FilterFunnelOption[]>(() => {
		const byValue = new Map<string, FilterFunnelOption>();
		for (const status of STATUS_ORDER) {
			byValue.set(status.toLowerCase(), { facet: "status", value: status, label: getStatusLabel(status, t, project) });
		}
		for (const proj of scopeProjects) {
			for (const col of proj.customColumns ?? []) {
				const key = col.name.toLowerCase();
				if (!byValue.has(key)) byValue.set(key, { facet: "status", value: col.name, label: col.name, color: col.color });
			}
		}
		return [...byValue.values()];
	}, [scopeProjects, project, t]);

	const filterGroups = useMemo(
		() => buildFilterGroups(scopedTasks, resolver, {
			priorityCandidates,
			statusCandidates,
			flagLabels: {
				attention: t("filter.flag.attention"),
				port: t("filter.flag.port"),
				home: t("spaces.homeGroup"),
				hidden: t("filter.flag.hidden"),
				hibernated: t("filter.flag.hibernated"),
				keptAlive: t("filter.flag.keepAlive"),
			},
			typeLabels: {
				standard: t("createTask.taskTypeStandard"),
				coordinator: t("createTask.taskTypeCoordinator"),
				"pr-review": t("createTask.taskTypeReview"),
				"board-cleanup": t("createTask.taskTypeCleanup"),
			},
		}),
		[scopedTasks, resolver, priorityCandidates, statusCandidates, t],
	);

	if (searchQuery.trim()) {
		activeTasks = activeTasks.filter((task) => matchesTaskQuery(task, searchQuery, taskQueryContext(task, resolver)));
	}

	const siblingMap = useVariantGroups(sourceTasks);

	// Resolves a task's display color: its custom-column color when the task is
	// parked in a custom column, otherwise its built-in status hue. Mirrors the
	// kanban, where a custom-column task carries the column's color, not its
	// underlying status color.
	const taskColor = useCallback(
		(task: Task): string => {
			if (task.customColumnId) {
				const col = projectById
					.get(task.projectId)
					?.customColumns?.find((c) => c.id === task.customColumnId);
				if (col) return col.color;
			}
			return statusColors[task.status];
		},
		[projectById, statusColors],
	);

	// A rendered readiness-tier block.
	interface SidebarGroup {
		key: string;
		label: string;
		color: string;
		/** Rows on screen in render order; a collapsed parent's children are not among them. */
		tasks: Task[];
		nodes: SidebarNode[];
		count: number;
		/** The coordinators group: tasks only, no header row. */
		headerless?: boolean;
	}

	const sortOrder = useTaskSortOrder();

	// Custom columns in render order (project order) — mirrors the kanban's column order.
	const orderedCustomColumns = useMemo(() => {
		const cols: { projectId: string; columnId: string }[] = [];
		for (const p of scopeProjects) {
			for (const col of p.customColumns ?? []) cols.push({ projectId: p.id, columnId: col.id });
		}
		return cols;
	}, [scopeProjects]);

	// Readiness tiers: coordinators → NEEDS YOU → custom columns → WAITING. Grouping +
	// within-tier ordering is a pure function so it is unit-tested without
	// rendering; here we only map it to header chrome.
	const tiers = groupTasksIntoTiers(activeTasks, { scope: effectiveScope, orderedCustomColumns, sortOrder });
	const listedById = new Map(activeTasks.map((task) => [task.id, task]));
	const parentIdOf = (id: string) => {
		const listed = listedById.get(id);
		return (listed && parentTaskIdOf(listed)) ?? lineage.parentIdByChild.get(id) ?? null;
	};
	const nestedTiers = nested ? nestTiers(tiers, parentIdOf) : flatTiers(tiers);
	// The task whose completion ask is the dialog on screen: scrolled into view and lit.
	const askOnScreen = useCompletionAskOnScreen();
	// Neither the open task nor the one being asked about may hide in a folded parent.
	const heldOpen = new Set(nestedTiers.flatMap((tier) => parentsHolding(tier.nodes, (task) =>
		(task.id === activeTaskId && task.projectId === project?.id)
		|| (task.id === askOnScreen?.taskId && task.projectId === askOnScreen.projectId))));
	// A search hit is never left behind a collapsed parent.
	const isCollapsed = (taskId: string) => !searchQuery.trim() && !heldOpen.has(taskId) && collapsedIds.includes(taskId);
	const grouped: SidebarGroup[] = nestedTiers.map((tier) => {
		const rows = { tasks: visibleTasks(tier.nodes, isCollapsed), nodes: tier.nodes, count: tier.count };
		if (tier.kind === "coordinators") {
			return { key: tier.key, label: "", color: statusColors["in-progress"], ...rows, headerless: true };
		}
		if (tier.kind === "needs-you") {
			return {
				key: tier.key,
				label: t("sidebar.tier.needsYou"),
				// Warm attention hue (the "act now" zone), matching the bell.
				color: statusColors["user-questions"],
				...rows,
			};
		}
		if (tier.kind === "waiting") {
			return {
				key: tier.key,
				label: t(tier.tasks.every((task) => task.status === "in-progress") ? "sidebar.tier.working" : "sidebar.tier.waiting"),
				// Neutral grey — nothing needs the user in this zone.
				color: statusColors["review-by-ai"],
				...rows,
			};
		}
		// Custom column — resolve its own name + color from the owning project.
		const col = projectById.get(tier.projectId!)?.customColumns?.find((c) => c.id === tier.customColumnId);
		return {
			key: tier.key,
			label: col?.name ?? "",
			color: col?.color ?? statusColors["in-progress"],
			...rows,
		};
	});

	// Where the selected row sits in the rendered order. The reveal below fires on
	// this key alone, so a status change that reorders the list scrolls it back
	// into view while unrelated task updates leave the scroll position alone.
	const listRef = useRef<HTMLDivElement>(null);
	let selectedPositionKey: string | null = null;
	if (activeTaskId) {
		let index = 0;
		for (const group of grouped) {
			for (const task of group.tasks) {
				if (task.id === activeTaskId && task.projectId === project?.id) {
					selectedPositionKey = `${activeTaskId}:${group.key}:${index}`;
				}
				index++;
			}
		}
	}
	useRevealSelectedRow(listRef, activeTaskId ?? null, selectedPositionKey);

	let askPositionKey: string | null = null;
	if (askOnScreen) {
		let index = 0;
		for (const group of grouped) {
			for (const task of group.tasks) {
				if (task.id === askOnScreen.taskId && task.projectId === askOnScreen.projectId) {
					askPositionKey = `${task.id}:${group.key}:${index}`;
				}
				index++;
			}
		}
	}
	const askRowClearOfDialog = useRevealRowWhile(listRef, askOnScreen?.taskId ?? null, askOnScreen, askPositionKey);

	const handleSetPriority = useCallback(
		async (task: Task, priority: TaskPriority) => {
			// The task's OWN project, so it works in cross-project scopes too.
			await setTaskPriority({ taskId: task.id, projectId: task.projectId }, priority, t, dispatch);
		},
		[dispatch, t],
	);
	const handleSetHidden = useCallback(
		async (task: Task) => {
			try {
				const changed = await api.request.setTaskHidden({
					taskId: task.id,
					projectId: task.projectId,
					hidden: !task.hidden,
				});
				for (const changedTask of changed) dispatch({ type: "updateTask", task: changedTask });
			} catch (err) {
				toast.error(t("task.hiddenFailed", { error: String(err) }), { taskId: task.id });
			}
		},
		[dispatch, t],
	);

	const handleTaskClick = useLatestCallback((task: Task) => {
		if (task.shuttingDown) return;
		preview.close();
		const targetProjectId = task.projectId || project?.id;
		if (!targetProjectId) return;
		if (task.id === activeTaskId && project && targetProjectId === project.id) {
			navigate({ screen: "project", projectId: project.id });
			return;
		}
		navigate({
			screen: "project",
			projectId: targetProjectId,
			activeTaskId: task.id,
		});
	});
	const handlePreviewEnter = useLatestCallback(preview.handlers.onMouseEnter);
	const handlePreviewLeave = useLatestCallback(preview.handlers.onMouseLeave);

	const projectLabels = project?.labels ?? NO_LABELS;

	const searching = searchQuery.trim() !== "";

	function renderNode(node: SidebarNode, idx: number, depth: number): ReactNode {
		const { task } = node;
		const below = descendants(node);
		const collapsed = isCollapsed(task.id);
		const needingUser = below.filter(isAttentionTask).length;
		const isActive = task.id === activeTaskId && task.projectId === project?.id;
		const bellCount = bellCounts.get(task.id) ?? 0;
		const { agent, configLabel } = getTaskAgentMeta(task, agents);
		const taskProject = projectById.get(task.projectId) ?? project;
		// Dashboard mount: a task whose project is not in `allProjects`
		// cannot be rendered (the row needs its project for labels).
		if (!taskProject) return node.children.map((child, childIdx) => renderNode(child, childIdx, depth));
		const showProjectBadge = effectiveScope !== "project" && task.projectId !== project?.id;

		return (
			<div key={task.id}>
				{/* The row alone, without its children: what the reveal hooks measure. */}
				<div data-task-id={task.id}>
					{/* Dashed separator between tasks within the same group */}
					{idx > 0 && (
						<div className="mx-3 border-t border-dashed border-edge" />
					)}
					<ActiveTaskRow
						task={task}
						taskProject={taskProject}
						isActive={isActive}
						canNavigate={!isActive || returnToBoardOnActiveTaskClick}
						completionAskOnScreen={askOnScreen?.taskId === task.id && askOnScreen.projectId === task.projectId
							? (askRowClearOfDialog ? "lifted" : "lit")
							: undefined}
						bellCount={bellCount}
						agent={agent}
						agents={agents}
						configLabel={configLabel}
						labelsPool={taskProject.labels ?? projectLabels}
						groupMembers={task.groupId ? siblingMap.get(task.groupId) : undefined}
						projectBadgeName={showProjectBadge ? taskProject?.name ?? t("sidebar.unknownProject") : undefined}
						ports={taskPorts.get(task.id)}
						prInfo={taskPrMap.get(task.id)}
						statusColors={statusColors}
						color={taskColor(task)}
						dispatch={dispatch}
						navigate={navigate}
						onOpen={handleTaskClick}
						onSetPriority={handleSetPriority}
						onSetHidden={handleSetHidden}
						animateOut={!task.hidden && !revealHidden}
						onMouseEnter={handlePreviewEnter}
						onMouseLeave={handlePreviewLeave}
						closePreview={preview.close}
					/>
				</div>
				{node.children.length > 0 && (
					<>
						<button
							type="button"
							onClick={() => toggleCollapsed(task.id)}
							disabled={searching || heldOpen.has(task.id)}
							aria-expanded={!collapsed}
							className="flex w-full items-center gap-1.5 px-3 py-1.5 text-left text-dense text-fg-3 transition-colors duration-150 ease-out enabled:hover:text-fg focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent/60"
							data-testid={`sidebar-children-toggle-${task.id}`}
						>
							<svg
								aria-hidden
								className={`h-3 w-3 flex-shrink-0 motion-safe:transition-transform motion-safe:duration-150 motion-safe:ease-[cubic-bezier(0.2,0,0,1)] ${collapsed ? "" : "rotate-90"}`}
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								strokeWidth={2}
								strokeLinecap="round"
								strokeLinejoin="round"
							>
								<path d="M9 6l6 6-6 6" />
							</svg>
							<span className="truncate">{t.plural("sidebar.childTasks", below.length)}</span>
							{collapsed && needingUser > 0 && (
								<span className="ml-auto flex flex-shrink-0 items-center gap-1 text-fg-2">
									<span aria-hidden className="h-1.5 w-1.5 rounded-full" style={{ background: statusColors["user-questions"] }} />
									{t.plural("sidebar.childTasksNeedYou", needingUser)}
								</span>
							)}
						</button>
						{!collapsed && (
							<div
								role="group"
								aria-label={t("sidebar.childTasksOf", { title: getTaskTitle(task) })}
								className={depth < MAX_INDENT_DEPTH ? "ml-3 border-l border-edge" : ""}
							>
								{node.children.map((child, childIdx) => renderNode(child, childIdx, depth + 1))}
							</div>
						)}
					</>
				)}
			</div>
		);
	}

	return (
		<nav className="h-full flex flex-col bg-glass-panel" aria-label={t("nav.activeTasks")}>
			{/* Header */}
			<div className="flex items-center justify-between gap-2 px-3 py-2.5 border-b border-edge flex-shrink-0">
				<span className="min-w-0 flex flex-col">
					<span className="text-xs font-semibold text-fg-2 uppercase tracking-wider truncate">
						{t("sidebar.activeTasks")}
					</span>
					{!project && (
						<span className="text-fg-muted text-nano truncate">{t("spaces.acrossAllSpaces")}</span>
					)}
				</span>
				<div className="flex items-center gap-2 flex-shrink-0 h-5">
					{/* Dashboard mount: no scope switcher (global is the only scope),
					    but the mock's All / Needs-you preset over `is:attention`. */}
					{!project && (
						<div role="group" className="inline-flex items-center rounded-lg bg-raised p-0.5" aria-label={t("sidebar.scopeToggleTitle")}>
							{/* Presets toggle ONLY the `is:attention` token, so any other
							    filter the user set (space:, label:, free text) survives. */}
							{([
								{ key: "all", label: t("spaces.filterAll"), wantsAttention: false },
								{ key: "attention", label: t("spaces.filterNeedsYou"), wantsAttention: true },
							] as const).map(({ key, label, wantsAttention }) => {
								const attentionOn = isFacetTokenActive(searchQuery, "is", "attention");
								return (
									<button
										key={key}
										type="button"
										onClick={() => {
											if (attentionOn !== wantsAttention) {
												setSearchQuery(toggleFacetToken(searchQuery, "is", "attention"));
											}
										}}
										aria-pressed={attentionOn === wantsAttention}
										className={`px-2 py-0.5 rounded-md text-nano font-medium transition-colors ${
											attentionOn === wantsAttention ? "bg-accent/20 text-accent" : "text-fg-3 hover:text-fg-2"
										}`}
										data-testid={`sidebar-preset-${key}`}
									>
										{label}
									</button>
								);
							})}
						</div>
					)}
					{project && (
					<div
							role="group"
							data-help-id="sidebar.scope"
							className="inline-flex items-center gap-px rounded-lg bg-raised p-0.5"
							aria-label={t("sidebar.scopeToggleTitle")}
						>
						{/* Folder \u2014 this project only */}
						<Tooltip content={t("sidebar.scopeProject")} detail={t("ttip.sidebar.scopeProject")} placement="bottom">
							<button
								type="button"
								onClick={() => setScope("project")}
								aria-pressed={effectiveScope === "project"}
								aria-label={t("sidebar.scopeProject")}
								className={`${SCOPE_BUTTON_CLASS} ${SCOPE_STATE_CLASS(effectiveScope === "project")}`}
								data-testid="sidebar-scope-project"
							>
								{/* Nerd Font: nf-fa-folder_open_o (U+F115) \u2192 nf-fa-folder_open (U+F07C) */}
								<ScopeGlyph outline={"\uF115"} filled={"\uF07C"} active={effectiveScope === "project"} />
							</button>
						</Tooltip>
						{/* Ring \u2014 the current project's spaces (union of sibling projects).
						    Absent until a space exists at all: someone who never opted in
						    must see yesterday's switcher. Disabled (not hidden) when spaces
						    exist but this project is in none \u2014 the struck-through ring says
						    "off" outright and the tooltip teaches where to fix it. */}
						{spaces.length > 0 && (
						<Tooltip
							content={t("sidebar.scopeSpace")}
							detail={siblingIds === null ? t("ttip.sidebar.scopeSpaceDisabled") : t("ttip.sidebar.scopeSpace")}
							placement="bottom"
						>
							<button
								type="button"
								onClick={() => siblingIds !== null && setScope("space")}
								aria-pressed={effectiveScope === "space"}
								aria-disabled={siblingIds === null || undefined}
								aria-label={t("sidebar.scopeSpace")}
								className={`${SCOPE_BUTTON_CLASS} ${
									siblingIds === null
										? "text-fg-muted/50 cursor-not-allowed"
										: SCOPE_STATE_CLASS(effectiveScope === "space")
								}`}
								data-testid="sidebar-scope-space"
							>
								<SpaceScopeGlyph active={effectiveScope === "space"} struck={siblingIds === null} />
							</button>
						</Tooltip>
						)}
						{/* Globe \u2014 all projects */}
						<Tooltip content={t("sidebar.scopeGlobal")} detail={t("ttip.sidebar.scopeGlobal")} placement="bottom">
							<button
								type="button"
								onClick={() => setScope("global")}
								aria-pressed={effectiveScope === "global"}
								aria-label={t("sidebar.scopeGlobal")}
								className={`${SCOPE_BUTTON_CLASS} ${SCOPE_STATE_CLASS(effectiveScope === "global")}`}
								data-testid="sidebar-scope-global"
							>
								{/* Nerd Font: nf-cod-globe (U+EB01) \u2014 no filled counterpart, so the
								    active state rests on color alone. */}
								<ScopeGlyph outline={"\uEB01"} filled={"\uEB01"} active={effectiveScope === "global"} />
							</button>
						</Tooltip>
					</div>
					)}
					{activeTaskId && (
						<Tooltip content={t("sidebar.hide")} detail={t("ttip.sidebar.hide")} placement="bottom">
							<button
								type="button"
								onClick={() => {
									if (project) navigate({ screen: "task", projectId: project.id, taskId: activeTaskId });
								}}
								className="task-anim inline-flex items-center justify-center h-5 w-5 rounded text-fg-muted hover:text-accent hover:bg-fg/5 transition-[color,background-color,scale] duration-150 ease-out active:scale-[0.96]"
								aria-label={t("sidebar.hide")}
								data-testid="sidebar-hide"
							>
								{/* VS Code-style panel toggle; the counterpart lives in TaskHeader (isFullPage) */}
								<PanelLeftIcon open className="w-3.5 h-3.5" />
							</button>
						</Tooltip>
					)}
				</div>
			</div>

			{/* Search input + token-DSL filter funnel */}
			<div className="relative px-3 py-1.5 border-b border-edge flex-shrink-0 flex items-center gap-1.5">
				<div className="relative flex-1 min-w-0">
					<svg
						className="absolute left-2 top-1/2 -translate-y-1/2 w-3 h-3 text-fg-3 pointer-events-none"
						fill="none"
						viewBox="0 0 24 24"
						strokeWidth={1.5}
						stroke="currentColor"
					>
						<path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-5.197-5.197m0 0A7.5 7.5 0 105.196 5.196a7.5 7.5 0 0010.607 10.607z" />
					</svg>
					<input
						ref={searchRef}
						type="text"
						data-search-input="true"
						aria-label={t("sidebar.searchAriaLabel")}
						value={searchQuery}
						onChange={(e) => setSearchQuery(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Escape") {
								e.preventDefault();
								e.stopPropagation();
								setSearchQuery("");
								searchRef.current?.blur();
							}
						}}
						placeholder={t("sidebar.searchPlaceholder")}
						className="w-full pl-6 pr-5 py-1 text-xs bg-base border border-edge rounded-md text-fg placeholder:text-fg-muted focus:border-edge-active transition-colors"
					/>
					{searchQuery && (
						<button
							type="button"
							onClick={() => setSearchQuery("")}
							className="absolute right-1.5 top-1/2 -translate-y-1/2 text-fg-3 hover:text-fg text-xs leading-none transition-[color,scale] duration-150 ease-out active:scale-[0.96]"
						>
							×
						</button>
					)}
				</div>
				{/* In the filter row, not the header: a further header control truncates
				    the "Active Tasks" title. Its dot is the sole signal that a task out of
				    the list is asking for the user, since hiding never silences a task. */}
				<SidebarViewMenu
					attention={flagHiddenAttention ? t.plural("sidebar.hiddenAttentionCount", hiddenAttentionCount) : undefined}
					options={[
						{
							id: "nest",
							label: t("sidebar.nestTasks"),
							detail: t("sidebar.nestTasksHint"),
							checked: nested,
							onToggle: () => setNested(!nested),
						},
						{
							id: "show-hidden",
							label: t("sidebar.showHiddenTasks"),
							detail: hiddenCountDetail || t("sidebar.noHiddenTasks"),
							checked: showHidden,
							disabled: hiddenTaskCount === 0 && !showHidden,
							onToggle: () => setShowHidden(!showHidden),
						},
					]}
				/>
				<FilterFunnel query={searchQuery} onChange={setSearchQuery} groups={filterGroups} size="xs" helpTopicId="filters.dsl" />
			</div>

			{/* Feature-discovery tip — terminal-context tips lead here (see useTipRotation) */}
			{currentTip && tipState && (
				<div className="px-3 py-2 border-b border-edge flex-shrink-0" data-help-id="tips.card">
					<TipCard tip={currentTip} tipState={tipState} onChanged={applyTipState} compact />
				</div>
			)}

			{/* Task list */}
			<div ref={listRef} className="flex-1 overflow-y-auto overflow-x-hidden" data-help-id="sidebar.active-tasks">
				{effectiveScope !== "project" && (globalLoading || spacePoolPending) && grouped.length === 0 ? (
					<div className="px-3 py-6 text-center text-xs text-fg-muted">
						{t("sidebar.globalLoading")}
					</div>
				) : grouped.length === 0 ? (
					<div className="px-3 py-6 text-center text-xs text-fg-muted">
						{searchQuery.trim() ? (
							t("sidebar.noSearchResults")
						) : (
							<>
								<p>{t(allTasksHidden ? "sidebar.allTasksHidden" : "sidebar.noActiveTasks")}</p>
								<p className="mt-1">{t(allTasksHidden ? "sidebar.allTasksHiddenHint" : "sidebar.noActiveTasksHint")}</p>
							</>
						)}
					</div>
				) : (
					grouped.map(({ key: groupKey, label: groupLabel, color: groupColor, nodes: groupNodes, count: groupCount, headerless }, groupIdx) => (
						<div key={groupKey} data-sidebar-tier>
							{/* Solid separator between readiness-tier blocks */}
							{groupIdx > 0 && (
								<div className="mx-3 border-t border-edge" />
							)}

							{/* Tier header with count. No spinner: the WAITING tier merges
							    working + AI-review + PRs, so a tier-wide spinner would mislead;
							    the per-card rail busy-flow animation remains the cue. */}
							{!headerless && <div data-sidebar-tier-header className="relative px-3 py-1.5 flex items-center gap-2 sticky top-0 glass-bar z-10">
								{/* Faint zone wash + left bar so the tier reads as one color zone */}
								<span
									className="absolute inset-0 pointer-events-none"
									style={{ background: statusTint(groupColor, 0.1) }}
								/>
								<span
									className="absolute left-0 top-0 bottom-0 w-[3px]"
									style={{ background: groupColor }}
								/>
								<div
									className="w-2 h-2 rounded-full flex-shrink-0 relative"
									style={{ background: groupColor }}
								/>
								<span className="text-dense font-semibold text-fg-3 uppercase tracking-wider">
									{groupLabel}
								</span>
								<span className="text-dense text-fg-muted" data-testid={`sidebar-tier-count-${groupKey}`}>
									{groupCount}
								</span>
							</div>}

							{groupNodes.map((node, idx) => renderNode(node, idx, 0))}
						</div>
					))
				)}
			</div>

			{(() => {
				const hoveredTask = preview.state.activeTaskId
					? tasks.find((t) => t.id === preview.state.activeTaskId)
					: null;
				return (
					<TerminalPreviewPopover
						{...preview.state}
						taskId={hoveredTask?.id ?? null}
						projectId={project?.id ?? hoveredTask?.projectId ?? ""}
						overview={hoveredTask?.overview ?? null}
						userOverview={hoveredTask?.userOverview ?? null}
						description={hoveredTask?.description ?? null}
						attentionReasons={hoveredTask ? bellReasons?.get(hoveredTask.id) : undefined}
						task={hoveredTask}
						agents={agents}
					/>
				);
			})()}
		</nav>
	);
}

export default ActiveTasksSidebar;
