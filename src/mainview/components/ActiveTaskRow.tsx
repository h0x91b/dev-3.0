import { memo, useId, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type SyntheticEvent } from "react";
import { COORDINATOR_TITLE, TaskRoleChip } from "./TaskRoleBand";
import { TaskRefText } from "./TaskRefText";
import type { CodingAgent, Label, PortInfo, Project, Task, TaskPRBadgeInfo, TaskPriority, TaskStatus } from "../../shared/types";
import { getAllowedTransitions, getTaskTitle, isCoordinatorTask, isTaskAgentless, isTaskDisconnected, isTaskWorking } from "../../shared/types";
import { earlierPullRequests } from "../../shared/task-pull-requests";
import { api } from "../rpc";
import { toast } from "../toast";
import { useT } from "../i18n";
import { useStatusMenu } from "../hooks/useStatusMenu";
import { useContextMenu } from "../hooks/useContextMenu";
import { useNarrowViewport } from "../hooks/useNarrowViewport";
import { moveTaskToStatus } from "../utils/moveTaskToStatus";
import { reviewedPrLink } from "../utils/taskPrBadge";
import { useReducedMotion } from "../utils/useReducedMotion";
import type { AppAction, Route } from "../state";
import AgentLauncherBadge from "./AgentLauncherBadge";
import LabelChip from "./LabelChip";
import UsageLimitMark, { taskUsageLimit } from "./UsageLimitMark";
import { TaskMarkerItems, useTaskMarkerEntries } from "../task-markers/TaskMarkers";
import { labelTaskMarkers, placeTaskMarkers } from "../task-markers/registry";
import PipelineDropdown from "./PipelineDropdown";
import PortBadgeList from "./PortBadgeList";
import PriorityBadge from "./PriorityBadge";
import CompletionOfferMark from "./CompletionOfferMark";
import StatusMenuPortal from "./StatusMenuPortal";
import { LiveTaskAgeStamps } from "./TaskAgeStamps";
import TaskCardRail from "./TaskCardRail";
import TaskContextMenu from "./TaskContextMenu";
import TaskPrBadges from "./TaskPrBadges";
import ReviewedPrLink from "./ReviewedPrLink";
import TaskShutdownOverlay from "./TaskShutdownOverlay";
import Tooltip from "./Tooltip";
import { EyeIcon } from "./TaskIcons";
import VariantDots from "./VariantDots";
import { CAROUSEL_MAX_WIDTH } from "./MobileBoardCarousel";
import { startErrorMessage } from "../utils/preparationFailureMessage";

/** The sidebar counts seconds; the stamps subscribe themselves, so a tick never re-renders the row. */
const SIDEBAR_AGE_TICK_MS = 1000;

interface ActiveTaskRowProps {
	task: Task;
	/** The task's OWN project — custom columns and labels resolve against it. */
	taskProject: Project;
	isActive: boolean;
	canNavigate: boolean;
	/** This task's completion ask is the dialog on screen, so the row lights up. "lifted" also
	 *  draws it above the backdrop, which it does only when it clears the dialog panel sideways. */
	completionAskOnScreen?: "lit" | "lifted";
	bellCount: number;
	agent?: CodingAgent | null;
	agents: CodingAgent[];
	configLabel?: string;
	/** Labels the task's ids resolve against: its own project's, else the sidebar's. */
	labelsPool: Label[];
	/** The task's variant group; omitted for a task that has none. */
	groupMembers?: Task[];
	projectBadgeName?: string;
	ports?: PortInfo[];
	/** The task's pull request, when anything has ever seen one. */
	prInfo?: TaskPRBadgeInfo;
	statusColors: Record<TaskStatus, string>;
	/** Custom-column colour when parked in one, else the built-in status hue. */
	color: string;
	dispatch: Dispatch<AppAction>;
	navigate: (route: Route) => void;
	// Handlers take the task so the sidebar can pass one stable function to every
	// row; a per-row closure would defeat the memo.
	onOpen: (task: Task) => void;
	onSetPriority: (task: Task, priority: TaskPriority) => void;
	onSetHidden: (task: Task) => Promise<void>;
	/** True when hiding this row will drop it out of the list, so it earns the
	 *  exit animation. False in reveal mode, where it only dims in place. */
	animateOut: boolean;
	onMouseEnter: (taskId: string, anchor: HTMLElement, target: EventTarget | null) => void;
	onMouseLeave: () => void;
	/** Closes the hover terminal preview before navigating away. */
	closePreview: () => void;
}

/**
 * One row of the Active Tasks sidebar. Carries the same LIFECYCLE rail as the
 * Kanban card (`TaskCardRail`) so one vocabulary covers both surfaces, then
 * title → signals → a muted identity line: the agent config is the least
 * discriminating thing on the row and no longer opens it.
 */
function ActiveTaskRow({
	task,
	taskProject,
	isActive,
	canNavigate,
	completionAskOnScreen,
	bellCount,
	agent,
	agents,
	configLabel,
	labelsPool,
	groupMembers: groupMembersProp,
	projectBadgeName,
	ports,
	prInfo,
	statusColors,
	color,
	dispatch,
	navigate,
	onOpen,
	onSetPriority,
	onSetHidden,
	animateOut,
	onMouseEnter,
	onMouseLeave,
	closePreview,
}: ActiveTaskRowProps) {
	const t = useT();
	const markers = labelTaskMarkers(placeTaskMarkers(useTaskMarkerEntries(), { task, surface: "sidebar" }), t, { task, surface: "sidebar" });
	const reviewedPr = reviewedPrLink(task, prInfo);
	const narrow = useNarrowViewport(CAROUSEL_MAX_WIDTH);
	const statusMenu = useStatusMenu(narrow);
	const contextMenu = useContextMenu(task.shuttingDown);
	const [completing, setCompleting] = useState(false);
	const [cancelling, setCancelling] = useState(false);
	const [moving, setMoving] = useState(false);
	const [hiding, setHiding] = useState(false);
	const reducedMotion = useReducedMotion();

	const groupMembers = useMemo(() => groupMembersProp ?? [task], [groupMembersProp, task]);
	const assignedLabels = useMemo(
		() => (task.labelIds ?? []).flatMap((id) => labelsPool.find((label) => label.id === id) ?? []),
		[task.labelIds, labelsPool],
	);
	const openTask = () => onOpen(task);
	const activateRow = canNavigate ? openTask : closePreview;

	const displayTitle = getTaskTitle(task);
	const limitId = useId();
	const usageLimit = taskUsageLimit(task);
	const agentSummary = [agent?.name, configLabel].filter(Boolean).join(" · ");
	const busy = task.shuttingDown || task.preparing || moving;
	const disabled = busy || task.hibernated;
	// No agent (terminal gone, or only a shell left); the row still opens and the task can be
	// restarted from there, it just stops counting as one of the sessions running right now.
	const agentless = isTaskAgentless(task);
	const activeCol = task.customColumnId
		? (taskProject.customColumns ?? []).find((c) => c.id === task.customColumnId)
		: null;
	// The flowing highlight the thin rail used to carry: an agent is working right now.
	const isBusy = isTaskWorking(task);

	async function handleMove(newStatus: TaskStatus, opts?: { alwaysConfirm?: boolean; anchor?: HTMLElement }) {
		statusMenu.setOpen(false);
		await moveTaskToStatus({
			task,
			project: taskProject,
			newStatus,
			dispatch,
			t,
			onOpenTask: openTask,
			alwaysConfirm: opts?.alwaysConfirm,
			anchor: opts?.anchor,
			onMovingChange: setMoving,
		});
	}

	async function handleMoveToCustomColumn(customColumnId: string) {
		statusMenu.setOpen(false);
		setMoving(true);
		try {
			const updated = await api.request.moveTaskToCustomColumn({
				taskId: task.id,
				projectId: taskProject.id,
				customColumnId,
			});
			dispatch({ type: "updateTask", task: updated });
		} catch (err) {
			toast.error(t("task.failedMove", { error: startErrorMessage(err, t) }), { taskId: task.id });
		}
		setMoving(false);
	}

	// The ✓ acknowledges the click on the same tick — the dialog it opens still
	// has a git check streaming into it, so silence here reads as a dead button.
	async function handleComplete(e: React.MouseEvent) {
		e.stopPropagation();
		setCompleting(true);
		try {
			await handleMove("completed", { alwaysConfirm: true, anchor: e.currentTarget as HTMLElement });
		} finally {
			setCompleting(false);
		}
	}

	async function handleCancel(e: React.MouseEvent) {
		e.stopPropagation();
		setCancelling(true);
		try {
			await handleMove("cancelled", { alwaysConfirm: true, anchor: e.currentTarget as HTMLElement });
		} finally {
			setCancelling(false);
		}
	}

	async function handleSetHidden(e: React.MouseEvent) {
		e.stopPropagation();
		closePreview();
		try {
			if (animateOut && !reducedMotion) {
				setHiding(true);
				await new Promise((resolve) => setTimeout(resolve, 200));
			}
			await onSetHidden(task);
		} finally {
			setHiding(false);
		}
	}

	// Over the backdrop, a press must neither reach the backdrop below (it would answer
	// the ask) nor the row's own controls: swallow it in the capture phase.
	const lifted = completionAskOnScreen === "lifted";
	const swallow = lifted ? (e: SyntheticEvent) => {
		e.preventDefault();
		e.stopPropagation();
	} : undefined;
	const swallowQuietly = lifted ? (e: SyntheticEvent) => e.stopPropagation() : undefined;
	// React's wheel and touchmove listeners are passive, so the list would scroll under the modal.
	const rowRef = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		const row = rowRef.current;
		if (!lifted || !row) return;
		const block = (e: Event) => e.preventDefault();
		row.addEventListener("wheel", block, { passive: false });
		row.addEventListener("touchmove", block, { passive: false });
		return () => {
			row.removeEventListener("wheel", block);
			row.removeEventListener("touchmove", block);
		};
	}, [lifted]);

	return (
		<div
			ref={rowRef}
			data-hint-id={`task:${task.id}`}
			onMouseDownCapture={swallow}
			onClickCapture={swallow}
			onDoubleClickCapture={swallow}
			onContextMenuCapture={swallow}
			onPointerDownCapture={swallowQuietly}
			onTouchStartCapture={swallowQuietly}
			onKeyDownCapture={swallowQuietly}
			data-preserve-rename-focus={canNavigate ? undefined : ""}
			role={canNavigate ? "button" : "group"}
			tabIndex={!canNavigate || task.shuttingDown || lifted ? -1 : 0}
			aria-disabled={task.shuttingDown || undefined}
			aria-describedby={usageLimit ? limitId : undefined}
			// The row's explicit name overrides its descendants, so the role and
			// the markers only reach assistive tech from here.
			aria-label={
				[displayTitle, isCoordinatorTask(task) && t("task.coordinatorBadge"), ...markers.map((marker) => marker.label), task.hidden && t("task.hiddenFromSidebar")]
					.filter(Boolean)
					.join(" — ")
			}
			onMouseDown={(e) => {
				if (canNavigate || e.button !== 0) return;
				// Keep the editor focused unless the press belongs to a nested control.
				if ((e.target as Element).closest('button, a, input, select, textarea, [tabindex], [role="button"]') === e.currentTarget) {
					e.preventDefault();
				}
			}}
			onClick={(e) => {
				// A long press or a macOS Ctrl+click opened the menu; the click that follows it is not a tap.
				if (contextMenu.swallowClick(e)) return;
				activateRow();
			}}
			{...contextMenu.handlers}
			onContextMenu={(e) => {
				if (!e.currentTarget.contains(e.target as Node)) return;
				closePreview();
				contextMenu.handlers.onContextMenu(e);
			}}
			onKeyDown={(e) => {
				if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
					// A row outside the tab order relies on its controls for keyboard access.
					// React also bubbles keys from portals outside the row's DOM subtree.
					if (canNavigate ? e.target !== e.currentTarget : !e.currentTarget.contains(e.target as Node)) return;
					e.preventDefault();
					const rect = e.currentTarget.getBoundingClientRect();
					contextMenu.open({ x: rect.left + 24, y: rect.top + 24 });
					return;
				}
				if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
					e.preventDefault();
					activateRow();
				}
			}}
			onMouseEnter={(e) => {
				if (!task.shuttingDown && !lifted) onMouseEnter(task.id, e.currentTarget, e.target);
			}}
			onMouseLeave={onMouseLeave}
			data-completion-ask-on-screen={completionAskOnScreen}
			className={`group relative flex w-full items-stretch text-left transition-[color,background-color,opacity,transform] duration-200 ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none ${canNavigate ? "cursor-pointer" : "cursor-default"} focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent/60 ${
				task.shuttingDown
					? "grayscale opacity-40 pointer-events-none"
					: completionAskOnScreen
						// Lifted: z-91 clears the confirm backdrop (z-90) only while no ancestor forms a stacking
						// context; one that did would cap it and leave the row dimmed. Child styles keep the ring live.
						? `${lifted ? "z-[91] !cursor-default [&_*]:pointer-events-none " : ""}${task.hibernated || agentless ? "[&>*]:grayscale " : ""}bg-accent/30 ring-[3px] ring-inset ring-accent-emphasis`
						: task.hibernated || agentless
							? `grayscale opacity-60${canNavigate ? " hover:bg-elevated-hover" : ""}`
							: isActive
								? "bg-accent/20 ring-1 ring-inset ring-accent/50"
								: "hover:bg-elevated-hover"
			} ${hiding ? "pointer-events-none !opacity-0 motion-safe:-translate-x-4 motion-safe:scale-[0.98]" : task.hidden && !task.shuttingDown && !completionAskOnScreen ? "opacity-60" : ""}`}
		>
			{/* Faint status wash so the whole row carries its column color
			    (non-active rows only; active keeps its accent tint). */}
			{!isActive && !completionAskOnScreen && (
				<span className="absolute inset-0 pointer-events-none" style={{ background: `${color}0f` }} />
			)}

			{/* LIFECYCLE — the board's rail, unchanged. Wrapped so the busy flow can
			    sheen over it without forking the component. */}
			<span className="relative flex flex-shrink-0 overflow-hidden" data-testid={`sidebar-status-rail-${task.id}`}>
				<TaskCardRail
					status={task.status}
					project={taskProject}
					customColumn={activeCol ? { name: activeCol.name, color: activeCol.color } : null}
					color={color}
					bellCount={bellCount}
					disabled={disabled}
					canComplete={!disabled && getAllowedTransitions(task.status).includes("completed")}
					completing={completing}
					onOpenMenu={statusMenu.toggle}
					onComplete={handleComplete}
					// Same as the board card: a parked row trades its ✓ for ✕.
					canCancel={!busy && !!task.hibernated && getAllowedTransitions(task.status).includes("cancelled")}
					cancelling={cancelling}
					onCancel={handleCancel}
					menuTriggerRef={statusMenu.triggerRef}
					touch={narrow}
					autoLabel
					parked={task.hibernated === true || agentless}
				/>
				{isBusy && (
					<span
						aria-hidden
						className="pointer-events-none absolute inset-x-0 h-1/2 animate-rail-flow motion-reduce:animate-none"
						style={{ background: `linear-gradient(180deg, transparent, ${color}, transparent)`, opacity: 0.45 }}
					/>
				)}
			</span>

			{task.shuttingDown && <TaskShutdownOverlay />}

			<div className="min-w-0 flex-1 px-2.5 py-2">
				{/* A coordinator row carries no hide toggle (#2214). */}
				{!isCoordinatorTask(task) && <Tooltip content={task.hidden ? t("task.showInSidebar") : t("task.hideFromSidebar")}>
					<button
						type="button"
						onClick={handleSetHidden}
						// Resting visibility is a pointer-capability question, not a width
						// one: the sidebar does not render below `md` at all, so a
						// width-gated rule would only ever hide it. Where a hover pointer
						// exists the row reveals it; where none does it stays put and
						// grows a 44px hit area (the 24px glyph is the bare WCAG floor).
						className="task-anim absolute right-2 top-2 z-[1] inline-flex h-6 w-6 items-center justify-center rounded-md bg-raised text-fg-3 transition-[opacity,color,background-color,transform] duration-150 ease-out hover:bg-elevated hover:text-fg motion-safe:active:scale-[0.96] [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-focus-within:opacity-100 [@media(hover:none)]:before:absolute [@media(hover:none)]:before:-inset-2.5 [@media(hover:none)]:before:content-['']"
						aria-label={task.hidden ? t("task.showInSidebar") : t("task.hideFromSidebar")}
						data-testid={`sidebar-task-hidden-toggle-${task.id}`}
					>
						<EyeIcon off={!task.hidden} className="h-3.5 w-3.5" />
					</button>
				</Tooltip>}
				{/* Project badge (global/attention scope only) */}
				{projectBadgeName && (
					<Tooltip content={projectBadgeName}>
						<div
							className="mb-1 inline-flex items-center gap-1 max-w-[calc(100%-1.5rem)] text-micro font-semibold text-accent bg-accent/10 border border-accent/25 rounded px-1.5 py-[1px]"
							data-testid={`sidebar-project-badge-${task.id}`}
						>
							<span
								aria-hidden
								style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
								className="leading-none text-xs"
							>
								{""}
							</span>
							<span className="truncate">{projectBadgeName}</span>
						</div>
					</Tooltip>
				)}

				{/* CONTENT — the row's only visual focus. */}
				<div
					data-testid={`sidebar-task-title-${task.id}`}
					className={`text-xs leading-snug break-words ${isCoordinatorTask(task) ? `${COORDINATOR_TITLE} font-bold` : `pr-6 ${isActive ? "text-fg font-medium" : "text-fg-2"}`}`}
				>
					{displayTitle}
				</div>

				{/* Overview — shown only for the active task, and only if set. The
				    user's manual edit (`userOverview`) overrides the agent's
				    `overview`, so the user always sees the version they authored. */}
				{(() => {
					if (!isActive) return null;
					const effective = task.userOverview?.trim() || task.overview?.trim() || "";
					if (!effective) return null;
					return (
						<div
							className="mt-1.5 pt-1.5 border-t border-accent/20 text-xs leading-relaxed text-fg-2 whitespace-pre-wrap break-words"
							data-testid={`active-task-overview-${task.id}`}
						>
							<TaskRefText text={effective} contextProjectId={task.projectId} taskId={task.id} pathLinks={false} />
						</div>
					);
				})()}

				{/* SIGNALS — read-only facts, plus the priority picker. */}
				<div className="mt-1.5 flex items-center gap-1 min-w-0 flex-wrap">
					<PriorityBadge priority={task.priority} onChange={(priority) => onSetPriority(task, priority)} />
					<div className={usageLimit ? "text-micro leading-4 text-fg-3 font-mono shrink-0" : "text-nano text-fg-3 font-mono shrink-0"}>#{task.seq}</div>
					{usageLimit && <UsageLimitMark limit={usageLimit} showLabel id={limitId} />}
					<CompletionOfferMark task={task} testId={`sidebar-completion-offer-${task.id}`} />
					{task.hidden && (
						<Tooltip content={t("task.hiddenFromSidebar")}>
							<span className="inline-flex text-fg-muted" data-testid={`sidebar-task-hidden-badge-${task.id}`}>
								<EyeIcon off className="h-3 w-3" />
							</span>
						</Tooltip>
					)}
					{/* Git group leads the signals, mirroring the board bottom bar. The
					    merge verdict goes glyph-only here: its word is 77px of a 200px
					    line, and it survives in the tooltip, the name and the popover. */}
					{prInfo && (
						<TaskPrBadges prInfo={prInfo} projectId={task.projectId} taskId={task.id} earlierPullRequests={earlierPullRequests(task)} compact />
					)}
					{reviewedPr && <ReviewedPrLink pr={reviewedPr} testId={`sidebar-task-reviewed-pr-${task.id}`} />}
					{assignedLabels.map((label) => (
						<LabelChip key={label.id} label={label} size="compact" />
					))}
					<VariantDots
						groupMembers={groupMembers}
						currentTaskId={task.id}
						statusColors={statusColors}
						agents={agents}
						navigate={navigate}
						projectId={taskProject.id}
						onOpen={closePreview}
						size="sm"
						testId={`variant-indicator-${task.id}`}
					/>
				</div>

				{/* IDENTITY — one muted line, last. Same order as the card: the
				    backend qualifies the task, so it precedes the agent badge. The
				    status age rides this line rather than the signals line: it is
				    metadata, and its 22px were what pushed a PR badge onto row two. */}
				<div className="mt-1 flex items-center gap-1.5 min-w-0">
				<Tooltip content={agentSummary} disabled={!agentSummary}>
					<div className="flex min-w-0 flex-1 items-center gap-1.5" data-testid={`sidebar-identity-${task.id}`}>
						<TaskMarkerItems entries={markers.map((marker) => marker.entry)} task={task} surface="sidebar" />
						{isCoordinatorTask(task) && <TaskRoleChip role="coordinator" testId="sidebar-coordinator-badge" />}
						{agent && <AgentLauncherBadge agent={agent} size={12} />}
						{task.taskType === "pr-review" && (
							<span
								data-testid="sidebar-pr-review-badge"
								title={t("task.prReviewHint")}
								className="inline-flex flex-shrink-0 items-center text-nano font-semibold uppercase tracking-[0.06em] text-fg-3"
							>
								{t("task.prReviewBadge")}
							</span>
						)}
						{task.hibernated && (
							<span
								data-testid="sidebar-hibernated-badge"
								title={t("task.hibernatedHint")}
								className="inline-flex flex-shrink-0 items-center rounded border border-dashed border-edge-active px-1 py-px text-nano font-semibold uppercase tracking-[0.06em] text-fg-muted"
							>
								{t("task.hibernatedBadge")}
							</span>
						)}
						{agentless && (
							<span
								data-testid="sidebar-no-agent-badge"
								title={isTaskDisconnected(task) ? t("task.disconnectedHint") : t("task.agentExitedHint")}
								className="inline-flex flex-shrink-0 items-center rounded border border-dashed border-edge-active px-1 py-px text-nano font-semibold uppercase tracking-[0.06em] text-fg-muted"
							>
								{t("task.noAgentBadge")}
							</span>
						)}
						<div className="min-w-0 flex-1 truncate text-nano font-mono text-fg-muted">{agentSummary}</div>
					</div>
				</Tooltip>
				<LiveTaskAgeStamps task={task} tickMs={SIDEBAR_AGE_TICK_MS} testId={`sidebar-age-${task.id}`} />
				</div>

				{ports && ports.length > 0 && <PortBadgeList ports={ports} testId={`sidebar-ports-${task.id}`} />}
			</div>

			<StatusMenuPortal
				menu={statusMenu}
				narrow={narrow}
				title={t("task.moveTo")}
				sheetTestId={`sidebar-status-sheet-${task.id}`}
			>
				<PipelineDropdown
					currentStatus={task.status}
					onMove={handleMove}
					onMoveToCustomColumn={handleMoveToCustomColumn}
					customColumns={taskProject.customColumns}
					currentCustomColumnId={task.customColumnId}
					project={taskProject}
					size={narrow ? "touch" : undefined}
					hideHeader={narrow}
				/>
			</StatusMenuPortal>

			<TaskContextMenu
				task={task}
				project={taskProject}
				dispatch={dispatch}
				pos={contextMenu.pos}
				onClose={contextMenu.close}
				onOpenTask={openTask}
				testId={`sidebar-task-menu-${task.id}`}
			/>
		</div>
	);
}

export default memo(ActiveTaskRow);
