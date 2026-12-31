import { Fragment, memo, useState, useRef, useEffect, useLayoutEffect, type Dispatch } from "react";
import { toast } from "../toast";
import { createPortal } from "react-dom";
import type { CodingAgent, DevServerSummary, Epic, PortInfo, Project, ResourceUsage, Task, TaskPRBadgeInfo, TaskPriority, TaskStatus } from "../../shared/types";
import { ACTIVE_STATUSES, getAllowedTransitions, getPreparingStageProgress, getTaskTitle, isCoordinatorTask, isTaskAgentless, isTaskDisconnected, isTaskStoppedOnFailure, projectDisplayName } from "../../shared/types";
import { earlierPullRequests } from "../../shared/task-pull-requests";
import { getTaskOpenMode, type AppAction, type Route } from "../state";
import { api } from "../rpc";
import { confirm } from "../confirm";
import { messageNamingTask } from "../utils/taskDialogInfo";
import { renderTaskLinks, taskLinkSlot } from "./TaskSeqLink";
import { openTaskBySeq } from "../task-ref-open";
import { useLocale, useT } from "../i18n";
import { createProjectLabel } from "../utils/createProjectLabel";
import { formatBytes } from "../utils/formatBytes";
import { useCores } from "../utils/useCores";
import { isKnownPreparationFailure, preparationBannerText, startErrorMessage } from "../utils/preparationFailureMessage";
import { classifyPreparationFailure } from "../../shared/preparation-failure";
import { formatCountdown } from "../../shared/duration";
import { trackEvent } from "../analytics";
import { agentTelemetryId } from "../../shared/telemetry-agent";
import { useStatusColors } from "../hooks/useStatusColors";
import { useTerminalPreview } from "../hooks/useTerminalPreview";
import { useIsTruncated } from "../hooks/useIsTruncated";
import { useShedOnOverflow } from "../hooks/useShedOnOverflow";
import { useLiveSessionStats } from "../hooks/useLiveSessionStats";
import { launchConfigDrift } from "../../shared/session-stats";
import { agentKey } from "../../shared/agent-adapters/families";
import LabelChip from "./LabelChip";
import UsageLimitMark, { taskUsageLimit } from "./UsageLimitMark";
import LabelPicker from "./LabelPicker";
import PriorityBadge from "./PriorityBadge";
import VariantDots from "./VariantDots";
import LineageCluster from "./LineageCluster";
import { DependencyBlockedIcon, StartAfterCompletedIcon, StartAfterMergedIcon } from "./LineageIcons";
import { formatDependencyRefs, type DependencySummary } from "../../shared/task-dependencies";
import { COORDINATOR_CARD_HALO, TaskRoleBand, taskRole } from "./TaskRoleBand";
import EpicChip from "./EpicChip";
import { useEpics } from "../hooks/useEpics";
import type { CardLineage } from "../utils/taskLineage";
import { TaskMarkers } from "../task-markers/TaskMarkers";
import CompletionOfferMark from "./CompletionOfferMark";
import OpenInMenu from "./OpenInMenu";
import TerminalPreviewPopover from "./TerminalPreviewPopover";
import { moveTaskToStatus } from "../utils/moveTaskToStatus";
import { reviewedPrLink } from "../utils/taskPrBadge";
import TaskDetailModal from "./TaskDetailModal";
import PipelineDropdown, { PipelineMenuAction } from "./PipelineDropdown";
import { OpenInIcon, PlayIcon, SendLaterIcon, WatchIcon, WatchingIcon } from "./TaskIcons";
import TaskCardRail from "./TaskCardRail";
import { LiveTaskAgeStamps, type AgeStampsFit } from "./TaskAgeStamps";
import StatusMenuPortal from "./StatusMenuPortal";
import { useStatusMenu } from "../hooks/useStatusMenu";
import { useContextMenu } from "../hooks/useContextMenu";
import TaskContextMenu from "./TaskContextMenu";
import { useNarrowViewport } from "../hooks/useNarrowViewport";
import { useIsControlHidden } from "../hooks/useIsControlHidden";
import { useMobile } from "../hooks/useMobile";
import { CAROUSEL_MAX_WIDTH } from "./MobileBoardCarousel";
import ScheduleMessageModal from "./ScheduleMessageModal";
import ScheduledMessagesChip from "./ScheduledMessagesChip";
import HeldMessagesChip from "./HeldMessagesChip";
import BackgroundWorkLine from "./BackgroundWorkLine";
import { useBackgroundWork } from "../background-work";
import AgentLauncherBadge from "./AgentLauncherBadge";
import { taskCardAgent } from "../utils/taskCardAgent";
import { PreparingStepTime, preparingLabels } from "./TaskPreparingView";
import Tooltip from "./Tooltip";
import TaskShutdownOverlay from "./TaskShutdownOverlay";
import TaskPrBadges from "./TaskPrBadges";
import ReviewedPrLink from "./ReviewedPrLink";
import { setTaskPriority } from "../utils/setTaskPriority";

/** Deferred-time glyph for the scheduled-launch countdown badge. */
function ClockIcon({ className }: { className?: string }) {
	return (
		<svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round">
			<circle cx="12" cy="12" r="9" />
			<path d="M12 7v5l3 2" />
		</svg>
	);
}

interface TaskCardProps {
	task: Task;
	project: Project;
	dispatch: Dispatch<AppAction>;
	navigate: (route: Route) => void;
	agents: CodingAgent[];
	onLaunchVariants: (task: Task, targetStatus: TaskStatus) => void;
	onAddAttempts: (task: Task) => void;
	onDragStart: (taskId: string) => void;
	resourceUsage?: ResourceUsage;
	bellCount?: number;
	/** Accumulated attention reasons (from `dev3 attention`), shown in the hover preview. */
	bellReasons?: string[];
	ports?: PortInfo[];
	devServer?: DevServerSummary;
	isActiveInSplit?: boolean;
	isMoving?: boolean;
	onSetMoving?: (taskId: string, isMoving: boolean) => void;
	/** The task's variant group, when it has one. Per card, not the board's whole map, so one task's change leaves other cards' props equal. */
	groupMembers?: Task[];
	prInfo?: TaskPRBadgeInfo;
	/** Opens the selected task's diff at its first unresolved review thread. */
	onOpenUnresolvedComments?: (task: Task) => void;
	/** Reopens the New Task popup on a draft card instead of the detail modal. */
	onEditDraft?: (task: Task) => void;
	/**
	 * Name the card's project on the card. Identity, not an action: plain text, no
	 * focus, no menu row, and it spends none of the card's action slots. Set only
	 * where more than one project shares a board (the unified space board).
	 */
	showProjectMark?: boolean;
	/** Where the task came from and what it created — see LineageCluster. */
	lineage?: CardLineage;
	/** The tasks this one depends on, resolved against its board; absent when it has none. */
	dependency?: DependencySummary;
	/** Filter the board to an epic; without it the epic chip is plain text. */
	onFilterByEpic?: (epic: Epic) => void;
}

function TaskCard({ task, project, dispatch, navigate, agents, onLaunchVariants, onAddAttempts, onDragStart: onDragStartProp, resourceUsage, bellCount = 0, bellReasons, ports, devServer, isActiveInSplit = false, isMoving: isMovingProp = false, onSetMoving, groupMembers: groupMembersProp, prInfo, onOpenUnresolvedComments, onEditDraft, showProjectMark = false, lineage, dependency, onFilterByEpic }: TaskCardProps) {
	const { byId: epicsById } = useEpics();
	const epic = task.epicId ? epicsById.get(task.epicId) : undefined;
	const t = useT();
	const cores = useCores();
	const statusColors = useStatusColors();
	const narrow = useNarrowViewport(CAROUSEL_MAX_WIDTH);
	const isMobile = useMobile();
	// The "spawn-variant" control (§5.10) hides only creation; existing variants stay usable.
	const spawnVariantHidden = useIsControlHidden("spawn-variant");
	const [moving, setMoving] = useState(false);
	const [quickCompleting, setQuickCompleting] = useState(false);
	const [quickCancelling, setQuickCancelling] = useState(false);
	const [cancellingPreparation, setCancellingPreparation] = useState(false);
	const statusMenu = useStatusMenu(narrow);
	const { open: menuOpen, setOpen: setMenuOpen } = statusMenu;
	const [detailOpen, setDetailOpen] = useState(false);
	const [pickerOpen, setPickerOpen] = useState(false);
	const pickerAnchorRef = useRef<HTMLButtonElement>(null);
	/** Mobile has no "+ Add label" button, so the picker anchors to the chip row. */
	const labelRowRef = useRef<HTMLDivElement>(null);

	const groupMembers = task.groupId ? (groupMembersProp ?? EMPTY_GROUP) : EMPTY_GROUP;

	const backgroundWork = useBackgroundWork(task);
	const waitsBeside = ACTIVE_STATUSES.includes(task.status) && !task.hibernated && (task.status === "in-progress") !== (backgroundWork?.released === true) ? backgroundWork : null;
	// Read at every open, the reopen after a seq/pr chip yields included.
	const preview = useTerminalPreview({ canOpen: () => isActive && !menuOpen && !isShuttingDown });
	const cardRef = useRef<HTMLDivElement>(null);

	// Ports popover state
	const [portsPopoverOpen, setPortsPopoverOpen] = useState(false);
	const [portsPopoverPos, setPortsPopoverPos] = useState({ top: 0, left: 0 });
	const [portsPopoverVisible, setPortsPopoverVisible] = useState(false);
	const portsPopoverRef = useRef<HTMLDivElement>(null);
	const portsAnchorRef = useRef<HTMLButtonElement>(null);

	// "Open in..." menu, opened from the action strip. Right-click opens the full
	// task menu instead (`contextMenu`).
	const [ctxMenuOpen, setCtxMenuOpen] = useState(false);
	const [ctxMenuPos, setCtxMenuPos] = useState({ top: 0, left: 0 });
	const contextMenu = useContextMenu(task.shuttingDown);

	const isPreparing = task.preparing === true;
	// Transient teardown window pushed by the server while completing/cancelling
	// (destroy session → cleanup script → remove worktree). Unlike `preparing`,
	// the card is NOT openable — the worktree/session are being destroyed.
	const isShuttingDown = task.shuttingDown === true;
	const isDisabled = moving || isMovingProp || isPreparing || cancellingPreparation || isShuttingDown;
	const isTodo = task.status === "todo";
	// An unfinished draft: not runnable, and a click reopens the New Task popup.
	const isDraft = task.draft === true;
	// Parked: agent, terminal and dev server killed, worktree intact. The card is
	// inert (no drag, no column change) but still opens, and still cancels.
	const isHibernated = task.hibernated === true;
	// Its session died with the app (force quit, reboot). Nothing was lost, but
	// nothing is running either — the card must not pass for live work.
	const isDisconnected = isTaskDisconnected(task);
	const isAgentless = isTaskAgentless(task);
	const isCoordinator = isCoordinatorTask(task);
	const role = taskRole(task);
	const isCancelled = task.status === "cancelled";
	const isActive = ACTIVE_STATUSES.includes(task.status);
	const isCompleting = (moving || isMovingProp) && (task.status === "completed" || task.status === "cancelled");
	const color = statusColors[task.status];

	// Deferred launch ("Start in…") — countdown badge with Start now / Cancel.
	// Only meaningful on todo cards; the field vanishes when the launch fires.
	const sched = isTodo ? task.scheduledLaunch : null;
	const [schedPopoverOpen, setSchedPopoverOpen] = useState(false);
	const [, setSchedTick] = useState(0);
	useEffect(() => {
		if (!sched) return;
		// Re-render every 30s so the countdown stays fresh without a per-second tick.
		const id = setInterval(() => setSchedTick((n) => n + 1), 30_000);
		return () => clearInterval(id);
	}, [sched?.at]);

	async function handleCancelSchedule(e: React.MouseEvent) {
		e.stopPropagation();
		setSchedPopoverOpen(false);
		try {
			const updated = await api.request.cancelScheduledLaunch({ taskId: task.id, projectId: project.id });
			dispatch({ type: "updateTask", task: updated });
		} catch (err) {
			toast.error(t("task.scheduleCancelFailed", { error: String(err) }), { taskId: task.id });
		}
	}

	// "Start after" — a todo task waiting on another one; same slot, same popover as "Start in".
	const launchAfter = isTodo ? task.launchAfter : null;
	const [afterPopoverOpen, setAfterPopoverOpen] = useState(false);
	// Portaled above the chip: inside the card its overflow clipped every item but the first.
	const [afterMenuPos, setAfterMenuPos] = useState<{ left: number; bottom: number } | null>(null);
	const afterChipRef = useRef<HTMLButtonElement>(null);
	const afterMenuRef = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (!afterPopoverOpen) return;
		const onPointer = (e: MouseEvent) => {
			const target = e.target as Node;
			if (afterMenuRef.current?.contains(target) || afterChipRef.current?.contains(target)) return;
			setAfterPopoverOpen(false);
		};
		const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setAfterPopoverOpen(false); };
		// Fixed to where the chip was: only a scroll that moves the chip would leave it floating.
		const onScroll = (e: Event) => {
			const scrolled = e.target;
			const chip = afterChipRef.current;
			if (scrolled === document || (scrolled instanceof Node && chip && scrolled.contains(chip))) setAfterPopoverOpen(false);
		};
		document.addEventListener("mousedown", onPointer);
		document.addEventListener("keydown", onKey);
		window.addEventListener("scroll", onScroll, true);
		return () => {
			document.removeEventListener("mousedown", onPointer);
			document.removeEventListener("keydown", onKey);
			window.removeEventListener("scroll", onScroll, true);
		};
	}, [afterPopoverOpen]);

	async function handleStartAfterNow(e: React.MouseEvent) {
		e.stopPropagation();
		setAfterPopoverOpen(false);
		try {
			await api.request.startTaskLaunchAfterNow({ taskId: task.id, projectId: project.id });
		} catch (err) {
			toast.error(t("launch.failedLaunch", { error: String(err) }), { taskId: task.id });
		}
	}

	async function handleToggleStartWithoutAsking(e: React.MouseEvent) {
		e.stopPropagation();
		if (!launchAfter) return;
		const preApproved = !launchAfter.preApproved;
		setAfterPopoverOpen(false);
		if (preApproved && !(await confirm({
			title: t("task.startWithoutAskingConfirmTitle"),
			message: t(launchAfter.until === "merged" ? "task.startWithoutAskingConfirmMerged" : "task.startWithoutAskingConfirm", {
				seq: taskLinkSlot("after", String(launchAfter.seq)),
				armedSeq: launchAfter.armedBy ? taskLinkSlot("armed", String(launchAfter.armedBy.seq)) : "",
			}),
			taskLinks: {
				after: { seq: launchAfter.seq, projectId: task.projectId, taskId: launchAfter.taskId, hint: t("taskRef.openBehindDialog") },
				armed: launchAfter.armedBy?.projectId
					? { seq: launchAfter.armedBy.seq, projectId: launchAfter.armedBy.projectId, taskId: launchAfter.armedBy.taskId, hint: t("taskRef.openBehindDialog") }
					: null,
			},
			confirmLabel: t("task.startWithoutAsking"),
		}))) return;
		try {
			const updated = await api.request.setTaskLaunchAfterPreApproved({ taskId: task.id, projectId: project.id, armedAt: launchAfter.armedAt, preApproved });
			dispatch({ type: "updateTask", task: updated });
		} catch (err) {
			toast.error(t("task.startWithoutAskingFailed", { error: String(err) }), { taskId: task.id });
		}
	}

	async function handleRemoveStartAfter(e: React.MouseEvent) {
		e.stopPropagation();
		setAfterPopoverOpen(false);
		try {
			const updated = await api.request.clearTaskLaunchAfter({ taskId: task.id, projectId: project.id });
			dispatch({ type: "updateTask", task: updated });
		} catch (err) {
			toast.error(t("task.startAfterRemoveFailed", { error: String(err) }), { taskId: task.id });
		}
	}

	// A deleted start branch strands a To Do task; restarting from the base branch is the way out.
	const [resettingStartBranch, setResettingStartBranch] = useState(false);
	const startBranchMissing = isTodo && !isDraft
		&& classifyPreparationFailure(task.preparationError).kind === "start-branch-missing";
	const isReviewTask = task.taskType === "pr-review";
	const startFromBaseText = t("task.startFromBase", { base: project.defaultBaseBranch || "main" });

	async function handleStartFromBase(e: React.MouseEvent) {
		e.stopPropagation();
		setResettingStartBranch(true);
		let updated: Task;
		try {
			updated = await api.request.setTaskStartBranch({ taskId: task.id, projectId: project.id, branch: null });
			dispatch({ type: "updateTask", task: updated });
		} catch (err) {
			toast.error(t("task.startFromBaseFailed", { error: String(err) }), { taskId: task.id });
			return;
		} finally {
			setResettingStartBranch(false);
		}
		onLaunchVariants(updated, "in-progress");
	}

	// Scheduled messages ("Send later") — a queue on a live-agent task; the chip
	// shares the deferred-timer slot with `scheduledLaunch` (never coexist: todo
	// vs live). Rendering + queue controls live in ScheduledMessagesChip.
	const hasLiveAgent = isActive && !!task.worktreePath;
	const [scheduleMsgOpen, setScheduleMsgOpen] = useState(false);

	async function handleSetPriority(priority: TaskPriority) {
		await setTaskPriority({ taskId: task.id, projectId: project.id }, priority, t, dispatch);
	}

	async function handleStartScheduledNow(e: React.MouseEvent) {
		e.stopPropagation();
		setSchedPopoverOpen(false);
		try {
			// Spawned/updated tasks arrive via the taskUpdated push broadcast;
			// no local dispatch needed beyond kicking off the RPC.
			await api.request.startScheduledLaunchNow({ taskId: task.id, projectId: project.id });
		} catch (err) {
			toast.error(t("launch.failedLaunch", { error: String(err) }), { taskId: task.id });
		}
	}

	// Ports popover: click outside to close
	useEffect(() => {
		if (!portsPopoverOpen) return;
		function handleClick(e: MouseEvent) {
			if (
				portsPopoverRef.current &&
				!portsPopoverRef.current.contains(e.target as Node) &&
				portsAnchorRef.current &&
				!portsAnchorRef.current.contains(e.target as Node)
			) {
				setPortsPopoverOpen(false);
			}
		}
		document.addEventListener("mousedown", handleClick);
		return () => document.removeEventListener("mousedown", handleClick);
	}, [portsPopoverOpen]);

	// Ports popover: viewport clamping (only reposition on open, not on port data updates)
	useLayoutEffect(() => {
		if (!portsPopoverOpen || !portsPopoverRef.current || !portsAnchorRef.current) return;
		const menu = portsPopoverRef.current.getBoundingClientRect();
		const trigger = portsAnchorRef.current.getBoundingClientRect();
		const vw = window.innerWidth;
		const vh = window.innerHeight;
		const pad = 8;
		let top = trigger.bottom + 6;
		let left = trigger.left;
		if (top + menu.height > vh - pad) top = trigger.top - menu.height - 6;
		if (left + menu.width > vw - pad) left = vw - menu.width - pad;
		if (left < pad) left = pad;
		if (top < pad) top = pad;
		setPortsPopoverPos({ top, left });
		setPortsPopoverVisible(true);
	}, [portsPopoverOpen]);

	// The ✓ acknowledges the click on the same tick — the dialog it opens still
	// has a git check streaming into it, so silence here reads as a dead button.
	async function handleQuickComplete(e: React.MouseEvent) {
		e.stopPropagation();
		setQuickCompleting(true);
		try {
			await handleMove("completed", { alwaysConfirm: true });
		} finally {
			setQuickCompleting(false);
		}
	}

	// Same contract as the ✓, for the one card whose Move-to menu is off.
	async function handleQuickCancel(e: React.MouseEvent) {
		e.stopPropagation();
		setQuickCancelling(true);
		try {
			await handleMove("cancelled", { alwaysConfirm: true });
		} finally {
			setQuickCancelling(false);
		}
	}

	async function handleMove(newStatus: TaskStatus, opts?: { alwaysConfirm?: boolean }) {
		// Intercept: todo → active status opens the LaunchVariantsModal
		if (task.status === "todo" && ACTIVE_STATUSES.includes(newStatus)) {
			setMenuOpen(false);
			// A draft would be refused by the lifecycle machine at the end of the
			// launch flow — say so now instead of walking the user through it.
			if (isDraft) {
				toast.error(t("kanban.draftNotDroppable"), { taskId: task.id });
				return;
			}
			onLaunchVariants(task, newStatus);
			return;
		}

		setMenuOpen(false);
		const isTerminal = newStatus === "completed" || newStatus === "cancelled";

		await moveTaskToStatus({
			task,
			project,
			newStatus,
			dispatch,
			t,
			onOpenTask: openTaskFromDialog,
			alwaysConfirm: opts?.alwaysConfirm,
			onMovingChange: (moving) =>
				isTerminal ? onSetMoving?.(task.id, moving) : setMoving(moving),
		});
	}

	async function handleMoveToCustomColumn(customColumnId: string) {
		setMenuOpen(false);
		setMoving(true);
		try {
			const updated = await api.request.moveTaskToCustomColumn({
				taskId: task.id,
				projectId: project.id,
				customColumnId,
			});
			dispatch({ type: "updateTask", task: updated });
			trackEvent("task_moved", { from_status: task.status, to_status: "custom", agent_name: agentTelemetryId(task.agentId) });
		} catch (err) {
			toast.error(t("task.failedMove", { error: startErrorMessage(err, t) }), { taskId: task.id });
		}
		setMoving(false);
	}

	async function handleDelete() {
		setMenuOpen(false);
		const confirmed = await confirm({
			title: t("task.delete"),
			...messageNamingTask(task, displayTitle, t, (title) => t("task.confirmDelete", { title })),
			confirmLabel: t("task.deleteConfirmLabel"),
			danger: true,
		});
		if (!confirmed) return;
		try {
			await api.request.deleteTask({
				taskId: task.id,
				projectId: project.id,
			});
			dispatch({ type: "removeTask", taskId: task.id });
			trackEvent("task_deleted");
		} catch (err) {
			toast.error(t("task.failedDelete", { error: String(err) }), { taskId: task.id });
		}
	}

	async function handleCancelPreparation(e: React.MouseEvent) {
		e.stopPropagation();
		if (cancellingPreparation) return;
		setCancellingPreparation(true);
		try {
			const updated = await api.request.cancelTaskPreparation({
				taskId: task.id,
				projectId: project.id,
			});
			dispatch({ type: "updateTask", task: updated });
		} catch (err) {
			toast.error(t("task.failedMove", { error: startErrorMessage(err, t) }), { taskId: task.id });
			setCancellingPreparation(false);
			return;
		}
		setCancellingPreparation(false);
	}

	/** X button handler: cancel (from todo) or delete (from cancelled), with confirmation */
	async function handleDismiss(e: React.MouseEvent) {
		e.stopPropagation();
		if (isTodo) {
			const confirmed = await confirm({
				title: t("task.cancel"),
				...messageNamingTask(task, displayTitle, t, (title) => t("task.confirmCancel", { title })),
				confirmLabel: t("task.confirmCancelLabel"),
				danger: true,
			});
			if (!confirmed) return;
			handleMove("cancelled");
		} else if (isCancelled) {
			handleDelete();
		}
	}

	const isCompleted = task.status === "completed";
	const preparingStage = task.preparingStage ?? "resolving-config";
	const preparingProgress = Math.max(
		4,
		Math.min(
			100,
			typeof task.preparingProgress === "number"
				? task.preparingProgress
				: getPreparingStageProgress(preparingStage),
		),
	);
	const { title: preparingTitle, stage: preparingStageLabel } = preparingLabels(task, t);

	function handleClick(e: React.MouseEvent) {
		if (contextMenu.swallowClick(e)) return;
		// A still-preparing task is `isDisabled` (no drag, dimmed) but must remain
		// openable so the main view can show its loading state instead of leaving
		// the previously-active task's terminal on screen.
		if (isDisabled && !isPreparing) return;
		if (cancellingPreparation) return;
		if (isDraft && onEditDraft && !menuOpen) {
			onEditDraft(task);
			return;
		}
		if (isActive && !menuOpen) {
			preview.close();
			const openMode = getTaskOpenMode();
			if (openMode === "fullscreen") {
				navigate({ screen: "task", projectId: project.id, taskId: task.id });
			} else if (isActiveInSplit) {
				// Toggle: clicking the already-active card closes the split
				navigate({ screen: "project", projectId: project.id });
			} else {
				navigate({
					screen: "project",
					projectId: project.id,
					activeTaskId: task.id,
				});
			}
		} else if ((isCompleted || isCancelled || isTodo) && !menuOpen) {
			// Non-active cards (todo/completed/cancelled) have no terminal to open,
			// so a body click surfaces the task's detail. Todo previously only did
			// this from the title; matching it here keeps clicks consistent and lets
			// the keyboard hint ("jump to task") land somewhere for todo cards too.
			setDetailOpen(true);
		}
	}

	function openTaskFromDialog() {
		setDetailOpen(false);
		const openMode = getTaskOpenMode();
		if (openMode === "fullscreen") {
			navigate({ screen: "task", projectId: project.id, taskId: task.id });
		} else {
			navigate({ screen: "project", projectId: project.id, activeTaskId: task.id });
		}
	}

	function handleContextMenu(e: React.MouseEvent) {
		if (isShuttingDown) return;
		preview.close();
		contextMenu.handlers.onContextMenu(e);
	}

	function handleDragStart(e: React.DragEvent) {
		preview.close();
		e.dataTransfer.setData("text/plain", task.id);
		e.dataTransfer.effectAllowed = "move";
		onDragStartProp(task.id);
	}

	function handleTitleClick(e: React.MouseEvent) {
		if (isDraft && onEditDraft) {
			e.stopPropagation();
			onEditDraft(task);
			return;
		}
		if (isTodo) {
			e.stopPropagation();
			setDetailOpen(true);
		}
	}

	const displayTitle = getTaskTitle(task);
	const usageLimit = taskUsageLimit(task);
	const stoppedOnFailure = isTaskStoppedOnFailure(task);
	const [resumingStopped, setResumingStopped] = useState(false);

	async function handleResumeStopped(e: React.MouseEvent) {
		e.stopPropagation();
		if (resumingStopped) return;
		setResumingStopped(true);
		try {
			const res = await api.request.resumeStoppedTask({ projectId: project.id, taskId: task.id });
			if (res.task) dispatch({ type: "updateTask", task: res.task });
			if (!res.resumed) {
				toast.error(t("task.resumeStoppedFailed", { error: res.reason ?? "" }), { taskId: task.id });
			}
		} catch (err) {
			toast.error(t("task.resumeStoppedFailed", { error: String(err) }), { taskId: task.id });
		} finally {
			setResumingStopped(false);
		}
	}
	const hasLongDescription = task.description !== displayTitle;
	const launchFailedText = isTodo && task.preparationError
		? preparationBannerText(task.preparationError, t)
		: null;
	const openUnresolvedInDiff = onOpenUnresolvedComments
		? () => onOpenUnresolvedComments(task)
		: undefined;
	// PR signals — the same cluster the Active Tasks sidebar renders, extracted so
	// the two surfaces cannot drift.
	const prBadges = prInfo ? (
		<TaskPrBadges prInfo={prInfo} projectId={project.id} taskId={task.id} onShowUnresolved={openUnresolvedInDiff} earlierPullRequests={earlierPullRequests(task)} />
	) : null;

	function handleShowDescription(e: React.MouseEvent) {
		e.stopPropagation();
		setDetailOpen(true);
	}

	function handleCardMouseEnter(e: React.MouseEvent) {
		if (!cardRef.current) return;
		preview.handlers.onMouseEnter(task.id, cardRef.current, e.target);
	}

	function handleCardMouseLeave() {
		preview.handlers.onMouseLeave();
	}

	const showDismissButton = isTodo || isCancelled;

	// ---- LIFECYCLE zone inputs ----------------------------------------------
	const activeCol = task.customColumnId
		? (project.customColumns ?? []).find((c) => c.id === task.customColumnId)
		: null;
	// A parked task is one the user walked away from, so its rail offers ✕ in the
	// ✓'s place. Completing it is still one right-click away (Move to).
	const canQuickComplete = !isDisabled && !isHibernated && getAllowedTransitions(task.status).includes("completed");
	const canQuickCancel = !isDisabled && isHibernated && getAllowedTransitions(task.status).includes("cancelled");
	const railColor = isCompleting || isShuttingDown ? "#888" : activeCol ? activeCol.color : color;

	// ---- IDENTITY zone inputs -----------------------------------------------
	const { agent, agentConfig, configLabel, hasLauncherIcon } = taskCardAgent(task, agents);
	// The preset is only what the agent was launched with; `/effort` and `/model`
	// move a live Claude session off it, and the statusLine dump is where that shows.
	const liveSession = useLiveSessionStats(task.id);
	const isClaudeAgent = agent ? agentKey(agent.baseCommand, agent.agentFamily) === "claude" : false;
	// A sleeping task runs nothing, and its resume relaunches with the preset again.
	const hasLiveSession = isActive && !isHibernated && !isAgentless;
	const drift = hasLiveSession && isClaudeAgent && agentConfig ? launchConfigDrift(agentConfig, liveSession) : null;
	const driftLabel = drift ? [drift.model, drift.effort].filter(Boolean).join(", ") : "";
	// A lone variant is not a variant — `1/1` says nothing, and the spelled-out
	// "Variant 1" ate the header room the config string exists for.
	const variantFraction = task.variantIndex !== null && groupMembers.length > 1
		? `${task.variantIndex}/${groupMembers.length}`
		: null;
	const [configRef, configTruncated] = useIsTruncated<HTMLSpanElement>(configLabel);
	// The header never wraps: on a crowded one the age stamps step aside, the
	// creation date first, before anything that names the task or its agent.
	const [locale] = useLocale();
	const identityRef = useRef<HTMLDivElement>(null);
	const identityKey = [configLabel, driftLabel, locale, isCoordinator, isDraft, isHibernated, isDisconnected, isAgentless, task.taskType, task.scratch, task.automationId, task.keepAlive?.enabled].join("|");
	const ageLevel = useShedOnOverflow(identityRef, 2, identityKey);
	const ageFit: AgeStampsFit = ageLevel === 2 ? "both" : ageLevel === 1 ? "activity" : "none";

	// ---- SIGNALS zone: read-only facts, grouped git / run / time -------------
	// Keyed here rather than on each badge: they are built as standalone nodes above
	// and only become a list at this point.
	const gitSignals = prBadges ? [<Fragment key="pr">{prBadges}</Fragment>] : [];
	const reviewedPr = reviewedPrLink(task, prInfo);
	if (reviewedPr) gitSignals.push(<ReviewedPrLink key="reviewed-pr" pr={reviewedPr} testId={`task-card-reviewed-pr-${task.id}`} />);
	const runSignals: React.ReactNode[] = [];
	if (isActive && ports && ports.length > 0) {
		runSignals.push(
			<Tooltip key="ports" content={t.plural("ports.count", ports.length)} detail={t("ttip.task.ports")}>
				<button
					ref={portsAnchorRef}
					onClick={(e) => {
						e.stopPropagation();
						if (!portsPopoverOpen && portsAnchorRef.current) {
							const rect = portsAnchorRef.current.getBoundingClientRect();
							setPortsPopoverPos({ top: rect.bottom + 6, left: rect.left });
							setPortsPopoverVisible(false);
						}
						setPortsPopoverOpen(!portsPopoverOpen);
					}}
					className="inline-flex h-5 flex-shrink-0 items-center gap-1 rounded bg-accent/10 px-1.5 font-mono text-dense text-accent transition-colors hover:bg-accent/20"
					aria-label={t.plural("ports.count", ports.length)}
				>
					<span className="text-micro leading-none" style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}>{""}</span>
					{ports.length}
				</button>
			</Tooltip>,
		);
	}
	if (isActive && resourceUsage) {
		runSignals.push(
			<span
				key="res"
				className={`inline-flex h-5 flex-shrink-0 items-center gap-1 rounded px-1.5 font-mono text-dense ${
					resourceUsage.rss > 4 * 1024 * 1024 * 1024
						? "text-red-400 bg-red-500/10"
						: resourceUsage.rss > 2 * 1024 * 1024 * 1024
							? "text-yellow-400 bg-yellow-500/10"
							: "text-fg-3 bg-fg/5"
				}`}
				title={t("resources.details", { cpu: cores(resourceUsage.cpu), memory: formatBytes(resourceUsage.rss) })}
			>
				<span className="text-micro leading-none" style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}>
					{"\u{F035B}"}
				</span>
				{formatBytes(resourceUsage.rss)}
				{resourceUsage.cpu >= 5 && (
					<>
						<span className="text-fg-muted">·</span>
						{cores(resourceUsage.cpu)}
					</>
				)}
			</span>,
		);
	}
	const timeSignals: React.ReactNode[] = [];
	if (sched) {
		timeSignals.push(
			<div key="sched" className="relative flex-shrink-0">
				<Tooltip content={t("task.scheduledTooltip")}>
					<button
						data-testid="task-card-scheduled-badge"
						onClick={(e) => { e.stopPropagation(); setSchedPopoverOpen(!schedPopoverOpen); }}
						className="flex h-5 items-center gap-1 rounded px-1.5 text-micro text-accent transition-colors hover:bg-fg/5"
					>
						<ClockIcon className="w-3 h-3" />
						{formatCountdown(new Date(sched.at).getTime() - Date.now())}
					</button>
				</Tooltip>
				{schedPopoverOpen && (
					<div
						className="absolute bottom-full left-0 mb-1 z-30 min-w-[10rem] rounded-lg border border-edge glass-float shadow-lg py-1"
						onClick={(e) => e.stopPropagation()}
					>
						<button
							onClick={handleStartScheduledNow}
							className="w-full text-left px-3 py-1.5 text-xs text-fg hover:bg-fg/5 transition-colors"
						>
							{t("task.startNow")}
						</button>
						<button
							onClick={handleCancelSchedule}
							className="w-full text-left px-3 py-1.5 text-xs text-danger hover:bg-fg/5 transition-colors"
						>
							{t("task.cancelSchedule")}
						</button>
					</div>
				)}
			</div>,
		);
	}
	if (launchAfter) {
		const merged = launchAfter.until === "merged";
		const AfterIcon = merged ? StartAfterMergedIcon : StartAfterCompletedIcon;
		timeSignals.push(
			<div key="after" className="relative flex-shrink-0">
				<Tooltip
					content={t(merged ? "task.startsAfterMergedTooltip" : "task.startsAfterCompletedTooltip", { seq: String(launchAfter.seq) })}
					detail={launchAfter.armedBy
						? t(launchAfter.preApproved ? "task.startsAfterWithoutAsking" : "task.startsAfterAsksFirst", { armedSeq: String(launchAfter.armedBy.seq) })
						: undefined}
				>
					<button
						type="button"
						data-testid="task-card-starts-after-chip"
						data-until={launchAfter.until}
						aria-haspopup="menu"
						aria-expanded={afterPopoverOpen}
						ref={afterChipRef}
						onClick={(e) => {
							e.stopPropagation();
							const rect = e.currentTarget.getBoundingClientRect();
							setAfterMenuPos({ left: rect.left, bottom: window.innerHeight - rect.top + 4 });
							setAfterPopoverOpen(!afterPopoverOpen);
						}}
						className="flex h-5 items-center gap-1 rounded px-1.5 text-micro text-accent transition-colors hover:bg-fg/5"
					>
						<AfterIcon className="w-3 h-3" />
						{t(merged ? "task.startsAfterMerge" : "task.startsAfter", { seq: String(launchAfter.seq) })}
					</button>
				</Tooltip>
				{afterPopoverOpen && createPortal(
					<div
						ref={afterMenuRef}
						role="menu"
						className="fixed z-50 flex min-w-[10rem] flex-col whitespace-nowrap rounded-lg border border-edge glass-float shadow-lg py-1"
						style={afterMenuPos ? { left: afterMenuPos.left, bottom: afterMenuPos.bottom } : undefined}
						onClick={(e) => e.stopPropagation()}
						onMouseDown={(e) => e.stopPropagation()}
						onPointerDown={(e) => e.stopPropagation()}
					>
						<button
							role="menuitem"
							data-testid="task-card-open-start-after-task"
							onClick={(e) => {
								e.stopPropagation();
								setAfterPopoverOpen(false);
								void openTaskBySeq({ seq: launchAfter.seq, projectId: task.projectId, taskId: launchAfter.taskId }, { t, taskId: task.id });
							}}
							className="w-full text-left px-3 py-1.5 text-xs text-fg hover:bg-fg/5 transition-colors"
						>
							{t("taskRef.openTask", { ref: `#${launchAfter.seq}` })}
						</button>
						<button
							role="menuitem"
							onClick={handleStartAfterNow}
							className="w-full text-left px-3 py-1.5 text-xs text-fg hover:bg-fg/5 transition-colors"
						>
							{t("task.startNow")}
						</button>
						{launchAfter.armedBy && (
							<button
								role="menuitemcheckbox"
								aria-checked={launchAfter.preApproved === true}
								data-testid="task-card-start-without-asking"
								onClick={handleToggleStartWithoutAsking}
								className="flex w-full items-center justify-between gap-3 text-left px-3 py-1.5 text-xs text-fg hover:bg-fg/5 transition-colors"
							>
								{t("task.startWithoutAsking")}
								<span aria-hidden="true" className={`flex h-3 w-3 flex-shrink-0 items-center justify-center rounded-sm border ${launchAfter.preApproved ? "border-accent bg-accent-fill text-white" : "border-edge-active"}`}>
									{launchAfter.preApproved && (
										<svg viewBox="0 0 12 12" className="h-2.5 w-2.5" fill="none" stroke="currentColor" strokeWidth="2"><path d="M2.5 6.5l2.5 2.5 4.5-5" /></svg>
									)}
								</span>
							</button>
						)}
						<button
							role="menuitem"
							onClick={handleRemoveStartAfter}
							className="w-full text-left px-3 py-1.5 text-xs text-danger hover:bg-fg/5 transition-colors"
						>
							{t("task.removeStartAfter")}
						</button>
					</div>,
					document.body,
				)}
			</div>,
		);
	}
	// Read-only: only open dependencies show. A card with none, or with all done, shows nothing.
	// The start-after prerequisite already has its own chip above.
	const openDeps = task.status === "completed" || task.status === "cancelled" ? [] : (dependency?.open ?? []).filter((d) => d.taskId !== launchAfter?.taskId);
	if (openDeps.length > 0) {
		// Each shown seq opens its task; the tooltip keeps the full plain list.
		const shown = openDeps.slice(0, 3).map((d, i) => `#${taskLinkSlot(`d${i}`, String(d.seq))}`).join(", ") + (openDeps.length > 3 ? ", …" : "");
		const depLinks = Object.fromEntries(openDeps.slice(0, 3).map((d, i) => [`d${i}`, { seq: d.seq, projectId: task.projectId, taskId: d.taskId }]));
		timeSignals.push(
			<Tooltip key="blocked" content={t(isTodo ? "task.blockedByTooltip" : "task.blockedByTooltipStarted", { refs: formatDependencyRefs(openDeps) })}>
				<span data-testid="task-card-blocked-chip" className="flex h-5 flex-shrink-0 items-center gap-1 rounded px-1.5 text-micro text-fg-3">
					<DependencyBlockedIcon className="w-3 h-3" />
					<span>{renderTaskLinks(t("task.blockedBy", { refs: shown }), depLinks)}</span>
				</span>
			</Tooltip>,
		);
	}
	if (!isTodo) {
		timeSignals.push(
			<ScheduledMessagesChip key="msgs" task={task} project={project} dispatch={dispatch} placement="up" onOpen={preview.close} />,
			<HeldMessagesChip key="held" taskId={task.id} placement="up" />,
		);
	}
	const variantDots = (
		<VariantDots
			groupMembers={groupMembers}
			currentTaskId={task.id}
			statusColors={statusColors}
			agents={agents}
			navigate={navigate}
			projectId={project.id}
			onOpen={preview.close}
			testId={`variant-indicator-${task.id}`}
		/>
	);

	// A group separator, so compartments read apart without extra colour.
	const groupDivider = <span aria-hidden="true" className="h-4 w-px flex-shrink-0 bg-edge" />;
	const signalGroups: React.ReactNode[] = [];
	if (gitSignals.length) {
		signalGroups.push(
			<div key="git" data-testid="task-card-status-badges" className="flex min-w-0 flex-wrap items-center gap-1">
				{gitSignals}
			</div>,
		);
	}
	if (runSignals.length) {
		signalGroups.push(
			<div key="run" data-testid="task-card-run-signals" className="flex min-w-0 flex-wrap items-center gap-1">
				{runSignals}
			</div>,
		);
	}
	if (timeSignals.length) {
		signalGroups.push(
			<div key="time" data-testid="task-card-time-signals" className="flex min-w-0 flex-wrap items-center gap-1">
				{timeSignals}
			</div>,
		);
	}

	// ---- The dev-server split control ---------------------------------------
	// Left half opens the lowest port, right half stops. A stopped server has
	// nothing to open and nothing to stop, so the control disappears instead of
	// sitting there inert and pulling the eye across the whole board.
	// Which port the pill opens: the default server's, else the first running
	// one's. A task can run several servers, and the card stays one control.
	const devServers = devServer?.servers ?? [];
	const devPrimary = devServers.find((entry) => entry.isDefault && entry.running)
		?? devServers.find((entry) => entry.running);
	const devPort = devPrimary?.ports[0] ?? devServer?.ports[0] ?? null;
	const devDeclared = devServer?.declaredCount ?? 0;
	const devRunningCount = devServer?.runningCount ?? 0;
	const devConflict = (devServer?.conflictPorts.length ?? 0) > 0;
	// Running with nothing listening yet is a server still booting — the only
	// honest reading, and it needs no extra state from the backend.
	const devStarting = devServer?.running === true && devPort === null;
	const devTone = devServer?.running
		? devStarting
			? "border-warning/40 bg-warning/10 text-warning"
			: "border-success/30 bg-success/10 text-success"
		: "border-danger/40 bg-danger/10 text-danger";
	const devLabel = devServer?.running
		? devStarting ? t("task.devStarting") : `:${devPort}`
		: t("task.devPortBusy");
	const devDetail = devServer?.running
		? devStarting
			? t("ttip.task.devStarting")
			: t("ttip.task.devOpen", { ports: devServer.ports.map((p) => `:${p}`).join(" ") })
		: t("ttip.task.devConflict", { ports: devServer?.conflictPorts.map((p) => `:${p}`).join(" ") ?? "" });

	const devServerControl = isActive && devServer && (devServer.running || devConflict) ? (
		<span
			data-testid="task-card-dev-control"
			data-dev-state={devServer.running ? (devStarting ? "starting" : "running") : "conflict"}
			className={`flex h-6 flex-shrink-0 items-center overflow-hidden rounded-lg border ${devTone}`}
		>
			<Tooltip content={devLabel} detail={devDetail}>
				<button
					onClick={(e) => {
						e.stopPropagation();
						if (devPort !== null) window.open(`http://localhost:${devPort}`, "_blank");
					}}
					className="flex h-full items-center gap-1 px-1 font-mono text-dense transition-colors hover:bg-fg/5 disabled:cursor-default"
					aria-label={devPort !== null ? t("task.devOpenAria", { port: String(devPort) }) : devLabel}
					disabled={devPort === null}
				>
					{devStarting
						? <span className="h-1.5 w-1.5 flex-shrink-0 animate-spin rounded-[1px] border border-current border-t-transparent" />
						: <span className={`h-1.5 w-1.5 flex-shrink-0 rounded-full bg-current ${devServer.running ? "motion-safe:animate-pulse" : ""}`} />}
					{devLabel}
					{/* Several declared servers: how many of them are up, so the board
					    stays scannable without a control per server. */}
					{devDeclared > 1 && (
						<span className="text-dense opacity-70" data-testid="task-card-dev-count">
							{devRunningCount}/{devDeclared}
						</span>
					)}
				</button>
			</Tooltip>
			{/* Danger INK on a hover tint, never a fill: stopping a dev server loses
			    nothing, so it must not read as an error from across the room. */}
			<Tooltip content={devDeclared > 1 ? t("task.devStopAll") : t("task.devStop")} detail={t("ttip.task.devStop")}>
				<button
					onClick={async (e) => {
						e.stopPropagation();
						try {
							// A card-level action is coarse on purpose: it stops every
							// server of the task, never one of several.
							await api.request.stopDevServer({ taskId: task.id, projectId: project.id, all: true });
						} catch (err) {
							toast.error(t("task.devStopFailed", { error: String(err) }));
						}
					}}
					className="flex h-full items-center border-l border-danger/20 px-1 text-danger transition-colors hover:bg-danger/15 disabled:opacity-40"
					aria-label={devDeclared > 1 ? t("task.devStopAll") : t("task.devStop")}
					disabled={isDisabled || !devServer.running}
				>
					<span className="h-1.5 w-1.5 bg-current" />
				</button>
			</Tooltip>
		</span>
	) : null;

	const watchButton = (
		<Tooltip content={task.watched ? t("task.unwatchTooltip") : t("task.watchTooltip")} detail={t("ttip.task.watch")}>
			<button
				onClick={async (e) => {
					e.stopPropagation();
					try {
						const updated = await api.request.toggleTaskWatch({
							taskId: task.id,
							projectId: project.id,
							watched: !task.watched,
						});
						dispatch({ type: "updateTask", task: updated });
					} catch {
						// Toggle failed silently — secondary action
					}
				}}
				className={`task-anim flex flex-shrink-0 items-center gap-1 rounded-lg px-1.5 py-1 text-xs transition-[opacity,color,background-color,transform] duration-150 ease-out motion-safe:active:scale-[0.96] hover:bg-fg/5 ${
					task.watched ? "text-accent font-medium" : "text-fg-3 hover:text-fg"
				}`}
				aria-label={task.watched ? t("task.unwatchTooltip") : t("task.watchTooltip")}
				disabled={isDisabled}
			>
				{task.watched ? <WatchingIcon className="h-3.5 w-3.5 flex-shrink-0" /> : <WatchIcon className="h-3.5 w-3.5 flex-shrink-0" />}
				{!devServerControl && <span className="text-micro">{task.watched ? t("task.watching") : t("task.watch")}</span>}
			</button>
		</Tooltip>
	);

	return (
		<div
			ref={cardRef}
			data-task-id={task.id}
			data-hint-id={task.id}
			data-help-id="board.task-card"
			// The guided tour's handover onto the task screen: launching from the board
			// does not navigate, so a launched card is what it points at. ACTIVE_STATUSES,
			// not "in-progress" — verified in a browser, where the very first sandbox task
			// asked a question within a second and landed in Has Questions instead.
			data-tour-anchor={ACTIVE_STATUSES.includes(task.status) ? "board.running-task" : undefined}
			draggable={!isDisabled && !detailOpen && !isHibernated}
			onDragStart={handleDragStart}
			onContextMenu={handleContextMenu}
			onMouseEnter={handleCardMouseEnter}
			onMouseLeave={handleCardMouseLeave}
			className={`group relative flex flex-col overflow-hidden glass-card rounded-xl transition-[transform,box-shadow,background-color,border-color,opacity,filter] duration-150 ease-out border ${isDraft ? "border-dashed border-edge-active" : isActiveInSplit ? "border-accent ring-2 ring-accent/70 shadow-lg shadow-accent/20" : "border-transparent"} ${
				isActive || isCompleted || isCancelled ? "cursor-pointer" : "cursor-grab active:cursor-grabbing"
			} hover:-translate-y-0.5 ${isCoordinator && !isActiveInSplit ? COORDINATOR_CARD_HALO : "hover:shadow-card-hover"} ${isCompleting || isShuttingDown ? "grayscale opacity-40 pointer-events-none" : isPreparing ? "opacity-60" : isDisabled ? "opacity-50 pointer-events-none" : isHibernated || isAgentless ? "grayscale opacity-60" : ""}`}
			onClick={handleClick}
		>
			{/* Moving spinner overlay */}
			{isMovingProp && (
				<div className="absolute inset-0 z-10 flex items-center justify-center rounded-xl bg-base/40">
					<div className="w-4 h-4 border-2 border-fg-muted/30 border-t-accent rounded-full animate-spin" />
				</div>
			)}

			{/* Preparing overlay — show compact stage progress while setup work runs */}
			{isPreparing && (
				<div className="absolute inset-0 z-10 flex items-center justify-center rounded-xl bg-base/45 px-3 backdrop-blur-[2px]">
					<div className="w-full max-w-[15.5rem] rounded-xl border border-edge bg-overlay/95 px-3 py-2.5 shadow-xl shadow-black/30">
						<div className="flex items-center gap-2">
							<div className="w-3.5 h-3.5 border-2 border-fg-muted/30 border-t-accent rounded-full animate-spin" />
							<span className="text-micro font-semibold uppercase tracking-[0.08em] text-fg-3">
								{preparingTitle}
							</span>
						</div>
						<div className="mt-1.5 flex items-baseline justify-between gap-2 text-sm font-medium text-fg">
							<span className="min-w-0 truncate">{preparingStageLabel}</span>
							{task.preparingStartedAt && <PreparingStepTime since={task.preparingStartedAt} />}
						</div>
						<div
							className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-fg/10"
							role="progressbar"
							aria-label={preparingTitle}
							aria-valuemin={0}
							aria-valuemax={100}
							aria-valuenow={preparingProgress}
							aria-valuetext={preparingStageLabel}
						>
							<div
								className="h-full rounded-full bg-accent transition-[width] duration-300 ease-out"
								style={{ width: `${preparingProgress}%` }}
							/>
						</div>
						<div className="mt-2 flex items-center justify-end gap-2">
							{hasLongDescription && (
								<Tooltip content={t("task.showDescription")} detail={t("ttip.task.showDescription")}>
									<button
										onClick={handleShowDescription}
										className="rounded-lg border border-edge bg-elevated/90 px-2.5 py-1 text-micro text-fg-2 transition-colors hover:border-edge-active hover:text-fg"
									>
										{t("task.showDescription")}
									</button>
								</Tooltip>
							)}
							<Tooltip content={t("task.cancel")} detail={t("ttip.task.cancel")}>
								<button
									onClick={handleCancelPreparation}
									disabled={cancellingPreparation}
									className="rounded-lg border border-danger/50 bg-danger/10 px-2.5 py-1 text-micro text-danger transition-colors hover:border-danger hover:bg-danger/15 disabled:cursor-not-allowed disabled:opacity-60"
								>
									{t("task.cancel")}
								</button>
							</Tooltip>
						</div>
					</div>
				</div>
			)}

			{/* Shared teardown feedback used by the active-task surfaces too. */}
			{isShuttingDown && <TaskShutdownOverlay />}

			{/* LIFECYCLE — a 3px status strip on the top edge. The rail below no longer
			    reaches the top corner, and without this the card's column stops being
			    readable while scanning a column from the top. */}
			<div
				data-testid="task-card-status-strip"
				aria-hidden="true"
				className="h-[3px] w-full flex-shrink-0"
				style={{ background: railColor }}
			/>

			{/* ROLE — an opaque band names a coordinator / board-cleanup task by silhouette. */}
			{role && (
				<TaskRoleBand role={role} childCount={lineage?.childCount} onFilterByChildren={lineage?.onFilterByChildren ?? undefined} />
			)}

			{/* IDENTITY — one line, full card width: which task is this and who runs it.
			    Full width is the point: the rail starts a row lower so the agent and
			    config string get the whole card instead of 182px next to a rail. */}
			<div
				ref={identityRef}
				data-testid="task-card-identity"
				className="flex min-w-0 items-center gap-1.5 border-b border-edge py-1.5 pl-1.5 pr-2.5"
			>
				<PriorityBadge priority={task.priority} onChange={handleSetPriority} />
				<span className="flex-shrink-0 font-mono text-micro font-semibold text-accent">
					#{task.seq}
					{variantFraction && (
						<Tooltip content={t("task.attempt", { n: String(task.variantIndex) })} detail={t("ttip.task.siblings")}>
							<span className="ml-0.5 font-normal text-accent/60">{variantFraction}</span>
						</Tooltip>
					)}
				</span>
				{usageLimit && <UsageLimitMark limit={usageLimit} />}
				{agent && hasLauncherIcon && <AgentLauncherBadge agent={agent} />}
				{/* No launcher icon means the agent is unidentifiable from the glyph
				    alone, so its name has to be spelled out. */}
				{agent && !hasLauncherIcon && (
					<span className="flex-shrink-0 font-mono text-dense font-medium text-accent/80">{agent.name}</span>
				)}
				{configLabel && (
					// The config string is the one header item allowed to clip, so it is
					// also the one that needs the full value back on hover — but only
					// when it is actually clipped.
					<Tooltip content={configLabel} disabled={!configTruncated}>
						<span
							ref={configRef}
							data-testid="task-card-config"
							className="min-w-[3rem] flex-1 truncate font-mono text-dense font-medium text-accent/80"
						>
							{configLabel}
						</span>
					</Tooltip>
				)}
				{drift && (
					<Tooltip
						content={t("task.liveConfig", { live: driftLabel })}
						detail={t("task.liveConfigDetail", { launched: configLabel })}
					>
						<span
							data-testid="task-card-live-config"
							className="max-w-[50%] flex-shrink-0 truncate font-mono text-dense font-medium text-fg-2"
						>
							<span aria-hidden="true">{"→ "}</span>{driftLabel}
						</span>
					</Tooltip>
				)}
				{variantDots}
				{/* Only when there is no config to absorb the slack — otherwise a spacer
				    would starve the string this full-width header exists for. */}
				{!configLabel && <div className="flex-1" />}
				{task.scratch && (
					<Tooltip content={t("task.scratchSession")}>
						<span className="flex-shrink-0 text-fg-3" style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}>
							{"\u{F018D}"}
						</span>
					</Tooltip>
				)}
				{task.automationId && (
					<Tooltip content={t("task.automationRun")}>
						<span className="flex-shrink-0 text-fg-3" style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}>
							{"\u{F0150}"}
						</span>
					</Tooltip>
				)}
				{task.keepAlive?.enabled && (
					<Tooltip
						content={
							task.keepAlive.status === "gave-up"
								? (task.keepAlive.gaveUpReason
									? `${t("task.keepAliveGaveUp")} — ${task.keepAlive.gaveUpReason}`
									: t("task.keepAliveGaveUp"))
								: task.keepAlive.status === "reviving"
									? t("task.keepAliveReviving")
									: t("task.keepAliveWatching")
						}
					>
						<span
							aria-hidden
							data-testid="task-card-keep-alive"
							className={`flex-shrink-0 ${task.keepAlive.status === "gave-up" ? "text-danger" : "text-accent"}${task.keepAlive.status === "reviving" ? " motion-safe:animate-pulse" : ""}`}
							style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
						>
							{"\u{F0450}"}
						</span>
					</Tooltip>
				)}
				<TaskMarkers task={task} surface="card" />
				<CompletionOfferMark task={task} testId="task-card-completion-offer" />
				{/* A PR review is an ordinary task with a job, so it is named and not
				    boxed — no band, nothing that competes with a role. */}
				{task.taskType === "pr-review" && (
					<Tooltip content={t("task.prReviewBadge")} detail={t("task.prReviewHint")}>
						<span
							data-testid="task-card-pr-review-badge"
							className="flex-shrink-0 text-dense font-semibold uppercase tracking-[0.06em] text-fg-3"
						>
							{t("task.prReviewBadge")}
						</span>
					</Tooltip>
				)}
				{isDraft && (
					<Tooltip content={t("task.draftBadge")} detail={t("task.draftHint")}>
						<span
							data-testid="task-card-draft-badge"
							className="flex-shrink-0 rounded border border-dashed border-edge-active px-1.5 py-0.5 text-dense font-semibold uppercase tracking-[0.06em] text-fg-3"
						>
							{t("task.draftBadge")}
						</span>
					</Tooltip>
				)}
				{isHibernated && (
					<Tooltip content={t("task.hibernatedBadge")} detail={t("task.hibernatedHint")}>
						<span
							data-testid="task-card-hibernated-badge"
							className="flex-shrink-0 rounded border border-dashed border-edge-active px-1.5 py-0.5 text-dense font-semibold uppercase tracking-[0.06em] text-fg-muted"
						>
							{t("task.hibernatedBadge")}
						</span>
					</Tooltip>
				)}
				{isAgentless && (
					<Tooltip content={t("task.noAgentBadge")} detail={isDisconnected ? t("task.disconnectedHint") : t("task.agentExitedHint")}>
						<span
							data-testid="task-card-no-agent-badge"
							className="flex-shrink-0 rounded border border-dashed border-edge-active px-1.5 py-0.5 text-dense font-semibold uppercase tracking-[0.06em] text-fg-muted"
						>
							{t("task.noAgentBadge")}
						</span>
					</Tooltip>
				)}
				{showDismissButton && (
					<Tooltip content={isCancelled ? t("task.delete") : t("task.cancel")} detail={isCancelled ? t("ttip.task.delete") : t("ttip.task.cancel")}>
						<button
							onClick={handleDismiss}
							className="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-md bg-fg/5 text-fg-3 opacity-0 transition-[opacity,color,background-color,transform] duration-150 ease-out group-hover:opacity-100 hover:bg-danger/15 hover:text-danger motion-safe:active:scale-[0.96]"
							aria-label={isCancelled ? t("task.delete") : t("task.cancel")}
							disabled={isDisabled}
						>
							<svg className="w-3 h-3" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
								<path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
							</svg>
						</button>
					</Tooltip>
				)}
				<LiveTaskAgeStamps task={task} fit={ageFit} testId={`task-card-age-${task.id}`} />
			</div>

			{/* Rail + body */}
			<div className="flex min-w-0 items-stretch">
				<TaskCardRail
					status={task.status}
					project={project}
					customColumn={activeCol ? { name: activeCol.name, color: activeCol.color } : null}
					color={railColor}
					bellCount={bellCount}
					disabled={isDisabled || isHibernated}
					canComplete={canQuickComplete}
					completing={quickCompleting}
					onOpenMenu={statusMenu.toggle}
					onComplete={handleQuickComplete}
					canCancel={canQuickCancel}
					cancelling={quickCancelling}
					onCancel={handleQuickCancel}
					menuTriggerRef={statusMenu.triggerRef}
					touch={narrow}
					parked={isHibernated || isAgentless}
				/>

				<div className="flex min-w-0 flex-1 flex-col px-3 pt-2.5">
					{/* CONTENT */}
					<div>
						{/* On a space board the card has to say which project it belongs to.
						    It sits above the title, not in the identity row: that row is the
						    most crowded on the card, and an eyebrow is read before the title,
						    so a column groups itself by project while scanning. */}
						{showProjectMark && (
							<div
								data-testid="task-card-project-mark"
								className="truncate text-dense font-semibold uppercase tracking-[0.07em] text-fg-3"
								title={projectDisplayName(project, t("ops.boardName"))}
							>
								{projectDisplayName(project, t("ops.boardName"))}
							</div>
						)}
						{epic && (
							<div className="mb-1 flex min-w-0">
								<EpicChip
									epic={epic}
									testId="task-card-epic"
									onClick={onFilterByEpic ? (e) => { e.stopPropagation(); onFilterByEpic(epic); } : undefined}
								/>
							</div>
						)}
						<div
							className={`break-words text-sm font-medium leading-relaxed text-fg line-clamp-3 ${isTodo ? "cursor-pointer hover:text-fg-2" : ""}`}
							onClick={handleTitleClick}
							title={isTodo && hasLongDescription ? task.description : undefined}
						>
							{displayTitle}
						</div>
						{/* A coordinator's created count lives in its role band, so it is stated once. */}
						{lineage && <LineageCluster lineage={isCoordinator ? { ...lineage, childCount: 0 } : lineage} />}
						{launchFailedText && (
							<div
								role="alert"
								className="mt-2 flex items-start gap-1.5 rounded-lg border border-danger/30 bg-danger/10 px-2 py-1.5 text-xs text-danger"
							>
								<span
									className="mt-0.5 flex-shrink-0 leading-none"
									style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
								>
									{""}
								</span>
								<div className="flex min-w-0 flex-1 flex-col items-start">
									{/* A recognized failure is short and ends in the advice to act on, so it is
									    never clamped; a raw error can be pages of git output. */}
									<span
										className={`max-w-full break-words ${isKnownPreparationFailure(task.preparationError) ? "whitespace-pre-line" : "line-clamp-2"}`}
										title={launchFailedText}
									>
										{launchFailedText}
									</span>
									{startBranchMissing && isReviewTask && (
										<span className="mt-1 max-w-full break-words">{t("task.startBranchMissingReviewHint")}</span>
									)}
									{startBranchMissing && !isReviewTask && (
										<button
											type="button"
											onClick={handleStartFromBase}
											disabled={isDisabled || resettingStartBranch}
											title={startFromBaseText}
											className="mt-1.5 inline-flex max-w-full items-center rounded-md border border-danger/40 px-2 py-0.5 text-xs font-medium text-danger transition-[background-color,transform] duration-150 ease-out hover:bg-danger/15 motion-safe:active:scale-[0.96] disabled:opacity-50"
										>
											<span className="truncate">{startFromBaseText}</span>
										</button>
									)}
								</div>
							</div>
						)}

						{/* Label chips — on desktop the row is always rendered so the hover-only
						    "+" stays discoverable; on mobile there is no hover, so the invisible
						    button is dropped and an empty row claims no height. */}
						{(() => {
							const projectLabels = project.labels ?? [];
							const taskLabelIds = task.labelIds ?? [];
							const assignedLabels = taskLabelIds
								.map((id) => projectLabels.find((l) => l.id === id))
								.filter(Boolean) as typeof projectLabels;
							const showDescriptionAffordance = hasLongDescription && !isTodo;

							if (isMobile && assignedLabels.length === 0 && !showDescriptionAffordance) return null;

							async function removeLabel(labelId: string) {
								try {
									const updated = await api.request.setTaskLabels({
										taskId: task.id,
										projectId: project.id,
										labelIds: taskLabelIds.filter((id) => id !== labelId),
									});
									dispatch({ type: "updateTask", task: updated });
								} catch {
									// ignore
								}
							}

							async function toggleLabel(labelId: string) {
								const newIds = taskLabelIds.includes(labelId)
									? taskLabelIds.filter((id) => id !== labelId)
									: [...taskLabelIds, labelId];
								try {
									const updated = await api.request.setTaskLabels({
										taskId: task.id,
										projectId: project.id,
										labelIds: newIds,
									});
									dispatch({ type: "updateTask", task: updated });
								} catch {
									// ignore
								}
							}

							return (
								<div className="mt-2 flex min-h-[1.125rem] items-start gap-2">
								<div ref={labelRowRef} className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
									{assignedLabels.map((label) => (
										<LabelChip
											key={label.id}
											label={label}
											size="xs"
											onClick={(e) => {
												e.stopPropagation();
												setPickerOpen(true);
											}}
											onRemove={(e) => {
												e.stopPropagation();
												removeLabel(label.id);
											}}
										/>
									))}
									{!isMobile && (
										<button
											ref={pickerAnchorRef}
											type="button"
											onClick={(e) => {
												e.stopPropagation();
												setPickerOpen(true);
											}}
											className="flex flex-shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-fg-3 opacity-0 transition-[opacity,color,background-color,transform] duration-150 ease-out group-hover:opacity-70 hover:!opacity-100 hover:bg-fg/8 hover:text-fg motion-safe:active:scale-[0.96]"
										>
											<svg className="w-2.5 h-2.5 flex-shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
												<path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
											</svg>
											<span className="text-dense font-medium leading-none">Add label</span>
										</button>
									)}
									{pickerOpen && (pickerAnchorRef.current ?? labelRowRef.current) && (
										<LabelPicker
											project={project}
											onCreateLabel={(name) => createProjectLabel({ project, name, dispatch, t, taskId: task.id })}
											onClose={() => setPickerOpen(false)}
											anchorEl={(pickerAnchorRef.current ?? labelRowRef.current)!}
											selectedIds={taskLabelIds}
											onToggle={toggleLabel}
										/>
									)}
								</div>
								{/* The description affordance rides the label row instead of
								    claiming a row of its own — it was ~20px on most cards. */}
								{showDescriptionAffordance && (
									<Tooltip content={t("task.showDescription")} detail={t("ttip.task.showDescription")}>
										<button
											onClick={handleShowDescription}
											aria-label={t("task.showDescription")}
											className="flex h-[1.125rem] w-[1.125rem] flex-shrink-0 items-center justify-center rounded text-fg-muted transition-colors hover:bg-fg/8 hover:text-accent"
										>
											<svg className="w-3 h-3" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
												<path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h10" />
											</svg>
										</button>
									</Tooltip>
								)}
								</div>
							);
						})()}
					</div>

					{/* SIGNALS + ACTIONS — one segmented bar welded to the bottom edge.
					    mt-auto is what keeps it there when the rail is the taller column. */}
					<div className="-mx-3 mt-auto border-t border-edge bg-base/50">
						{waitsBeside && (
							<div className={`px-2.5 py-1.5 ${signalGroups.length > 0 ? "border-b border-edge" : ""}`}>
								<BackgroundWorkLine work={waitsBeside} />
							</div>
						)}
						{signalGroups.length > 0 && (
							<div
								data-testid="task-card-signals"
								className="flex min-w-0 flex-wrap items-center gap-1.5 px-2.5 py-1.5"
							>
								{signalGroups.flatMap((group, i) => (i === 0 ? [group] : [<span key={`d${i}`}>{groupDivider}</span>, group]))}
							</div>
						)}
						{/* Actions get a reserved strip, so signals can never squeeze them
						    out. min-h-9 is what the 22px buttons plus their hover fill need. */}
						<div
							data-testid="task-card-action-row"
							className={`flex min-h-9 min-w-0 items-center gap-1 px-2 py-1.5 ${signalGroups.length > 0 || waitsBeside ? "border-t border-edge" : ""}`}
						>
							{isActive && task.worktreePath && (
								<Tooltip content={t("openIn.menuTitle")} detail={t("ttip.openIn.menu")}>
									<button
										onClick={(e) => {
											e.stopPropagation();
											const rect = (e.target as HTMLElement).getBoundingClientRect();
											setCtxMenuPos({ top: rect.bottom + 4, left: rect.left });
											setCtxMenuOpen(true);
										}}
										className="task-anim flex flex-shrink-0 items-center gap-1 rounded-lg px-1.5 py-1 text-accent transition-[color,background-color,transform] duration-150 ease-out motion-safe:active:scale-[0.96] hover:bg-accent/15"
										aria-label={t("openIn.menuTitle")}
									>
										<OpenInIcon className="h-3.5 w-3.5" />
									</button>
								</Tooltip>
							)}
							{devServerControl}
							{watchButton}
							<div className="flex-1" />
							{stoppedOnFailure && (
								<Tooltip
									content={task.turnFailure?.reason ?? t("task.resumeStopped")}
									detail={t("task.resumeStoppedDetail")}
								>
									<button
										type="button"
										data-testid="task-card-resume-stopped"
										onClick={(e) => void handleResumeStopped(e)}
										className="task-anim flex flex-shrink-0 items-center gap-1.5 rounded-lg bg-accent-fill px-2.5 py-1 text-xs font-semibold text-white transition-[background-color,transform] duration-150 ease-out motion-safe:active:scale-[0.96] hover:bg-accent-fill-hover disabled:cursor-wait disabled:opacity-60"
										disabled={isDisabled || resumingStopped}
										aria-busy={resumingStopped}
									>
										<PlayIcon className="h-3 w-3" />
										{resumingStopped ? t("task.resumingStopped") : t("task.resumeStopped")}
									</button>
								</Tooltip>
							)}
							{isActive && !stoppedOnFailure && !spawnVariantHidden && (
								<Tooltip content={t("task.addVariant")} detail={t("ttip.task.addVariant")}>
									<button
										onClick={(e) => {
											e.stopPropagation();
											preview.close();
											onAddAttempts(task);
										}}
										className="flex flex-shrink-0 items-center rounded-lg px-2 py-1 text-xs font-medium text-accent transition-[color,background-color,transform] duration-150 ease-out motion-safe:active:scale-[0.96] hover:bg-accent/15"
										disabled={isDisabled}
									>
										{t("task.addVariant")}
									</button>
								</Tooltip>
							)}
							{/* A draft has nothing to run yet; the lifecycle machine would
							    refuse the launch anyway. */}
							{isTodo && !isDraft && (
								<Tooltip content={t("task.run")} detail={t("ttip.task.run")}>
									<button
										onClick={(e) => {
											e.stopPropagation();
											onLaunchVariants(task, "in-progress");
										}}
										className="task-anim flex flex-shrink-0 items-center gap-1.5 rounded-lg bg-green-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm shadow-green-900/30 transition-[background-color,transform] duration-150 ease-out motion-safe:active:scale-[0.96] hover:bg-green-500"
										disabled={isDisabled}
									>
										<PlayIcon className="h-3 w-3" />
										{t("task.run")}
									</button>
								</Tooltip>
							)}
						</div>
					</div>
				</div>
			</div>

			{/* Task detail modal — portal to body so it's not clipped by the card */}
			{detailOpen && createPortal(
				<TaskDetailModal
					task={task}
					project={project}
					dispatch={dispatch}
					onClose={() => setDetailOpen(false)}
					onOpenTask={openTaskFromDialog}
					onLaunchVariants={onLaunchVariants}
					navigate={navigate}
				/>,
				document.body
			)}


			{/* Status dropdown menu — bottom sheet on narrow (≥44px touch rows),
			    anchored portal + smart viewport clamping on desktop. */}
			<StatusMenuPortal menu={statusMenu} narrow={narrow} title={t("task.moveTo")} sheetTestId="task-status-sheet">
				<PipelineDropdown
					currentStatus={task.status}
					onMove={handleMove}
					onMoveToCustomColumn={handleMoveToCustomColumn}
					onDelete={isCancelled ? handleDelete : undefined}
					customColumns={project.customColumns}
					currentCustomColumnId={task.customColumnId}
					project={project}
					size={narrow ? "touch" : undefined}
					hideHeader={narrow}
				/>
				{hasLiveAgent && (
					<>
						<div className="mx-3 my-1 border-t border-edge-active" />
						<PipelineMenuAction
							size={narrow ? "touch" : undefined}
							icon={<SendLaterIcon className={narrow ? "w-5 h-5" : "w-4 h-4"} />}
							label={t("task.sendMessageLater")}
							onClick={(e) => { e.stopPropagation(); setMenuOpen(false); setScheduleMsgOpen(true); }}
						/>
					</>
				)}
			</StatusMenuPortal>

			{/* Ports popover */}
			{portsPopoverOpen && ports && ports.length > 0 && createPortal(
				<div
					ref={portsPopoverRef}
					className="fixed z-50 glass-float rounded-xl shadow-2xl shadow-black/40 border border-edge-active py-2 min-w-[10rem] max-h-[min(24rem,calc(100vh-2rem))] overflow-y-auto overscroll-contain"
					data-testid="task-card-ports-popover"
					style={{
						top: portsPopoverPos.top,
						left: portsPopoverPos.left,
						visibility: portsPopoverVisible ? "visible" : "hidden",
					}}
					onClick={(e) => e.stopPropagation()}
				>
					<div className="px-3 py-1.5 text-dense text-fg-3 uppercase tracking-wider font-semibold">
						{t("ports.title")}
					</div>
					{ports.map((p) => (
						<button
							key={p.port}
							onClick={() => window.open(`http://localhost:${p.port}`, "_blank")}
							className="w-full text-left px-3 py-1.5 text-sm text-fg-2 hover:bg-overlay-hover hover:text-fg flex items-center gap-2.5 transition-colors"
						>
							<span className="font-mono font-bold text-accent">:{p.port}</span>
							<span className="text-fg-muted text-xs">{p.processName}</span>
						</button>
					))}
				</div>,
				document.body
			)}

			<TaskContextMenu
				task={task}
				project={project}
				dispatch={dispatch}
				pos={contextMenu.pos}
				onClose={contextMenu.close}
				onOpenTask={openTaskFromDialog}
				onOpenDetails={() => setDetailOpen(true)}
				onShowFamily={lineage ? (lineage.onFilterByParent ?? lineage.onFilterByChildren ?? undefined) : undefined}
				testId={`card-task-menu-${task.id}`}
			/>

			{/* Action-strip "Open in..." — the right-click menu is TaskContextMenu. */}
			{ctxMenuOpen && task.worktreePath && (
				<OpenInMenu
					position={ctxMenuPos}
					path={task.worktreePath}
					taskId={task.id}
					onClose={() => setCtxMenuOpen(false)}
				/>
			)}

			{scheduleMsgOpen && createPortal(
				<ScheduleMessageModal
					task={task}
					project={project}
					dispatch={dispatch}
					onClose={() => setScheduleMsgOpen(false)}
				/>,
				document.body,
			)}

			<TerminalPreviewPopover
				{...preview.state}
				taskId={task.id}
				projectId={project.id}
				overview={task.overview ?? null}
				userOverview={task.userOverview ?? null}
				description={task.description}
				attentionReasons={bellReasons}
				task={task}
				agents={agents}
			/>
		</div>
	);
}

const EMPTY_GROUP: Task[] = [];

// Every board-level change re-renders the host; memo keeps that to the cards whose own props changed.
export default memo(TaskCard);
