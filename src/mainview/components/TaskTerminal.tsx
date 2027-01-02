import { terminalIsNative } from "../../shared/dev3-agent";
import { useCallback, useContext, useEffect, useRef, useState, type Dispatch, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Task, Project, TaskSessionState } from "../../shared/types";
import { getTaskTitle, isAttachedRepoInTaskFolder, isTaskAgentless, isTaskWorking, taskUsesWorktree } from "../../shared/types";
import { mainAgentNeverStarted } from "../../shared/agent-launch-failure";
import { getTaskOpenMode, taskClosedHomeRoute, type AppAction, type Route } from "../state";
import { api } from "../rpc";
import { debugLog } from "../debug-log";
import { useT } from "../i18n";
import { toast } from "../toast";
import { trackEvent } from "../analytics";
import { moveTaskToStatus } from "../utils/moveTaskToStatus";
import TerminalView from "../TerminalView";
import type { TerminalHandle } from "../TerminalView";
import TaskHeader from "./TaskHeader";
import TaskCompletionStrip, { CompletionViewCoveredContext } from "./task-info-panel/TaskCompletionStrip";
import TerminalCopySheet from "./TerminalCopySheet";
import TaskPreparingView from "./TaskPreparingView";
import BackToKanbanEmptyState from "./BackToKanbanEmptyState";
import TaskShutdownOverlay from "./TaskShutdownOverlay";
import ExtraKeyBar from "./ExtraKeyBar";
import TerminalComposer, { insertTerminalPaths, type TerminalComposerApi } from "./TerminalComposer";
import MobilePaneCarousel from "./MobilePaneCarousel";
import ScrollToLatestButton from "./ScrollToLatestButton";

/** Scroll-signal key for the tmux path, which renders one TerminalView for the whole session. */
const TMUX_VIEW = "tmux-view";
import MobileWindowCarousel from "./MobileWindowCarousel";
import TerminalWindowNav from "./TerminalWindowNav";
import { notifyTmuxWindowsChanged } from "../terminal-window-nav";
import TerminalWidthFrame, { TerminalWidthToggle } from "./TerminalWidthFrame";
import { useTerminalWidthLimit } from "../hooks/useTerminalWidthLimit";
import { hasSideBySideSplit, NO_CHROME } from "../terminal-width";
import PaneZoomBadge from "./PaneZoomBadge";
import ClosePanePicker from "./ClosePanePicker";
import NativeViewerBar from "./NativeViewerBar";
import {
	mergeViewerStatus,
	type NativeStreamRole,
	type NativeViewerStatus,
	type ViewerSnapshot,
} from "../../shared/native-terminal-stream";
import { useNarrowViewport } from "../hooks/useNarrowViewport";
import { useAgents } from "../hooks/useAgents";
import ResumeAccountPicker, { savedResumeAccount } from "./ResumeAccountPicker";
import { CAROUSEL_MAX_WIDTH } from "./MobileBoardCarousel";
import { isElectrobun } from "../rpc";
import { isTouchPrimary } from "../utils/platform";
import { preparationFailureMessage } from "../utils/preparationFailureMessage";
import type { TaskPaneInfo, TaskPaneState } from "../../shared/task-panes";
import { focusPane, getPaneRects, restoreSplitTree, serializeSplitTree, setSplitRatio, type SplitDirection } from "../../shared/split-tree";
import NativePaneDividers from "./NativePaneDividers";
import { publishNativePaneFocus } from "../native-pane-focus";
import { fetchPaneState, runPaneAction, subscribePaneState } from "../pane-state-bus";
import { subscribeTaskTerminalFocus } from "../terminal-focus-request";
import { subscribeTerminalPaste } from "../terminal-paste-request";

interface TaskTerminalProps {
	projectId: string;
	taskId: string;
	tasks: Task[];
	projects: Project[];
	navigate: (route: Route) => void;
	dispatch: Dispatch<AppAction>;
	hideInfoPanel?: boolean;
	background?: boolean;
	/** A chat took over: report the session's end through `onEnded` instead of offering to close the task. */
	secondary?: boolean;
	onEnded?: () => void;
	/** The workspace's tab row lists this terminal's windows: draw no window bar here. */
	workspaceTabs?: boolean;
	/** Where the workspace's tab row takes this terminal's toolbar. */
	toolbarSlot?: HTMLElement | null;
	/** The window the workspace's tab row sees as active. */
	activeWindowId?: string | null;
}

const PTY_CONNECT_TIMEOUT_MS = 10_000;
const NATIVE_PANE_POLL_MS = 2500;
/** ~1px visual gap between native pane tiles, as a share of the area. */
const PANE_GAP = 0.003;
/** A native tile draws a 1px border on each side. */
const PANE_BORDER_PX = 2;
/** How many consecutive session-absent reads turn the spinner into the restart offer. */
const NATIVE_ABSENT_READS = 2;
/** How long a "give the terminal the keyboard" wish waits for a pane to attach. */
const FOCUS_REQUEST_TTL_MS = 15_000;

type ErrorKind = "worktree-gone" | "worktree-unreadable" | "session-ended";

function launchFailureTitle(t: ReturnType<typeof useT>, failure: NonNullable<Task["launchFailure"]>): string {
	const code = failure.exitCode === null ? null : String(failure.exitCode);
	if (failure.neverStarted) return code === null ? t("terminal.launchFailedTitle_noCode") : t("terminal.launchFailedTitle", { code });
	return code === null ? t("terminal.agentFailedTitle_noCode") : t("terminal.agentFailedTitle", { code });
}

function LaunchFailureBlock({ failure, showTitle = true }: { failure: NonNullable<Task["launchFailure"]>; showTitle?: boolean }) {
	const t = useT();
	return (
		<div className="space-y-2">
			{showTitle && <p className="text-fg-2 text-sm font-medium">{launchFailureTitle(t, failure)}</p>}
			<pre
				data-testid="terminal-launch-failure"
				className="block bg-base text-fg-3 text-xs px-3 py-2 rounded border border-edge whitespace-pre-wrap break-words max-h-64 overflow-auto font-mono select-text"
			>
				{failure.output ?? t("terminal.launchFailureNoOutput")}
			</pre>
		</div>
	);
}

function TaskTerminal({ projectId, taskId, tasks, projects, navigate, dispatch, hideInfoPanel, background = false, secondary = false, onEnded, workspaceTabs = false, toolbarSlot, activeWindowId }: TaskTerminalProps) {
	const t = useT();
	const covered = useContext(CompletionViewCoveredContext);
	const terminalRoot = useRef<HTMLDivElement>(null);
	const touchInput = !isElectrobun && isTouchPrimary();
	// Which pane is scrolled into history, by pane id (the single tmux view uses
	// TMUX_VIEW). Keyed rather than a boolean: focus can move in the tiled layout
	// while another pane is still scrolled up, and the button must never offer to
	// scroll a pane that is already live.
	const [scrolledUpKey, setScrolledUpKey] = useState<string | null>(null);
	/**
	 * Passed to a TerminalView as `onScrolledIntoHistory`. Undefined off touch —
	 * its absence is what keeps the copy-mode poll from ever arming on a pointer.
	 */
	const scrollSignalFor = useCallback((key: string) => (
		touchInput
			? (scrolledUp: boolean) => setScrolledUpKey((prev) => (scrolledUp ? key : prev === key ? null : prev))
			: undefined
	), [touchInput]);
	/** The one place the button's gate lives: the right pane, scrolled up, on touch. */
	const scrollToLatestFor = useCallback((key: string, handle: TerminalHandle | null | undefined) => (
		handle && scrolledUpKey === key
			? <ScrollToLatestButton onClick={() => handle.scrollToBottom()} />
			: null
	), [scrolledUpKey]);
	const [rawMode, setRawMode] = useState(false);
	const composerApiRef = useRef<TerminalComposerApi | null>(null);
	const narrow = useNarrowViewport(CAROUSEL_MAX_WIDTH);
	const [windowEpoch, setWindowEpoch] = useState(0);

	const task = tasks.find((t) => t.id === taskId);
	const project = projects.find((p) => p.id === projectId);
	const isPreparing = task?.preparing === true;
	// Completed/cancelled by design: the worktree and the session are gone on
	// purpose, so every recovery offer in here would be a lie. This view offers only
	// the way back and a reopen, and it must win over the error and restart screens below.
	// A reopen keeps this screen up (button disabled) until the server reports the
	// preparation: the optimistic in-progress snapshot has no workspace yet, and a
	// session read in that window would land on the environment-error screen.
	const [reopenFrom, setReopenFrom] = useState<"completed" | "cancelled" | null>(null);
	const isReopening = reopenFrom !== null && !isPreparing;
	const isClosed = task?.status === "completed" || task?.status === "cancelled" || isReopening;
	// Teardown snapshots still carry the old status and worktree, so without this the
	// pane reattaches to a dying PTY and flashes a recovery card. `shuttingDown` rides
	// only on the first push; the persisted runtime covers every later one until it fails.
	const isShuttingDown = task?.shuttingDown === true
		|| (task?.runtimeState?.runtime === "tearing-down" && task.runtimeState.failed !== true);
	const sessionGone = isClosed || isShuttingDown;
	// Async session reads check this after their await: a teardown may have begun meanwhile.
	const sessionGoneRef = useRef(sessionGone);
	sessionGoneRef.current = sessionGone;
	// Read by listeners registered once per task.
	const secondaryRef = useRef(secondary);
	secondaryRef.current = secondary;
	const endedRef = useRef(onEnded);
	endedRef.current = onEnded;

	// Detect native backend from the task record (available before state loads).
	const isNative = terminalIsNative(task);

	// ── Tmux path state (unchanged) ────────────────────────────────────────────
	const [ptyUrl, setPtyUrl] = useState<string | null>(null);
	const [terminalGeneration, setTerminalGeneration] = useState(0);
	const [nativeRole, setNativeRole] = useState<NativeStreamRole>("writer");
	const [refusedAt, setRefusedAt] = useState(0);
	const [refusedReason, setRefusedReason] = useState<NativeViewerStatus["refusedReason"]>(undefined);
	const [writerAttached, setWriterAttached] = useState<boolean | undefined>(undefined);
	const handleNativeStatus = useCallback((status: NativeViewerStatus) => {
		const snapshot = mergeViewerStatus(null, status);
		setNativeRole(snapshot.role);
		setWriterAttached(snapshot.writerAttached);
		setRefusedAt(snapshot.refusedAt);
		setRefusedReason(snapshot.refusedReason);
	}, []);
	const [termHandle, setTermHandle] = useState<TerminalHandle | null>(null);
	const [error, setError] = useState<{ kind: ErrorKind; path: string } | null>(null);
	const [recoverable, setRecoverable] = useState<TaskSessionState | null>(null);
	// A per-resume account pick on the wake/recovery screen; undefined keeps the saved one.
	const [resumeAccount, setResumeAccount] = useState<string | null | undefined>(undefined);
	const agents = useAgents();
	// The recovery offer came from hibernation, not from a session that died on
	// its own: same two buttons, different wording, and waking is the explicit
	// act that clears the flag.
	const [hibernated, setHibernated] = useState(false);
	const [restarting, setRestarting] = useState(false);
	// A refused Start again leaves Start Fresh as the explicit way to abandon the saved panes.
	const [startAgainRefused, setStartAgainRefused] = useState(false);
	// A `setupScript` that exits non-zero leaves a live shell behind, so nothing
	// else in here reads as broken. What the pane may OFFER depends on whether the
	// agent was already running when it failed — see `setupFailedAgentRunning`.
	// Dismissing clears the verdict in the task, so it cannot come back when this
	// component is re-created (key={taskId}) or in a second viewer.
	const setupFailedExitCode = task?.setupFailedExitCode ?? null;
	const setupFailedAgentRunning = task?.setupFailedAgentRunning === true;
	const [setupFailureDismissed, setSetupFailureDismissed] = useState(false);
	const [rerunningSetup, setRerunningSetup] = useState(false);
	useEffect(() => {
		if (setupFailedExitCode == null) setSetupFailureDismissed(false);
	}, [setupFailedExitCode]);

	// Cloning finishes BEFORE the agent starts, so a path that never arrived has
	// already changed what the agent read. Nothing in the pane shows it otherwise.
	const cloneFailures = task?.cloneFailures ?? [];
	const [cloneFailuresDismissed, setCloneFailuresDismissed] = useState(false);
	useEffect(() => {
		if (cloneFailures.length === 0) setCloneFailuresDismissed(false);
	}, [cloneFailures.length]);

	const dismissCloneFailures = useCallback(() => {
		setCloneFailuresDismissed(true);
		api.request.dismissCloneFailures({ taskId }).catch((err) => {
			console.error("[TaskTerminal] dismissCloneFailures failed:", err);
		});
	}, [taskId]);

	const dismissSetupFailure = useCallback(() => {
		setSetupFailureDismissed(true);
		api.request.dismissSetupFailure({ taskId }).catch((err) => {
			console.error("[TaskTerminal] dismissSetupFailure failed:", err);
		});
	}, [taskId]);

	async function handleRerunSetup() {
		setRerunningSetup(true);
		try {
			await api.request.rerunSetupScript({ taskId });
			setSetupFailureDismissed(true);
			if (isNative) await fetchPaneState(taskId);
		} catch (err) {
			console.error("[TaskTerminal] rerunSetupScript failed:", err);
			toast.error(t("terminal.setupRerunFailed", { error: String(err) }));
		} finally {
			setRerunningSetup(false);
		}
	}
	const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	// ── Native multi-pane state ─────────────────────────────────────────────────
	const [nativePaneState, setNativePaneState] = useState<TaskPaneState | null>(null);
	/** Consecutive pane reads that found no native session. @see NATIVE_ABSENT_READS */
	const [absentReads, setAbsentReads] = useState(0);
	const noSessionYetRef = useRef(false);
	noSessionYetRef.current = task?.hibernated === true || hibernated;
	const [paneUrls, setPaneUrls] = useState<Map<string, string>>(() => new Map());
	// Panes whose host this viewer could not attach to. Kept next to `alive` so a
	// lost socket and a dead pane render the SAME recovery block in every viewer,
	// instead of one window showing live output and another an unknown-session line.
	const [gonePaneIds, setGonePaneIds] = useState<Set<string>>(() => new Set());
	// Client-local focus: clicking/typing into a pane focuses it here, not on the server.
	const [clientFocusPaneId, setClientFocusPaneId] = useState<string | null>(null);
	// Per-pane handles and roles for NativeViewerBar.
	const paneHandlesRef = useRef<Map<string, TerminalHandle>>(new Map());
	// Every MOUNTED pane's full snapshot, not just the focused one: a pane keeps producing
	// role/writerAttached frames while another pane has focus, and recording only the
	// focused one made a focus switch restore defaults or stale state.
	const paneRolesRef = useRef<Map<string, ViewerSnapshot>>(new Map());
	const [focusedPaneRole, setFocusedPaneRole] = useState<NativeStreamRole>("writer");
	const [focusedPaneRefusedAt, setFocusedPaneRefusedAt] = useState(0);
	const [focusedPaneRefusedReason, setFocusedPaneRefusedReason] = useState<NativeViewerStatus["refusedReason"]>(undefined);
	/** Whether ANY process holds the lease; undefined until the host reports it. */
	const [focusedPaneWriterAttached, setFocusedPaneWriterAttached] = useState<boolean | undefined>(undefined);

	const parsedTree = isNative && nativePaneState?.layout ? restoreSplitTree(nativePaneState.layout) : null;
	const nativePanes = nativePaneState?.panes ?? [];
	// Zoom lives in the shared tree so the toolbar button, the keyboard path and a
	// reconnecting viewer all agree on which pane is zoomed.
	const zoomedPane = nativePanes.length > 1 ? nativePaneState?.zoomedPaneId ?? null : null;
	/** Such a pane shows the "exited" screen in place of its terminal. */
	const isExitedPane = (pane: TaskPaneInfo) => pane.alive === false || gonePaneIds.has(pane.paneId);
	const width = useTerminalWidthLimit({
		taskId,
		// A zoomed side-by-side layout still counts: zoom must never make a pane narrower.
		sideBySide: parsedTree ? hasSideBySideSplit(parsedTree.root) : undefined,
		chrome: isNative ? { gap: zoomedPane ? 0 : PANE_GAP, paneBorder: PANE_BORDER_PX } : NO_CHROME,
		liveKeys: isNative
			? nativePanes.filter((pane) => (!zoomedPane || pane.paneId === zoomedPane) && !isExitedPane(pane)).map((pane) => pane.paneId)
			: [TMUX_VIEW],
	});

	// Pane ids seen in the previous pane-state frame, so the next one can tell a
	// pane that JUST opened from one that was already there.
	const knownPaneIdsRef = useRef<Set<string>>(new Set());

	// ── Pending keyboard focus ────────────────────────────────────────────────
	// A surface that just started an agent ("+ Agent") asks for the keyboard. On
	// native the pane it means does not exist yet, so the wish waits for the pane
	// the server just made active — focusing whatever is on screen right now would
	// put the user's first keystroke in the WRONG agent. It expires rather than
	// firing minutes later, and on tmux there is nothing to wait for: one canvas,
	// and tmux already made the new pane active.
	const pendingFocusRef = useRef<{ until: number; awaitFreshPane: boolean } | null>(null);
	const [focusRequestSeq, setFocusRequestSeq] = useState(0);

	/** Hand the keyboard over if it was asked for and this handle can take it. */
	function consumePendingFocus(handle: TerminalHandle | null | undefined) {
		const pending = pendingFocusRef.current;
		if (!pending) return;
		if (Date.now() > pending.until) {
			pendingFocusRef.current = null;
			return;
		}
		if (pending.awaitFreshPane || !handle) return;
		pendingFocusRef.current = null;
		handle.focus();
	}

	// A host that is gone never comes back, so a pane stays marked until it leaves
	// the pane set — re-asking every poll would just hammer a dead session.
	function markPaneGone(paneId: string) {
		setGonePaneIds((prev) => (prev.has(paneId) ? prev : new Set(prev).add(paneId)));
	}

	async function classifyAndSetError() {
		const worktreePath = task?.worktreePath;
		if (!worktreePath) {
			setError({ kind: "worktree-gone", path: taskId });
			return;
		}
		try {
			// Same criterion as the launch guard, or a folder without `.git` would
			// offer Resume, fail, and offer Resume again.
			const state = await api.request.checkWorktreeState({ path: worktreePath, requireGit: !!project && !!task && taskUsesWorktree(project, task) });
			if (sessionGoneRef.current) return;
			setError({
				kind: state === "present" ? "session-ended" : state === "unreadable" ? "worktree-unreadable" : "worktree-gone",
				path: worktreePath,
			});
		} catch {
			if (sessionGoneRef.current) return;
			setError({ kind: "worktree-gone", path: worktreePath });
		}
	}

	// Whatever the dying session reported is stale once teardown starts; a failed
	// teardown lifts the gate and the effects below read the session afresh.
	useEffect(() => {
		if (!isShuttingDown) return;
		setPtyUrl(null);
		setError(null);
		setRecoverable(null);
	}, [isShuttingDown]);

	// ── Tmux PTY URL effect (skipped for native) ──────────────────────────────
	useEffect(() => {
		if (isNative) return;
		if (isPreparing || sessionGone) return;
		let cancelled = false;
		(async () => {
			debugLog("terminal", "[TaskTerminal] Requesting PTY URL for task", taskId.slice(0, 8));
			try {
				const result = await api.request.getPtyUrl({ taskId });
				if (cancelled) return;
				if ("ended" in result) {
					showEndedSession();
				} else if ("recoverable" in result) {
					debugLog("terminal", "[TaskTerminal] Recoverable session detected", result.sessionState);
					setRecoverable(result.sessionState);
					setHibernated(result.hibernated === true);
				} else {
					debugLog("terminal", "[TaskTerminal] Got PTY URL:", result.url);
					setPtyUrl(result.url);
				}
			} catch (err) {
				if (cancelled) return;
				console.error("[TaskTerminal] getPtyUrl FAILED:", err);
				await classifyAndSetError();
			}
		})();
		return () => { cancelled = true; };
	}, [taskId, isPreparing, isNative, sessionGone]);

	// ── Native pane state ──────────────────────────────────────────────────────
	// Every arrival — this poll, the inspector toolbar's poll, or any pane action's
	// own response — comes through the bus, so a toolbar click repaints the canvas
	// as soon as the server answers instead of on the next poll tick.
	useEffect(() => {
		if (!isNative || isPreparing || sessionGone) return;
		setAbsentReads(0);
		return subscribePaneState(taskId, (state) => {
			setNativePaneState(state);
			// Two reads, not one: a task whose panes are still being created answers
			// absent for ~1s, and flashing "the terminal is gone" at someone whose
			// terminal is opening would be its own lie. Any live read resets it.
			// A sleeping or waking task has no session by design, so its absence says nothing.
			setAbsentReads((n) => (state.sessionAbsent && !noSessionYetRef.current ? n + 1 : 0));
			// Forget panes the coordinator has since reconciled away.
			setGonePaneIds((prev) => {
				if (prev.size === 0) return prev;
				const live = new Set(state.panes.map((p) => p.paneId));
				const next = new Set([...prev].filter((id) => live.has(id)));
				return next.size === prev.size ? prev : next;
			});
			// Client focus is ours to keep correct: the server never corrects it
			// (decision 179), so a focused pane that left the set — a dev-server pane
			// closing is the usual way — has to hand focus to a pane that is still here.
			const live = new Set(state.panes.map((p) => p.paneId));
			setPaneUrls((prev) => {
				const stale = [...prev.keys()].filter((paneId) => !live.has(paneId));
				if (stale.length === 0) return prev;
				const next = new Map(prev);
				for (const paneId of stale) next.delete(paneId);
				return next;
			});
			// A pane that is BOTH brand new and the server's active one was opened for
			// the user to work in ("+ Agent"), so this viewer follows it. A pane opened
			// without a user action (CLI dev server, column agent) is never published
			// as active, so it never matches and never steals the agent's keyboard.
			const known = knownPaneIdsRef.current;
			const fresh = state.activePaneId && known.size > 0 && !known.has(state.activePaneId)
				? state.activePaneId
				: null;
			knownPaneIdsRef.current = live;
			// The pane a pending focus request was waiting for has arrived.
			if (fresh && pendingFocusRef.current?.awaitFreshPane) {
				pendingFocusRef.current = { ...pendingFocusRef.current, awaitFreshPane: false };
				setFocusRequestSeq((n) => n + 1);
			}
			setClientFocusPaneId((prev) => {
				const kept = prev && live.has(prev) ? prev : null;
				const next = fresh ?? kept ?? state.activePaneId ?? (state.panes[0]?.paneId ?? null);
				if (next) publishNativePaneFocus(taskId, next);
				return next;
			});
		});
	}, [taskId, isPreparing, isNative, sessionGone]);

	// Reconciliation only: the server owns the tree, and a failed read is how this
	// view learns the session died.
	useEffect(() => {
		if (!isNative || isPreparing || sessionGone) return;
		let cancelled = false;
		const fetch = async () => {
			try {
				await fetchPaneState(taskId);
			} catch {
				if (!cancelled) await classifyAndSetError();
			}
		};
		void fetch();
		const timer = setInterval(() => { void fetch(); }, NATIVE_PANE_POLL_MS);
		return () => { cancelled = true; clearInterval(timer); };
	}, [taskId, isPreparing, isNative, sessionGone]);

	// ── Fetch per-pane URLs when new panes appear ─────────────────────────────
	useEffect(() => {
		if (!nativePaneState) return;
		let cancelled = false;
		for (const pane of nativePaneState.panes) {
			if (!paneUrls.has(pane.paneId)) {
				api.request.getPanePtyUrl({ taskId, paneId: pane.paneId })
					.then((result) => {
						if (cancelled) return;
						if ("gone" in result) {
							markPaneGone(pane.paneId);
							return;
						}
						setPaneUrls((prev) => {
							if (prev.has(pane.paneId)) return prev; // already added
							const next = new Map(prev);
							next.set(pane.paneId, result.url);
							return next;
						});
					})
					.catch(() => { if (!cancelled) markPaneGone(pane.paneId); });
			}
		}
		return () => { cancelled = true; };
	}, [nativePaneState?.panes.map((p) => p.paneId).join(","), terminalGeneration]);

	// Which native pane this viewer types into. Computed here, above the native
	// branch, because the focus effects below need it too.
	const nativeFocusPaneId = clientFocusPaneId
		?? nativePaneState?.activePaneId
		?? nativePaneState?.panes[0]?.paneId
		?? null;

	// ── Someone asked for the keyboard ────────────────────────────────────────
	useEffect(() => {
		return subscribeTaskTerminalFocus(taskId, ({ currentPane }) => {
			// Handing the keyboard back after a viewer must not pop the on-screen keyboard.
			if (currentPane && touchInput) return;
			pendingFocusRef.current = { until: Date.now() + FOCUS_REQUEST_TTL_MS, awaitFreshPane: isNative && !currentPane };
			setFocusRequestSeq((n) => n + 1);
			// Do not wait out the poll interval for a pane that already exists on the
			// server — ask now so the keystrokes have somewhere to land.
			if (isNative) void fetchPaneState(taskId).catch(() => {});
		});
	}, [taskId, isNative]);

	// Text handed over by another surface (the file explorer's "insert path")
	// lands in the focused pane, and the keyboard follows it there. Touch compose
	// mode owns text entry, so there it joins the composer draft instead.
	useEffect(() => {
		if (background) return;
		return subscribeTerminalPaste(taskId, (text) => {
			if (touchInput && !rawMode && composerApiRef.current) {
				composerApiRef.current.appendPaths([text.trim()]);
				return;
			}
			const handle = isNative ? paneHandlesRef.current.get(nativeFocusPaneId ?? "") : termHandle;
			if (!handle) return;
			handle.paste(text);
			handle.focus();
		});
	}, [taskId, isNative, nativeFocusPaneId, termHandle, touchInput, rawMode, background]);

	// A handle that registers later consumes the request from onReady; this covers
	// the pane that was already attached when the request arrived.
	useEffect(() => {
		if (!pendingFocusRef.current) return;
		consumePendingFocus(isNative ? paneHandlesRef.current.get(nativeFocusPaneId ?? "") : termHandle);
	}, [focusRequestSeq, isNative, nativeFocusPaneId, termHandle]);

	// Hibernating a task whose terminal is already open must not leave a dead
	// socket reconnecting forever: drop straight to the wake screen the moment the
	// flag flips. Waking clears the flag, so this never fights the resume path.
	useEffect(() => {
		if (!task?.hibernated) return;
		setPtyUrl(null);
		setError(null);
		setRecoverable(task.sessionState ?? { panes: [] });
		setHibernated(true);
	}, [task?.hibernated, task?.sessionState]);

	// A restart keeps the URL but replaces its terminal. Remount even a still-visible
	// canvas: its old socket may have closed cleanly and will never reconnect itself.
	useEffect(() => {
		if (restarting) return;
		function onResumed(e: Event) {
			if ((e as CustomEvent<{ taskId: string }>).detail?.taskId !== taskId) return;
			setRecoverable(null);
			setSessionAbsent(false);
			setHibernated(false);
			setError(null);
			setTerminalGeneration((generation) => generation + 1);
			if (isNative) {
				setGonePaneIds(new Set());
				setPaneUrls(new Map());
				void fetchPaneState(taskId).catch(() => { void classifyAndSetError(); });
				return;
			}
			api.request.getPtyUrl({ taskId })
				.then((result) => { if ("url" in result) setPtyUrl(result.url); })
				.catch(() => { void classifyAndSetError(); });
		}
		window.addEventListener("rpc:taskTerminalResumed", onResumed);
		return () => window.removeEventListener("rpc:taskTerminalResumed", onResumed);
	}, [taskId, restarting, isNative]);

	// For getPtyUrl success + broken session: listen for ptyDied.
	useEffect(() => {
		function onPtyDied(e: Event) {
			const detail = (e as CustomEvent).detail;
			if (detail?.taskId !== taskId || sessionGone) return;
			if (secondaryRef.current) endedRef.current?.();
			else void classifyAndSetError();
		}
		window.addEventListener("rpc:ptyDied", onPtyDied);
		return () => window.removeEventListener("rpc:ptyDied", onPtyDied);
	}, [taskId, task?.worktreePath, sessionGone]);

	// The host found no session to attach and, a chat being primary, restored nothing. Until this view knows the
	// chat took over (its agents load later) it shows the resume offer: never a launch.
	const [sessionAbsent, setSessionAbsent] = useState(false);
	function showEndedSession() {
		setSessionAbsent(true);
		setRecoverable(task?.sessionState ?? { panes: [] });
		setHibernated(false);
	}
	useEffect(() => {
		if (sessionAbsent && secondary) endedRef.current?.();
	}, [sessionAbsent, secondary]);

	// A replaced terminal that ends hands the view back to the chat: no native "host gone" screen either.
	const nativeEnded = secondary && isNative && absentReads >= NATIVE_ABSENT_READS;
	useEffect(() => {
		if (nativeEnded) endedRef.current?.();
	}, [nativeEnded]);

	// Fallback timeout for cases where ptyDied doesn't fire
	useEffect(() => {
		if (ptyUrl && !error) {
			timeoutRef.current = setTimeout(() => {}, PTY_CONNECT_TIMEOUT_MS);
		}
		return () => {
			if (timeoutRef.current) clearTimeout(timeoutRef.current);
		};
	}, [ptyUrl, error]);

	function handleMove(newStatus: "completed" | "cancelled") {
		if (!task || !project) return;
		void moveTaskToStatus({
			task,
			project,
			newStatus,
			dispatch,
			t,
			// A linked worktree in the task's own folder is removed on close: show the unsaved-work dialog.
			confirm: isAttachedRepoInTaskFolder(task),
			revertOnFailure: false,
		});
	}

	/**
	 * Reopen a closed task from its dead-end screen. The lifecycle rebuilds the
	 * workspace and resumes the saved agent conversation, as the board's
	 * "Reopen as" menu does, so the view stays here and attaches when it is ready.
	 */
	function handleReopen() {
		if (!task || !project || reopenFrom !== null) return;
		if (task.status !== "completed" && task.status !== "cancelled") return;
		setReopenFrom(task.status);
		setPtyUrl(null);
		setError(null);
		setRecoverable(null);
		void moveTaskToStatus({
			task,
			project,
			newStatus: "in-progress",
			dispatch,
			t,
			onSuccess: () => setReopenFrom(null),
			onFailure: () => setReopenFrom(null),
		});
	}

	// The server's preparing snapshot takes over from the held closed screen.
	useEffect(() => {
		if (isPreparing) setReopenFrom(null);
	}, [isPreparing]);

	/** A restarted app has forgotten the session; ask for it again so the open view reconnects. */
	async function reregisterTmuxSession(): Promise<boolean> {
		const result = await api.request.getPtyUrl({ taskId });
		if ("url" in result) return true;
		setPtyUrl(null);
		if (!("recoverable" in result) || secondaryRef.current) {
			if ("ended" in result) showEndedSession();
			else endedRef.current?.();
			return false;
		}
		setRecoverable(result.sessionState);
		setHibernated(result.hibernated === true);
		return false;
	}

	async function handleRestart() {
		setRestarting(true);
		try {
			const result = await api.request.getPtyUrl({ taskId, resume: true });
			if ("url" in result) {
				setPtyUrl(result.url);
				setError(null);
			} else if ("recoverable" in result) {
				setRecoverable(result.sessionState);
				setHibernated(result.hibernated === true);
				setError(null);
			}
		} catch (err) {
			console.error("[TaskTerminal] Restart failed:", err);
			await classifyAndSetError();
		} finally {
			setRestarting(false);
		}
	}

	/**
	 * The native counterpart of {@link handleRestart}: same server call, but the
	 * native canvas is driven by pane state, not by a single `ptyUrl`, so a
	 * relaunched session is picked up by re-reading the panes.
	 */
	async function handleNativeRestart() {
		setRestarting(true);
		try {
			const result = await api.request.getPtyUrl({ taskId, resume: true });
			if ("recoverable" in result) {
				setRecoverable(result.sessionState);
				setHibernated(result.hibernated === true);
			} else {
				await fetchPaneState(taskId);
			}
			trackEvent("session_recovered", { action: "native_restart" });
		} catch (err) {
			console.error("[TaskTerminal] Native restart failed:", err);
			await classifyAndSetError();
		} finally {
			setRestarting(false);
		}
	}

	async function showRecoveryIfOffered(): Promise<boolean> {
		try {
			const result = await api.request.getPtyUrl({ taskId });
			if ("url" in result) {
				if (isNative) await fetchPaneState(taskId);
				else setPtyUrl(result.url);
				return true;
			}
			if (!("recoverable" in result)) return false;
			setRecoverable(result.sessionState);
			setHibernated(result.hibernated === true);
			return true;
		} catch {
			return false;
		}
	}

	// A canvas mounted before the relaunch returns connects to a session not yet
	// registered, gets "Unknown session" and never retries; mount it after the URL.
	function leaveRecoveryForRelaunch() {
		setRestarting(true);
		setError(null);
		setRecoverable(null);
		setSessionAbsent(false);
		setHibernated(false);
		if (!isNative) setPtyUrl(null);
	}

	async function handleResumeSession() {
		const accountId = resumeAccount;
		leaveRecoveryForRelaunch();
		try {
			const url = await api.request.resumeTask({ taskId, ...(accountId !== undefined ? { accountId } : {}) });
			setResumeAccount(undefined);
			if (isNative) await fetchPaneState(taskId);
			else setPtyUrl(url);
			notifyTmuxWindowsChanged(taskId);
			trackEvent("session_recovered", { action: "resume" });
		} catch (err) {
			console.error("[TaskTerminal] Resume session failed:", err);
			toast.error(preparationFailureMessage(err instanceof Error ? err.message : String(err), t));
			setStartAgainRefused(true);
			// A refused resume launched nothing, so the server still offers the same screen:
			// Start fresh stays an explicit choice next to the reason in the toast.
			if (await showRecoveryIfOffered()) return;
			await classifyAndSetError();
		} finally {
			setRestarting(false);
		}
	}

	/** The wake screen's plain shell: no agent, and the saved panes stay resumable. */
	async function handleWakeShell() {
		leaveRecoveryForRelaunch();
		try {
			const url = await api.request.wakeTaskShell({ taskId });
			if (isNative) await fetchPaneState(taskId);
			else setPtyUrl(url);
			notifyTmuxWindowsChanged(taskId);
			trackEvent("session_recovered", { action: "wake_shell" });
		} catch (err) {
			console.error("[TaskTerminal] Wake with a plain shell failed:", err);
			toast.error(preparationFailureMessage(err instanceof Error ? err.message : String(err), t));
			await classifyAndSetError();
		} finally {
			setRestarting(false);
		}
	}

	async function handleStartFresh() {
		leaveRecoveryForRelaunch();
		try {
			const url = await api.request.restartTask({ taskId });
			if (isNative) await fetchPaneState(taskId);
			else setPtyUrl(url);
			notifyTmuxWindowsChanged(taskId);
			trackEvent("session_recovered", { action: "fresh" });
		} catch (err) {
			console.error("[TaskTerminal] Start fresh failed:", err);
			await classifyAndSetError();
		} finally {
			setRestarting(false);
		}
	}

	const showCloneFailures = cloneFailures.length > 0 && !cloneFailuresDismissed;
	const cloneFailureDetail = cloneFailures.map((f) => `${f.path} — ${f.error}`).join("; ");
	const showSetupFailure = setupFailedExitCode != null && !setupFailureDismissed;
	const setupFailedTitle = t("terminal.setupFailedTitle", { code: String(setupFailedExitCode) });
	const rerunSetupLabel = rerunningSetup ? t("terminal.setupRerunning") : t("terminal.setupFailedRerun");

	// The agent is alive and typing into it still works, so this must not be a
	// modal: a dialog here would cover a running session and — with autofocus —
	// swallow the next Enter into a button. A strip states the fact and offers the
	// only action that helps, which is re-running setup, never a session restart.
	const setupFailedStrip = showSetupFailure && setupFailedAgentRunning && (
		<div
			data-testid="terminal-setup-failed-strip"
			role="status"
			className="flex items-center gap-3 px-3 py-2 rounded-lg bg-raised border border-danger/40 shadow-lg max-w-full"
		>
			<span className="text-danger shrink-0">⚠</span>
			<div className="min-w-0">
				<div className="text-fg text-sm font-medium truncate">{setupFailedTitle}</div>
				<div className="text-fg-3 text-xs">{t("terminal.setupFailedAgentRunningDesc")}</div>
			</div>
			<button
				onClick={handleRerunSetup}
				disabled={rerunningSetup}
				className="shrink-0 px-3 py-1.5 bg-elevated text-fg-2 rounded text-xs font-medium hover:bg-elevated-hover transition-colors disabled:opacity-50"
			>
				{rerunSetupLabel}
			</button>
			<button
				onClick={dismissSetupFailure}
				aria-label={t("terminal.setupFailedDismiss")}
				className="shrink-0 px-2 py-1 text-fg-3 rounded hover:bg-elevated-hover hover:text-fg transition-colors"
			>
				✕
			</button>
		</div>
	);

	// The agent never started, so nothing is behind this to interrupt: a dialog is
	// honest here. Re-running setup leads, because starting the agent on a broken
	// worktree is the fallback, not the fix.
	const setupFailedCard = showSetupFailure && !setupFailedAgentRunning && (
		<div className="absolute inset-0 z-20 flex items-center justify-center p-4" onClick={dismissSetupFailure}>
			<div
				data-testid="terminal-setup-failed-card"
				role="alertdialog"
				aria-labelledby="setup-failed-title"
				onClick={(event) => event.stopPropagation()}
				onKeyDown={(event) => {
					if (event.key !== "Escape") return;
					event.stopPropagation();
					dismissSetupFailure();
				}}
				className="relative bg-raised border border-edge rounded-lg p-6 space-y-4 w-[28rem] max-w-[calc(100vw-2rem)] shadow-2xl"
			>
				<button
					autoFocus
					onClick={dismissSetupFailure}
					aria-label={t("terminal.setupFailedDismiss")}
					className="absolute top-3 right-3 px-2 py-1 text-fg-3 rounded hover:bg-elevated-hover hover:text-fg transition-colors"
				>
					✕
				</button>
				<div id="setup-failed-title" className="flex items-center gap-2 font-medium text-danger pr-8">
					<span className="text-lg">⚠</span>
					<span>{setupFailedTitle}</span>
				</div>
				<p className="text-fg-3 text-sm">{t("terminal.setupFailedDesc")}</p>
				<div className="flex gap-3 pt-2">
					<button
						onClick={handleRerunSetup}
						disabled={rerunningSetup}
						className="flex-1 px-4 py-2 bg-accent-fill text-white rounded text-sm font-medium hover:bg-accent-fill-hover transition-colors disabled:opacity-50"
					>
						{rerunSetupLabel}
					</button>
					<button
						onClick={handleStartFresh}
						disabled={restarting}
						className="flex-1 px-4 py-2 bg-elevated text-fg-2 rounded text-sm font-medium hover:bg-elevated-hover transition-colors disabled:opacity-50"
					>
						{restarting ? t("terminal.connecting") : t("terminal.setupFailedStartAnyway")}
					</button>
				</div>
				<p className="text-fg-muted text-xs">{t("terminal.setupFailedHint")}</p>
			</div>
		</div>
	);

	// A clone path that never arrived is the same kind of news as a failed setup
	// script — read-only, non-blocking, and about the worktree rather than the
	// session. It reuses the strip grammar and stacks under it when both fired.
	const cloneFailedStrip = showCloneFailures && (
		<div
			data-testid="terminal-clone-failed-strip"
			role="status"
			className="flex items-center gap-3 px-3 py-2 rounded-lg bg-raised border border-danger/40 shadow-lg max-w-full"
		>
			<span className="text-danger shrink-0">⚠</span>
			<div className="min-w-0">
				<div className="text-fg text-sm font-medium truncate">
					{t.plural("terminal.cloneFailedTitle", cloneFailures.length)}
				</div>
				<div className="text-fg-3 text-xs truncate" title={cloneFailureDetail}>{cloneFailureDetail}</div>
			</div>
			<button
				onClick={dismissCloneFailures}
				aria-label={t("terminal.cloneFailedDismiss")}
				className="shrink-0 px-2 py-1 text-fg-3 rounded hover:bg-elevated-hover hover:text-fg transition-colors"
			>
				✕
			</button>
		</div>
	);

	const setupFailedNotice = (
		<>
			{(setupFailedStrip || cloneFailedStrip) && (
				<div className="absolute top-2 left-1/2 -translate-x-1/2 z-20 flex flex-col items-stretch gap-2 max-w-[calc(100%-1rem)]">
					{setupFailedStrip}
					{cloneFailedStrip}
				</div>
			)}
			{setupFailedCard}
		</>
	);

	// A closed task has no workspace left to recover: this pane offers the way out,
	// the same empty state the task view shows when no task is selected, plus a
	// reopen that builds a new session instead of recovering the old one.
	if (isClosed) {
		const closedAs = reopenFrom ?? task?.status;
		return (
			<BackToKanbanEmptyState
				testId="terminal-task-closed-screen"
				message={closedAs === "cancelled" ? t("terminal.taskCancelledTitle") : t("terminal.taskCompletedTitle")}
				hint={t("terminal.taskClosedHint")}
				onBack={() => navigate({ screen: "project", projectId })}
				action={{ label: t("task.reopenTask"), onClick: handleReopen, testId: "terminal-task-reopen", disabled: reopenFrom !== null }}
			/>
		);
	}

	if (isShuttingDown) {
		return (
			<div className="h-full w-full flex flex-col overflow-hidden">
				{!hideInfoPanel && task && project && <TaskHeader task={task} project={project} dispatch={dispatch} navigate={navigate} isFullPage />}
				<div className="relative flex-1 min-h-0" data-testid="terminal-task-shutting-down">
					<TaskShutdownOverlay />
				</div>
			</div>
		);
	}

	// The completion offer floats over the live viewport, so the terminal keeps its size. Behind a chat tab, the chat shows it.
	const completionOverlay = task && project && !background ? <TaskCompletionStrip task={task} project={project} variant="overlay" /> : null;

	if (isPreparing && task && project) {
		return (
			<div className="h-full w-full flex flex-col overflow-hidden">
				{!hideInfoPanel && <TaskHeader task={task} project={project} dispatch={dispatch} navigate={navigate} isFullPage />}
				<div className="flex-1 min-h-0 overflow-hidden">
					<TaskPreparingView
						task={task}
						project={project}
						onCancelled={(updated) => {
							dispatch({ type: "updateTask", task: updated });
							navigate(taskClosedHomeRoute(projectId, getTaskOpenMode()));
						}}
					/>
				</div>
			</div>
		);
	}

	// Handed back to the chat: no resume card flashes before the tab goes away.
	if (sessionAbsent && secondary) return null;

	if (recoverable) {
		// A hibernated task with no stored panes has no conversation to resume —
		// only the plain-shell button is honest there.
		const launchFailure = task?.launchFailure;
		// The conversation was never created, so there is nothing to resume: only a fresh start helps.
		const neverStarted = !hibernated && !!task && mainAgentNeverStarted(task);
		// A replaced terminal resumes only a stored conversation: Resume must never start the old agent afresh.
		const canResume = (!hibernated && !secondary && !sessionAbsent) || recoverable.panes.length > 0;
		return (
			<div className="flex items-center justify-center h-full">
				<div
					data-testid={hibernated ? "terminal-wake-screen" : "terminal-recovery-screen"}
					className={`bg-raised border border-edge rounded-lg p-6 w-full space-y-4 ${launchFailure ? "max-w-2xl" : "max-w-md"}`}
				>
					<div className="flex items-center gap-2 font-medium text-fg">
						<span className="text-lg">{"\u{F0645}"}</span>
						<span>{hibernated ? t("terminal.hibernatedTitle") : neverStarted && launchFailure ? launchFailureTitle(t, launchFailure) : t("terminal.recoveryTitle")}</span>
					</div>
					<p className="text-fg-3 text-sm">
						{hibernated ? t("terminal.hibernatedDesc") : neverStarted ? t("terminal.launchFailedRecoveryDesc") : t("terminal.recoveryDesc")}
					</p>
					{launchFailure && <LaunchFailureBlock failure={launchFailure} showTitle={!neverStarted} />}
					{canResume && (
						<ResumeAccountPicker
							panes={recoverable.panes}
							agents={agents}
							value={resumeAccount !== undefined ? resumeAccount : savedResumeAccount(recoverable.panes, task?.accountId)}
							onChange={setResumeAccount}
							projectId={project?.id}
							taskId={task?.id}
						/>
					)}
					<div className="space-y-3 pt-2">
						<div className="flex gap-3">
							{canResume && (
								<button
									onClick={handleResumeSession}
									disabled={restarting}
									className="flex-1 px-4 py-2 bg-accent-fill text-white rounded text-sm font-medium hover:bg-accent-fill-hover transition-colors disabled:opacity-50"
								>
									{restarting ? t("terminal.connecting") : hibernated ? t("terminal.wakeResume") : neverStarted ? t("terminal.launchAgain") : t("terminal.resumeSession")}
								</button>
							)}
							{(!neverStarted || startAgainRefused) && (
								<button
									onClick={hibernated ? handleWakeShell : handleStartFresh}
									disabled={restarting}
									className="flex-1 px-4 py-2 bg-elevated text-fg-2 rounded text-sm font-medium hover:bg-elevated-hover transition-colors disabled:opacity-50"
								>
									{hibernated ? t("terminal.wakeShell") : t("terminal.startFresh")}
								</button>
							)}
						</div>
						<p className="text-fg-muted text-xs">{hibernated ? t("terminal.wakeShellDesc") : t("terminal.startFreshDesc")}</p>
					</div>
				</div>
			</div>
		);
	}

	// A permission error (lost Full Disk Access) makes an intact worktree look
	// missing. Never offer Complete/Cancel/Reset over it — they would delete live work.
	if (error?.kind === "worktree-unreadable") {
		return (
			<div className="flex items-center justify-center h-full">
				<div data-testid="terminal-worktree-unreadable" className="bg-raised border border-edge rounded-lg p-6 max-w-md w-full space-y-4">
					<div className="flex items-center gap-2 font-medium text-fg">
						<span className="text-lg">⚠</span>
						<span>{t("terminal.worktreeUnreadableTitle")}</span>
					</div>
					<code className="block bg-base text-fg-3 text-xs px-3 py-2 rounded border border-edge select-all break-all">
						{error.path}
					</code>
					<p className="text-fg-3 text-sm">{t("terminal.worktreeUnreadableDesc")}</p>
				</div>
			</div>
		);
	}

	if (error) {
		const isSessionEnded = error.kind === "session-ended";
		const launchFailure = isSessionEnded ? task?.launchFailure : undefined;
		const neverStarted = isSessionEnded && !!task && mainAgentNeverStarted(task);
		return (
			<div className="flex items-center justify-center h-full">
				<div className={`bg-raised border border-edge rounded-lg p-6 w-full space-y-4 ${launchFailure ? "max-w-2xl" : "max-w-md"}`}>
					<div className={`flex items-center gap-2 font-medium ${isSessionEnded ? "text-fg" : "text-danger"}`}>
						<span className="text-lg">{isSessionEnded ? "⏹" : "⚠"}</span>
						<span>{isSessionEnded ? t("terminal.sessionEnded") : t("terminal.envError")}</span>
					</div>
					{!isSessionEnded && (
						<div className="space-y-2">
							<p className="text-fg-2 text-sm">{t("terminal.errorPath")}</p>
							<code className="block bg-base text-fg-3 text-xs px-3 py-2 rounded border border-edge select-all break-all">
								{error.path}
							</code>
						</div>
					)}
					<p className="text-fg-3 text-sm">
						{isSessionEnded ? t("terminal.sessionEndedDesc") : t("terminal.worktreeNotFound")}
					</p>
					{launchFailure && <LaunchFailureBlock failure={launchFailure} />}
					<div className="flex gap-3 pt-2">
						{isSessionEnded && (
							<button
								onClick={neverStarted ? handleResumeSession : handleRestart}
								disabled={restarting}
								className="flex-1 px-4 py-2 bg-accent-fill text-white rounded text-sm font-medium hover:bg-accent-fill-hover transition-colors disabled:opacity-50"
							>
								{restarting ? t("terminal.connecting") : neverStarted ? t("terminal.launchAgain") : t("terminal.resumeAgentSession")}
							</button>
						)}
						{/* Once a chat took over, this terminal is optional: its end is no reason to close the task. */}
						{!secondary && (
							<>
								<button
									onClick={() => handleMove("completed")}
									className={`flex-1 px-4 py-2 ${isSessionEnded ? "bg-elevated text-fg-2 hover:bg-elevated-hover" : "bg-accent-fill text-white hover:bg-accent-fill-hover"} rounded text-sm font-medium transition-colors`}
								>
									{t("terminal.complete")}
								</button>
								<button
									onClick={() => handleMove("cancelled")}
									className="flex-1 px-4 py-2 bg-danger/10 text-danger rounded text-sm font-medium hover:bg-danger/20 transition-colors"
								>
									{t("terminal.cancelTask")}
								</button>
							</>
						)}
					</div>
				</div>
			</div>
		);
	}

	function toggleRawMode() {
		setRawMode((prev) => {
			const next = !prev;
			if (next) termHandle?.focus();
			else termHandle?.blur();
			return next;
		});
	}

	// The backend looked and found no session — the host was killed, died, or was
	// never started. A dead terminal has to LOOK dead: the spinner it replaces
	// could never resolve, because nothing is coming.
	if (isNative && absentReads >= NATIVE_ABSENT_READS) {
		return (
			<div className="flex items-center justify-center h-full">
				<div
					data-testid="terminal-host-gone-screen"
					className="bg-raised border border-edge rounded-lg p-6 max-w-md w-full space-y-4"
				>
					<div className="flex items-center gap-2 font-medium text-danger">
						<span className="text-lg">⚠</span>
						<span>{t("terminal.hostGoneTitle")}</span>
					</div>
					<p className="text-fg-3 text-sm">{t("terminal.hostGoneDesc")}</p>
					<button
						onClick={handleNativeRestart}
						disabled={restarting}
						className="w-full px-4 py-2 bg-accent-fill text-white rounded text-sm font-medium hover:bg-accent-fill-hover transition-colors disabled:opacity-50"
					>
						{restarting ? t("terminal.connecting") : t("terminal.hostGoneRestart")}
					</button>
				</div>
			</div>
		);
	}

	// ── Native multi-pane rendering ─────────────────────────────────────────────
	const copySheet = <TerminalCopySheet key={taskId} taskId={taskId} active={!background && !covered} terminalRoot={terminalRoot} />;

	if (isNative) {
		// Build pane rects from the split tree for absolute positioning.
		const rects = parsedTree ? getPaneRects(parsedTree) : new Map();
		const panes = nativePanes;

		// Focused pane: clicking a pane updates client-local focus.
		const focusPaneId = nativeFocusPaneId;

		function makePaneNativeStatusHandler(paneId: string) {
			return (status: NativeViewerStatus) => {
				// Recorded for EVERY mounted pane. Focus decides what is displayed, never
				// whether ownership truth is written down.
				const snapshot = mergeViewerStatus(paneRolesRef.current.get(paneId) ?? null, status);
				paneRolesRef.current.set(paneId, snapshot);
				if (paneId !== focusPaneId) return;
				// One atomic replacement, so a non-refused authoritative frame clears the
				// diagnosis instead of leaving stale guidance on screen.
				setFocusedPaneRole(snapshot.role);
				setFocusedPaneWriterAttached(snapshot.writerAttached);
				setFocusedPaneRefusedAt(snapshot.refusedAt);
				setFocusedPaneRefusedReason(snapshot.refusedReason);
			};
		}

		function handleFocusPane(paneId: string) {
			setClientFocusPaneId(paneId);
			publishNativePaneFocus(taskId, paneId);
			// Restored from the pane's own recorded snapshot — no extra frame required.
			const stored = paneRolesRef.current.get(paneId);
			setFocusedPaneRole(stored?.role ?? "writer");
			setFocusedPaneRefusedAt(stored?.refusedAt ?? 0);
			setFocusedPaneRefusedReason(stored?.refusedReason);
			setFocusedPaneWriterAttached(stored?.writerAttached);
		}

		// The keyboard twin of a click: walk the tree from the pane the user is in.
		// A zoomed layout shows one pane, so there is no neighbour to move to.
		function handleFocusDirection(fromPaneId: string, direction: SplitDirection) {
			if (!parsedTree || nativePaneState?.zoomedPaneId) return;
			const target = focusPane({ ...parsedTree, activePaneId: fromPaneId }, direction).activePaneId;
			if (target === fromPaneId) return;
			handleFocusPane(target);
			paneHandlesRef.current.get(target)?.focus();
		}

		// A drag commits once, on release. Paint the new ratio locally first so the
		// panes do not sit at the old size until the round-trip lands; the server's
		// reply (which owns the persisted tree) then replaces it.
		function handleCommitRatio(splitId: string, ratio: number) {
			if (parsedTree) {
				const optimistic = setSplitRatio(parsedTree, splitId, ratio);
				if (optimistic !== parsedTree) {
					setNativePaneState((prev) => (prev ? { ...prev, layout: serializeSplitTree(optimistic) } : prev));
				}
			}
			void runPaneAction(taskId, { kind: "setSplitRatio", splitId, ratio }).catch(() => {});
		}

		function closeFocusedPane(paneId: string) {
			void runPaneAction(taskId, { kind: "close", paneId }).catch(() => {});
		}

		function renderNativePane(paneId: string): ReactNode {
			const url = paneUrls.get(paneId);
			const paneInfo = panes.find((p) => p.paneId === paneId);
			const isFocused = paneId === focusPaneId;

			// Pane whose host is gone: show a danger-toned recovery line. Reached both
			// when the coordinator reports it dead and when this viewer could not
			// attach, so every viewer lands on the same state rather than one of them
			// staring at a live-looking canvas.
			if (paneInfo && isExitedPane(paneInfo)) {
				const paneIndex = (paneInfo.index ?? 0) + 1;
				return (
					<div className="h-full w-full flex flex-col items-center justify-center gap-3 bg-raised">
						<span className="text-danger text-sm font-medium">{t("panes.exited")}</span>
						<button
							onClick={() => closeFocusedPane(paneId)}
							className="px-3 py-1.5 rounded text-xs font-medium bg-danger/10 text-danger border border-danger/25 hover:bg-danger/20 transition-colors"
							aria-label={t("panes.exitedClose") + ` (${t("panes.paneLabel", { index: String(paneIndex) })})`}
						>
							{t("panes.exitedClose")}
						</button>
					</div>
				);
			}

			return (
				<div className="h-full w-full flex flex-col overflow-hidden">
					{url ? (
						<TerminalView
							taskOwnsOsc52Clipboard
							key={terminalGeneration}
							ptyUrl={url}
							taskId={taskId}
							projectId={projectId}
							onReady={(handle) => {
								paneHandlesRef.current.set(paneId, handle);
								// Use focused pane's handle for touch composer.
								if (isFocused) setTermHandle(handle);
								if (isFocused) consumePendingFocus(handle);
							}}
							onNativeStatus={makePaneNativeStatusHandler(paneId)}
							native={isNative}
							onSessionLost={() => markPaneGone(paneId)}
							onFocusDirection={(direction) => handleFocusDirection(paneId, direction)}
							onFitMetrics={(metrics) => width.reportFit(paneId, metrics)}
							maxColumns={width.maxColumns}
							touchComposeMode={touchInput && !rawMode}
							onScrolledIntoHistory={scrollSignalFor(paneId)}
						/>
					) : (
						<div className="flex items-center justify-center h-full">
							<div className="flex items-center gap-3">
								<div className="w-2 h-2 rounded-full bg-accent animate-pulse" />
								<span className="text-fg-3 text-sm">{t("terminal.connecting")}</span>
							</div>
						</div>
					)}
				</div>
			);
		}

		const focusedPaneHandle = paneHandlesRef.current.get(focusPaneId ?? "");

		// Narrow: use MobilePaneCarousel (backend-neutral); MobileWindowCarousel not rendered.
		if (narrow) {
			const activePaneUrl = focusPaneId ? paneUrls.get(focusPaneId) : undefined;
			const nativeTerminalArea = activePaneUrl ? (
				<TerminalView
					taskOwnsOsc52Clipboard
					key={`${focusPaneId}:${terminalGeneration}`}
					ptyUrl={activePaneUrl}
					taskId={taskId}
					projectId={projectId}
					onReady={(handle) => {
						if (focusPaneId) paneHandlesRef.current.set(focusPaneId, handle);
						setTermHandle(handle);
						consumePendingFocus(handle);
					}}
					onNativeStatus={focusPaneId ? makePaneNativeStatusHandler(focusPaneId) : undefined}
					native={isNative}
					onSessionLost={focusPaneId ? () => markPaneGone(focusPaneId) : undefined}
					onFocusDirection={focusPaneId ? (direction) => handleFocusDirection(focusPaneId, direction) : undefined}
					touchComposeMode={touchInput && !rawMode}
					onScrolledIntoHistory={focusPaneId ? scrollSignalFor(focusPaneId) : undefined}
				/>
			) : (
				<div className="flex items-center justify-center h-full">
					<div className="flex items-center gap-3">
						<div className="w-2 h-2 rounded-full bg-accent animate-pulse" />
						<span className="text-fg-3 text-sm">{t("terminal.connecting")}</span>
					</div>
				</div>
			);

			return (
				<div ref={terminalRoot} className="relative h-full w-full flex flex-col overflow-hidden">
					{copySheet}
					{!hideInfoPanel && task && project && (
						<div className="contents" data-collapse-on-compose>
							<TaskHeader task={task} project={project} dispatch={dispatch} navigate={navigate} isFullPage />
						</div>
					)}
					{activePaneUrl && focusPaneId && (
						<NativeViewerBar
							role={focusedPaneRole}
							refusedAt={focusedPaneRefusedAt}
							refusedReason={focusedPaneRefusedReason}
							writerAttached={focusedPaneWriterAttached}
							onTakeControl={() => paneHandlesRef.current.get(focusPaneId)?.claimWriter()}
						/>
					)}
					<div className="relative flex-1 min-h-0 flex flex-col overflow-hidden">
						{completionOverlay}
						<MobilePaneCarousel taskId={taskId}>{nativeTerminalArea}</MobilePaneCarousel>
						{scrollToLatestFor(focusPaneId ?? "", focusedPaneHandle)}
					</div>
					{setupFailedNotice}
					{touchInput && focusedPaneHandle && (
						<div className={rawMode ? "hidden" : "contents"}>
							<TerminalComposer handle={focusedPaneHandle} task={task} project={project} dispatch={dispatch} apiRef={composerApiRef} />
						</div>
					)}
					{touchInput && focusedPaneHandle && (
						<ExtraKeyBar
							handle={focusedPaneHandle}
							rawMode={rawMode}
							onToggleRaw={toggleRawMode}
							attachProjectId={projectId}
							attachTaskId={taskId}
							onAttachPaths={(paths) => insertTerminalPaths(paths, focusedPaneHandle, rawMode ? null : composerApiRef.current, t, taskId)}
						/>
					)}
				</div>
			);
		}

		// Wide: absolute-positioned panes from SplitTree rects — stable keys, no remounting on sibling changes.

		return (
			<div ref={terminalRoot} className="relative h-full w-full flex flex-col overflow-hidden">
				{copySheet}
				{!hideInfoPanel && task && project && (
					<div className="contents" data-collapse-on-compose>
						<TaskHeader task={task} project={project} dispatch={dispatch} navigate={navigate} isFullPage />
					</div>
				)}
				{focusPaneId && paneUrls.has(focusPaneId) && (
					<NativeViewerBar
						role={focusedPaneRole}
						refusedAt={focusedPaneRefusedAt}
							refusedReason={focusedPaneRefusedReason}
						writerAttached={focusedPaneWriterAttached}
						onTakeControl={() => paneHandlesRef.current.get(focusPaneId)?.claimWriter()}
					/>
				)}
				<TerminalWidthFrame areaRef={width.areaRef} sheetWidth={width.sheetWidth} onDropFiles={(files) => paneHandlesRef.current.get(zoomedPane ?? focusPaneId ?? "")?.dropFiles(files)}>
					{zoomedPane ? (
						// Zoom mode: render only the focused pane.
						<div className="relative isolate flex-1 min-h-0 overflow-hidden">
							{completionOverlay}
							<div
								key={zoomedPane}
								data-pane-id={zoomedPane}
								data-zoomed="true"
								className="absolute inset-0 border border-accent/60 ring-1 ring-accent/30 overflow-hidden"
								onClick={() => handleFocusPane(zoomedPane)}
							>
								{renderNativePane(zoomedPane)}
							</div>
							<button
								className="absolute top-2 right-2 z-10 px-2 py-1 rounded text-dense font-medium bg-accent/20 text-accent border border-accent/40 hover:bg-accent/30 transition-colors"
								onClick={() => {
									runPaneAction(taskId, { kind: "zoom", mode: "off" })
										.then(setNativePaneState)
										.catch(() => {});
								}}
								aria-label={t("panes.unzoom")}
							>
								{t("panes.unzoom")}
							</button>
						</div>
					) : panes.length > 0 ? (
						// Tiled mode: render all panes by rect.
						<div className="relative isolate flex-1 min-h-0 overflow-hidden">
							{completionOverlay}
							{panes.map((pane) => {
								const rect = rects.get(pane.paneId) ?? { x: 0, y: 0, width: 1, height: 1 };
								const isFocused = pane.paneId === focusPaneId;
								return (
									<div
										key={pane.paneId}
										data-pane-id={pane.paneId}
										data-focused={isFocused ? "true" : "false"}
										className={`absolute overflow-hidden border ${
											isFocused ? "border-accent/60 ring-1 ring-accent/30" : "border-edge"
										}`}
										style={{
											left: `${(rect.x + PANE_GAP / 2) * 100}%`,
											top: `${(rect.y + PANE_GAP / 2) * 100}%`,
											width: `${Math.max(0, rect.width - PANE_GAP) * 100}%`,
											height: `${Math.max(0, rect.height - PANE_GAP) * 100}%`,
										}}
										onClick={() => handleFocusPane(pane.paneId)}
									>
										{renderNativePane(pane.paneId)}
									</div>
								);
							})}
							{parsedTree && panes.length > 1 && (
								<NativePaneDividers
									tree={parsedTree}
									paneIndexById={new Map(panes.map((p) => [p.paneId, (p.index ?? 0) + 1]))}
									onCommitRatio={handleCommitRatio}
								/>
							)}
							<ClosePanePicker taskId={taskId} />
							{scrollToLatestFor(focusPaneId ?? "", focusedPaneHandle)}
						</div>
					) : (
						// No panes yet (loading).
						<div className="flex items-center justify-center flex-1">
							<div className="flex items-center gap-3">
								<div className="w-2 h-2 rounded-full bg-accent animate-pulse" />
								<span className="text-fg-3 text-sm">{t("terminal.connecting")}</span>
							</div>
						</div>
					)}
					{setupFailedNotice}
				</TerminalWidthFrame>
				{touchInput && focusedPaneHandle && (
					<div className={rawMode ? "hidden" : "contents"}>
						<TerminalComposer handle={focusedPaneHandle} task={task} project={project} dispatch={dispatch} apiRef={composerApiRef} />
					</div>
				)}
				{touchInput && focusedPaneHandle && (
					<ExtraKeyBar
						handle={focusedPaneHandle}
						rawMode={rawMode}
						onToggleRaw={toggleRawMode}
						attachProjectId={projectId}
						attachTaskId={taskId}
						onAttachPaths={(paths) => insertTerminalPaths(paths, focusedPaneHandle, rawMode ? null : composerApiRef.current, t, taskId)}
					/>
				)}
			</div>
		);
	}

	// ── Tmux path (unchanged) ──────────────────────────────────────────────────


	const terminalArea = ptyUrl ? (
		<TerminalView
			taskOwnsOsc52Clipboard
			key={terminalGeneration}
			ptyUrl={ptyUrl}
			taskId={taskId}
			projectId={projectId}
			onReady={(handle) => {
				setTermHandle(handle);
				consumePendingFocus(handle);
			}}
			onNativeStatus={handleNativeStatus}
			onSessionUnknown={reregisterTmuxSession}
			onFitMetrics={(metrics) => width.reportFit(TMUX_VIEW, metrics)}
			maxColumns={narrow ? undefined : width.maxColumns}
			touchComposeMode={touchInput && !rawMode}
			onScrolledIntoHistory={scrollSignalFor(TMUX_VIEW)}
		/>
	) : (
		<div className="flex items-center justify-center h-full">
			<div className="flex items-center gap-3">
				<div className="w-2 h-2 rounded-full bg-accent animate-pulse" />
				<span className="text-fg-3 text-sm">{t("terminal.connecting")}</span>
			</div>
		</div>
	);

	// The cached cell width makes the limit known before there is a terminal to widen.
	const widthToggle = ptyUrl && width.toggleable ? <TerminalWidthToggle taskId={taskId} fullWidth={width.fullWidth} /> : null;

	return (
		<div ref={terminalRoot} className="relative h-full w-full flex flex-col overflow-hidden">
			{copySheet}
			{!hideInfoPanel && task && project && (
				<div className="contents" data-collapse-on-compose>
					<TaskHeader task={task} project={project} dispatch={dispatch} navigate={navigate} isFullPage />
				</div>
			)}
			{ptyUrl && (
				<NativeViewerBar
					role={nativeRole}
					refusedAt={refusedAt}
					refusedReason={refusedReason}
					writerAttached={writerAttached}
					onTakeControl={() => termHandle?.claimWriter()}
				/>
			)}
			{narrow && ptyUrl ? (
				// Narrow: a window switcher (outer) wraps the pane carousel (inner).
				<div className="relative flex-1 min-h-0 flex flex-col overflow-hidden">
					{completionOverlay}
					<MobileWindowCarousel taskId={taskId} taskTitle={task ? getTaskTitle(task) : undefined} onSwitch={() => setWindowEpoch((e) => e + 1)} workspaceTabs={workspaceTabs}>
						<MobilePaneCarousel taskId={taskId} refreshKey={workspaceTabs ? activeWindowId : windowEpoch}>{terminalArea}</MobilePaneCarousel>
					</MobileWindowCarousel>
					{scrollToLatestFor(TMUX_VIEW, termHandle)}
					{setupFailedNotice}
				</div>
			) : (
				<>
					{workspaceTabs && toolbarSlot && createPortal(widthToggle, toolbarSlot)}
					<TerminalWindowNav
						taskId={taskId}
						agentWorking={task ? isTaskWorking(task) : false}
						agentWaiting={task ? task.status === "user-questions" && !isTaskAgentless(task) : false}
						taskTitle={task ? getTaskTitle(task) : undefined}
						enabled={!!ptyUrl}
						workspaceTabs={workspaceTabs}
						toolbarEnd={workspaceTabs ? null : widthToggle}
					>
						<TerminalWidthFrame areaRef={width.areaRef} sheetWidth={width.sheetWidth} onDropFiles={(files) => termHandle?.dropFiles(files)}>
							<div className="relative isolate flex-1 min-h-0 overflow-hidden">
								{completionOverlay}
								{terminalArea}
								{ptyUrl && <PaneZoomBadge taskId={taskId} />}
								{ptyUrl && <ClosePanePicker taskId={taskId} />}
								{scrollToLatestFor(TMUX_VIEW, termHandle)}
								{setupFailedNotice}
							</div>
						</TerminalWidthFrame>
					</TerminalWindowNav>
				</>
			)}
			{touchInput && termHandle && (
				<div className={rawMode ? "hidden" : "contents"}>
					<TerminalComposer handle={termHandle} task={task} project={project} dispatch={dispatch} apiRef={composerApiRef} />
				</div>
			)}
			{touchInput && termHandle && (
				<ExtraKeyBar
					handle={termHandle}
					rawMode={rawMode}
					onToggleRaw={toggleRawMode}
					attachProjectId={projectId}
					attachTaskId={taskId}
					onAttachPaths={(paths) => insertTerminalPaths(paths, termHandle, rawMode ? null : composerApiRef.current, t, taskId)}
				/>
			)}
		</div>
	);
}

export default TaskTerminal;
