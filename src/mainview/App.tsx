import AutoHibernateSuggestions from "./components/AutoHibernateSuggestions";
import type { MemoryPressureRelief } from "../shared/auto-hibernate";
import { showRelief } from "./utils/memoryPressureCopy";
import InterfaceOnboarding from "./components/InterfaceOnboarding";
import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { useAppState, AGENTS_SETTINGS_ROUTE, canGoBack, routeTaskId, routeShowsTaskWorkspace, projectIdForRoute, routeSpaceId, routeAfterTaskClosed, routeIsTaskView, taskOpenRoute, getTaskOpenMode, OPEN_SETTINGS_SECTION_EVENT, type OpenSettingsSectionDetail, type NavigateOptions, type Route } from "./state";
import { settingsLocation } from "./settings-registry";
import { isPageReload, leaveBoardUrl, takeBoardUrlProject } from "./board-url";
import { lastProjectForSpace, rememberProjectForSpace } from "./utils/spaceBoardMemory";
import { digitTargets, isDigitTargetOnScreen, mixedEntryId, type MixedEntry } from "./utils/digitOrder";
import { digitCoordinator, hasListedActiveTask } from "./utils/coordinatorFinder";
import { useDigitSpacesFile } from "./mixed-order-store";
import { api, isElectrobun, getRpcConnectionState } from "./rpc";
import { onScreen } from "./renderer-heartbeat";
import { queuedAgentRequests, unsolicitedDialogOnScreen, useUnsolicitedDialogTurn, useViewerHoldsUnsolicitedDialogs } from "./unsolicited-dialog-turn";
import AgentRequestDialogScope from "./components/AgentRequestDialogScope";
import { pageScreen } from "./page-memory-report";
import { ignoreStartupReadFailure, startupRead } from "./startup-read";
import { attentionText, attentionWords } from "./attention-text";
import { setWebNotificationsSuppressed, showWebNotificationOrToast, type WebNotificationDetail } from "./utils/webNotification";
import { useT, useLocale, type TranslationKey } from "./i18n";
import { useStreamerMode } from "./streamer-mode";
import { isProjectSilencedForDisplay, releaseSensitiveProjectWaiters, setSensitiveProjectIds, whenSensitiveProjectsKnown } from "./sensitive-projects";
import { statusKey } from "./i18n/status";
import { columnAgentFailureCopy } from "./utils/columnAgentFailureToast";
import { preparationFailureMessage } from "./utils/preparationFailureMessage";
import { handleMenuAction } from "./menuRouter";
import { trackPageView, trackEvent } from "./analytics";
import type { AgentLaunchChoice, ApprovalRequester, AgentsStoreNotice, AgentLaunchRequest, AppRPCSchema, CliToastMessageKey, BoardCopyFailureReason, GlobalSettings as GlobalSettingsType, Project, RemoteAccessStatus, RemoteNetInterface, LaunchLocationIssue, RequirementCheckResult, RosettaWarningInfo, LiveArtifact, SharedArtifact, SharedImage, Task, TaskDialogSubject, TaskStatus } from "../shared/types";
import { isDev3Variant } from "../shared/dev3-agent";
import { ACTIVE_STATUSES, DEFAULT_COMPLETION_OFFER_STYLE, hasGitWorkflow, orderProjectsForDisplay, getTaskTitle } from "../shared/types";
import type { DeepLinkNav } from "../shared/deep-link";
import { useGlobalShortcut } from "./hooks/useGlobalShortcut";
import { useAgents } from "./hooks/useAgents";
import { useUpdateAnnouncements } from "./hooks/useUpdateAnnouncements";
import { isRemote } from "./utils/platform";
import { isTypingContext } from "./utils/typing-context";
import { installHorizontalWheelBridge } from "./utils/horizontal-wheel";
import { matchesShortcut } from "./keymap";
import { setShortcutOverrides } from "./keymap-store";
import { syncTerminalBidiFromGlobalSettings } from "./terminal-bidi/flag";
import { adjustZoom, applyZoom, mobileDensityForRoute, setMobileDensity, ZOOM_STEP, DEFAULT_ZOOM } from "./zoom";
import { useViewport } from "./hooks/useViewport";
import { useMobileBrowser } from "./hooks/useMobileBrowser";
import { useAndroidBackGuard } from "./hooks/useAndroidBackGuard";
import GlobalHeader from "./components/GlobalHeader";
import QuitDialog from "./components/QuitDialog";
import AppMenuBar from "./components/AppMenuBar";
import GlobalSettings from "./components/GlobalSettings";
import AddProjectModal from "./components/AddProjectModal";
import ImportConversationsModal from "./components/ImportConversationsModal";
import CreateTaskModal from "./components/CreateTaskModal";
import LaunchVariantsModal from "./components/LaunchVariantsModal";
import { LAUNCH_REQUESTED_EVENT, TASK_CLOSED_EVENT, type LaunchRequestedDetail, type TaskClosedDetail } from "./utils/moveTaskToStatus";
import ProjectView from "./components/ProjectView";
import TaskWorkspaceView from "./components/TaskWorkspaceView";
import ProjectTerminal from "./components/ProjectTerminal";
import ProjectSettings from "./components/ProjectSettings";
import RequirementsCheck from "./components/RequirementsCheck";
import AgentLossBanner from "./components/AgentLossBanner";
import GhWarningBanner, { isGhWarningDismissed } from "./components/GhWarningBanner";
import GaugeDemo from "./components/gauges/GaugeDemo";
import { DestinationBody } from "./destination-bodies/DestinationBody";
import ViewportLab from "./components/ViewportLab";
import NativePaneLayoutLab from "./labs/native-pane/NativePaneLayoutLab";
import { setToastSuppressed, taskToastContext, ToastHost, toast, type ToastEntry, type ToastOrigin } from "./toast";
import { automationBlockReason } from "./utils/automationRuns";
import type { AutomationBlock } from "../shared/types/automations";
import { resolveToastOriginFrom } from "./utils/toastOrigin";
import { toastClearanceRef } from "./toast-clearance";
import { setChatAutoCopy } from "./harness/selection-autocopy";
import { setCoordinatorQuestions } from "./harness/topic-store";
import { completionOfferTitle, endAgentAsk, forgetCompletionHandOffUnlessOn, getCompletionOfferStyle, hasCompletionOffer, hasMergeOfferOnScreen, holdMergeOffersForAgentAsk, isCompletionStripMounted, offerCompletion, retainAgentAsks, setCompletionOfferStyle, startCompletionHandOff, takeCompletionReturnRoute } from "./completion-offers";
import CompletionOfferDialogHost from "./components/CompletionOfferDialogHost";
import { AgentBatchRequestHost } from "./components/AgentBatchRequestModal";
import { addBatchRow, type BatchAnswer, type BatchRow } from "./agent-batch-requests";
import type { ApprovalBatch } from "../shared/approval-batch";
import { agentMessageToast, type AgentMessageDetail, type AgentToastEnd } from "./agent-message-toast";
import { closedTaskToast, createClosedTaskBatcher } from "./agent-closed-task-toast";
import type { AgentClosedTaskPayload } from "../shared/agent-closed-task";
import { showStaleAgentPathToast, type StaleAgentPathDetail } from "./stale-agent-path-toast";
import { getPluginsSnapshot, subscribePlugins } from "./plugins/runtime";
import { showExtensionTrustNotice } from "./plugins/trust-notice";
import { showAgentsStoreNoticeToast } from "./agents-store-notice-toast";
import { showUserProfileToast } from "./user-profile-toast";
import type { UserProfileNotice } from "../shared/user-profile";
import { useSpaces } from "./useSpaces";
import { noteTrafficArrival } from "./agent-traffic";
import {
	OPEN_AGENT_TRAFFIC_LOG_EVENT,
	openAgentTrafficLog,
	type OpenAgentTrafficLogDetail,
} from "./agent-traffic-events";
import { getAgentTrafficEnabled, syncAgentTrafficFromGlobalSettings } from "./agent-traffic-flag";
import { useAgentTrafficEnabled } from "./hooks/useAgentTrafficEnabled";
import { isControlHidden, syncHiddenControlsFromGlobalSettings } from "./hidden-controls";
import { syncTaskHeaderLayout } from "./task-header/layout";
import { useIsControlHidden } from "./hooks/useIsControlHidden";
import { syncGlobalSettingsCache } from "./global-settings-cache";
import { DEFAULT_GLOBAL_SETTINGS } from "./components/global-settings/utils";
import StuckPreparationPopover from "./components/StuckPreparationPopover";
import FolderPickerHost from "./components/FolderPickerModal";
import KeyboardShortcutsModal, { type ShortcutsTab } from "./components/KeyboardShortcutsModal";
import UpdatePopoverSimulatorModal from "./components/UpdatePopoverSimulatorModal";
import RemoteAccessDialog from "./components/RemoteAccessDialog";
import RemoteAccessTabs, { loadRemoteAccessTab, type RemoteAccessTab } from "./components/RemoteAccessTabs";
import MeshPanel from "./components/MeshPanel";
import { useMesh } from "./hooks/useMesh";
import RemoteAccessDownNotice from "./components/RemoteAccessDownNotice";
import RemoteAccessLocalOnlyNotice from "./components/RemoteAccessLocalOnlyNotice";
import RemoteSignIn from "./components/RemoteSignIn";
import RemoteAccessExposedPorts from "./components/RemoteAccessExposedPorts";
import { ConfirmHost, confirm, whenConfirmHostMounted } from "./confirm";
import { AttachmentPreviewHost } from "./harness/AttachmentPreview";
import { ExpandedChartHost } from "./harness/inline-charts/ExpandedChart";
import SecretRequestModal from "./components/SecretRequestModal";
import type { SecretRequest } from "../shared/secret-request";
import AgentLaunchRequestModal from "./components/AgentLaunchRequestModal";
import AboutModal from "./components/AboutModal";
import FeatureFlagsModal from "./components/FeatureFlagsModal";
import TerminalPerfOverlay from "./components/TerminalPerfOverlay";
import FilePreviewModal from "./components/FilePreviewModal";
import { OPEN_FILE_PREVIEW_EVENT, type OpenFilePreviewDetail } from "./terminal-path-open";
import RosettaWarningModal from "./components/RosettaWarningModal";
import LaunchLocationGate from "./components/LaunchLocationGate";
import { claimTaskCompletionSound, initTaskSoundPlayback, playTaskSoundFromPush, setTaskCompletionSoundEnabled } from "./task-sounds";
import { offerMergeCompletion } from "./utils/offerMergeCompletion";
import { taskDialogInfoFromSubject } from "./utils/taskDialogInfo";
import { approvalDialogLinks, approvalRequesterVars, maskSilencedRequester } from "./utils/approvalRequester";
import type { ApprovalReason } from "../shared/approval-reason";
import { unsavedWorkWarning } from "./utils/confirmTaskCompletion";
import { createAgentRequestAbort, isAgentRequestResolved } from "./utils/agentRequestAbort";
import { getRecentProjectIds, orderByRecency, recordProjectJump } from "./utils/recentProjects";
import { recordTaskVisit } from "./utils/recentTasks";
import { navKey, recordNavVisit } from "./utils/recentNav";
import type { NavigationGuard } from "./navigation-guard";
import { useTaskSwitcher } from "./hooks/useTaskSwitcher";
import TaskSwitcherOverlay from "./components/TaskSwitcherOverlay";
import GoToPalette, { type GoToMode } from "./components/GoToPalette";
import CommandPaletteModal from "./components/CommandPaletteModal";
import { runCommandSafely, type PaletteCommand } from "./commands/registry";
import { isHarnessTaskIn } from "./commands/public";
import { isBoardMounted, runBoardViewCommand } from "./board-views/view-commands";
import CoordinatorFinderModal from "./components/CoordinatorFinderModal";
import OpenInPickerModal from "./components/OpenInPickerModal";
import TaskImageViewer from "./components/TaskImageViewer";
import type { OpenedFromChat } from "./harness/reply-media";
import TaskPanelInstances from "./task-panels/TaskPanelInstances";
import type { TaskInlineDiffRequest } from "./components/task-inline-diff";
import { handleSidePanelsShortcut } from "./task-panels/side-panels-shortcut";
import { artifactPopupCoversChat, isArtifactViewerShowing, setArtifactPopupPreference, setDev3ArtifactsDocked, showArtifactViewer } from "./task-panels/artifact-panel";
import { ARTIFACT_POPUP_RETRY_MS, artifactPopupMayOpen } from "./artifact-popup-gate";
import { setTerminalFullWidth } from "./terminal-width";
import HintOverlay from "./components/HintOverlay";
import HelpOverlay from "./components/HelpOverlay";
import TourOverlay from "./components/TourOverlay";
import { HELP_ATTRACTOR_DISMISS_EVENT, HELP_LINK_ACTION_EVENT, type HelpLinkAction } from "./help";
import { useFirstStartOpen } from "./components/first-start/open-store";
import { FIRST_TASK_TOUR_ID, TOUR_START_EVENT, startTour, tourById } from "./tour";
import { SANDBOX_FIRST_PROMPT } from "../shared/sandbox-prompts";
import BootstrapScreen, { type BootPhase } from "./components/BootstrapScreen";
import DiagnosticsPanel from "./components/DiagnosticsPanel";
import StatusDock from "./components/StatusDock";
import TerminalImmersiveChrome from "./components/TerminalImmersiveChrome";
import { useRpcStatus } from "./hooks/useDiagnostics";
import { reconnectRpc } from "./rpc";
import { FINISHED_DESCRIPTIONS_EVENT, useWholeTask, type FinishedDescriptions } from "./finished-task-details";
import { DIAGNOSTICS_OPEN_EVENT, RPC_STATUS_EVENT } from "./diagnostics";
import { getAdjacentAliveVariant } from "./utils/variantGroups";
import { isTaskTerminalRoute } from "./utils/terminalFullscreen";
import { restoreFocusAfterViewer } from "./utils/viewer-focus";
import { sharedArrivalNoun, type SharedArrivalKind } from "./utils/sharedArrivalNoun";
import PushEnrollmentInvite from "./components/PushEnrollmentInvite";
import ArtifactFreezeNotice from "./components/ArtifactFreezeNotice";
import RunningPeerNotice from "./components/RunningPeerNotice";
import { setTabCloseGuardEnabled } from "./tab-close-guard";
import { setDesktopAutoFullscreen } from "./fullscreen";

/** Command shown when cloudflared is missing (Cloudflare Tunnel remote access). */
const CLOUDFLARED_INSTALL_CMD = "brew install cloudflared";

/** QR box in the Remote Access modal: 14rem, shrinking on short windows so it stays a scannable share of the height. */
const QR_BOX_SIZE = "w-[min(14rem,26vh)] h-[min(14rem,26vh)]";

/** QR token rotation period; the token's own TTL (`QR_TOKEN_TTL_S`) adds 5s headroom. */
const QR_REFRESH_SECONDS = 60;

/** Whether the Debug → Terminal Performance overlay is showing. */
const TERMINAL_PERF_KEY = "dev3-terminal-perf";

/** Unanswered quit dialog auto-confirms after this long — sessions survive in tmux either way. */

type NavPalette = GoToMode | "command" | "coordinator";

/** The three "Go to" palette modes share one surface (GoToPalette). */
function isGoToMode(p: NavPalette | null): p is GoToMode {
	return p === "project" || p === "task" || p === "combined";
}

type RemoteAccessQRData = {
	qrDataUrl: string;
	accessUrl: string;
	tunnelState: string;
	tunnelBinaryInstalled: boolean;
	/** Which provider serves the public tunnel; absent ⇒ built-in Cloudflare. */
	tunnelProvider?: "cloudflare" | "custom" | "misconfigured";
	/** Why the last main-tunnel start failed (e.g. "command-not-found"). */
	tunnelFailureReason?: string | null;
	interfaces?: RemoteNetInterface[];
	selectedHost?: string;
	/** A permanent access code is configured on the host — the code itself never travels here. */
	staticCodeActive?: boolean;
	/** Bookmarkable link carrying the code in its fragment; copied, never displayed. */
	signInLink?: string | null;
	/** Whether the server behind this modal is actually listening. */
	serverStatus?: RemoteAccessStatus;
};

function isRemoteTunnelActive(tunnelState?: string): boolean {
	return tunnelState === "starting" || tunnelState === "connected";
}

/**
 * Combines the agent-traffic beta flag with its own hidden-controls id
 * (§5.10). A plain function, not a hook — deliberately, so it can be read
 * inside event handlers and other non-render call sites without either flag
 * having to know the other exists (see the coupling this replaced in
 * agent-traffic-flag.ts).
 */
type PublishedArtifact = AppRPCSchema["bun"]["messages"]["cliShowArtifact"];

function windowInFront(): boolean {
	return document.visibilityState === "visible" && document.hasFocus();
}

function isAgentTrafficVisible(): boolean {
	return getAgentTrafficEnabled() && !isControlHidden("agent-traffic");
}

/** Parse a 1–9 project index from a physical digit code (`"Digit3"` → 3), layout-independent. */
function digitFromCode(code: string): number | null {
	const m = /^Digit([1-9])$/.exec(code);
	return m ? Number(m[1]) : null;
}

/** First on-screen search input (board label filter, sidebar search), for the bare `/` shortcut. */
function findVisibleSearchInput(): HTMLElement | null {
	for (const el of document.querySelectorAll<HTMLElement>('[data-search-input="true"]')) {
		const r = el.getBoundingClientRect();
		if (r.width > 0 && r.height > 0) return el;
	}
	return null;
}

// An opaque band touching the top edge makes Safari 26+ extend a solid colour under its
// Liquid Glass status bar instead of blurring the header. Nothing here scrolls: `sticky`
// only satisfies WebKit's fixed/sticky heuristic. It also carries the status-bar inset.
const MOBILE_BROWSER_TOP_BAND = "sticky top-0 z-30 w-full shrink-0 bg-base pt-[env(safe-area-inset-top,0px)]";

/** A queued request with when it reached this page; a refused launch put back keeps it. Renderer-only. */
type QueuedAgentRequest = (AgentLaunchRequest | SecretRequest) & { arrivedAt: number };

/** A launch-kind request as a row of its batch dialog; only a hibernate is accepted there. */
function launchBatchRow(request: AgentLaunchRequest, batch: ApprovalBatch): Omit<BatchRow, "arrivedAt"> {
	return {
		requestId: request.requestId, kind: "launch", batch, taskId: request.taskId, projectId: request.projectId,
		taskTitle: request.taskTitle, subject: request.subject, reason: request.reason, launch: request,
		...(request.requesterTaskId ? { requester: { seq: request.requesterSeq, title: request.requesterTitle, taskId: request.requesterTaskId, ...(request.requesterProjectId ? { projectId: request.requesterProjectId } : {}) } } : {}),
	};
}

function App() {
	const [state, dispatch] = useAppState();
	// Tasks can change while the app is closed: a restored badge of a task that is no longer
	// active (finished, deleted, back in To Do) is dropped once at startup.
	const restoredBells = useRef(state);
	useEffect(() => {
		const restored = restoredBells.current;
		if (restored.bellCounts.size === 0) return;
		let cancelled = false;
		startupRead("tasks behind attention badges", () => api.request.getAllProjectTasks(), { isCancelled: () => cancelled })
			.then((results) => {
				if (cancelled) return;
				dispatch({ type: "reconcileRestoredBells", restored, activeTasks: results.flatMap((result) => result.tasks) });
			})
			.catch(ignoreStartupReadFailure);
		return () => {
			cancelled = true;
		};
	}, [dispatch]);
	const handleToastOverflow = useCallback((entry: ToastEntry) => {
		if (!entry.taskId) return;
		dispatch({ type: "addBell", taskId: entry.taskId, reason: entry.message, force: true });
	}, [dispatch]);
	const t = useT();
	const [locale, setLocale] = useLocale();
	const [terminalImmersive, setTerminalImmersive] = useState(false);
	const harnessTaskIds = useMemo(
		() => new Set([state.currentProjectTasks, ...Object.values(state.taskSnapshots)].flat().filter(isDev3Variant).map((task) => task.id)),
		[state.currentProjectTasks, state.taskSnapshots],
	);
	const harnessTaskIdsRef = useRef(harnessTaskIds);
	harnessTaskIdsRef.current = harnessTaskIds;
	const terminalImmersiveVisible = terminalImmersive && isTaskTerminalRoute(state.route, harnessTaskIds);
	const skipNextTerminalCopyResetRef = useRef(false);
	const skipTerminalCopyReset = terminalImmersiveVisible || skipNextTerminalCopyResetRef.current;
	const setTerminalImmersiveActive = useCallback((active: boolean) => {
		if (active) {
			skipNextTerminalCopyResetRef.current = true;
			setToastSuppressed(true);
			setWebNotificationsSuppressed(true);
			setTerminalImmersive(true);
			void api.request.setTerminalFocus?.({ active: true })?.catch?.(() => { /* best-effort */ });
			return;
		}

		skipNextTerminalCopyResetRef.current = true;
		setTerminalImmersive(false);
		// Release the renderer gate before asking the backend to flush. The backend
		// remains authoritative for agent notifications, while this ordering keeps
		// locally generated toasts from racing the queued push messages.
		setWebNotificationsSuppressed(false);
		setToastSuppressed(false);
		void api.request.setTerminalFocus?.({ active: false })?.catch?.(() => { /* best-effort */ });
	}, []);
	useEffect(() => {
		// Immersive toggling remounts the workspace tree. Clear the one-shot marker
		// after its new tree has rendered so ordinary task navigation still resets a
		// genuinely stale tmux copy-mode session.
		skipNextTerminalCopyResetRef.current = false;
	}, [terminalImmersiveVisible]);

	// A plain mouse has no horizontal axis, so horizontal-only containers (the
	// board above all) were unreachable without a trackpad.
	useEffect(() => installHorizontalWheelBridge(), []);

	useEffect(() => {
		return () => {
			setWebNotificationsSuppressed(false);
			setToastSuppressed(false);
			void api.request.setTerminalFocus?.({ active: false })?.catch?.(() => { /* best-effort */ });
		};
	}, []);

	useViewport(state.route);
	// A phone scales differently per screen: dense inside a task, roomy on the
	// screens the user only browses. No-op on a desktop-width viewport.
	useEffect(() => {
		setMobileDensity(mobileDensityForRoute(state.route));
	}, [state.route]);
	// Android hardware/gesture Back drives in-app navigation in mobile remote
	// mode: close the topmost layer → route back → double-back-to-exit toast.
	// Reads history depth through a ref so the popstate handler stays stable.
	const mobileBrowser = useMobileBrowser();
	const historyIndexRef = useRef(state.historyIndex);
	historyIndexRef.current = state.historyIndex;
	useAndroidBackGuard({
		enabled: mobileBrowser,
		routeBack: () => {
			if (historyIndexRef.current <= 0) return false;
			dispatch({ type: "goBack" });
			return true;
		},
		showExitToast: () => toast.info(t("mobile.backExitToast"), { durationMs: 2_500 }),
	});
	// RPC/WebSocket connection state — drives the bootstrap screen's "Connecting…"
	// phase so a stuck remote/mobile launch tells the user WHERE it's stuck.
	const rpcState = useRpcStatus();
	// In-UI diagnostics viewer (opened from the floating indicator / menu).
	const [showDiagnostics, setShowDiagnostics] = useState(false);

	// Listen for menu actions routed from the bun side. Any menu item that the
	// renderer is responsible for arrives here as `rpc:menuAction` with
	// `{ action: <string> }`. The router in `menuRouter.ts` handles dispatch.
	useEffect(() => {
		function onMenuAction(e: Event) {
			const detail = (e as CustomEvent).detail;
			if (!detail?.action) return;
			handleMenuAction(detail.action, { state, dispatch, setLocale, t }).catch((err) => {
				console.error("[App] handleMenuAction failed", err);
			});
		}
		window.addEventListener("rpc:menuAction", onMenuAction);
		return () => window.removeEventListener("rpc:menuAction", onMenuAction);
	}, [state, dispatch, setLocale]);

	// Unified keyboard-shortcuts overlay (App + Terminal tabs).
	//  - Help > Keyboard Shortcuts / ⌘/      → App tab
	//  - Help/Terminal > Show Tmux Cheat Sheet → Terminal tab
	const [shortcutsModal, setShortcutsModal] = useState<{ open: boolean; tab: ShortcutsTab }>({
		open: false,
		tab: "app",
	});
	// Dev-only update-popover simulator (View → Debug → Update Popover Preview).
	const [updatePreviewOpen, setUpdatePreviewOpen] = useState(false);
	useEffect(() => {
		function onShowTmux() { setShortcutsModal({ open: true, tab: "terminal" }); }
		function onShowKeyboard() { setShortcutsModal({ open: true, tab: "app" }); }
		function onEnterHelpMode() { setHelpMode(true); }
		function onShowUpdatePreview() { setUpdatePreviewOpen(true); }
		window.addEventListener("menu:show-tmux-cheat-sheet", onShowTmux);
		window.addEventListener("menu:show-keyboard-shortcuts", onShowKeyboard);
		window.addEventListener("menu:enter-help-mode", onEnterHelpMode);
		window.addEventListener("menu:show-update-popover-preview", onShowUpdatePreview);
		return () => {
			window.removeEventListener("menu:show-tmux-cheat-sheet", onShowTmux);
			window.removeEventListener("menu:show-keyboard-shortcuts", onShowKeyboard);
			window.removeEventListener("menu:enter-help-mode", onEnterHelpMode);
			window.removeEventListener("menu:show-update-popover-preview", onShowUpdatePreview);
		};
	}, []);

	// Context that drives which menu items apply, derived from the current route.
	// Used both to grey out native-menu items (pushed to bun below) and to build
	// the browser-mode React menu bar (`AppMenuBar`).
	// Read through the hook rather than `globalSettings` (declared further down):
	// the flag also has to reach registries that are not components, so the module
	// mirror is the single source and this just re-renders when it flips.
	const agentTrafficOn = useAgentTrafficEnabled();
	const agentTrafficHidden = useIsControlHidden("agent-traffic");
	const statsNavHidden = useIsControlHidden("stats-nav");
	const menuContext = useMemo(() => {
		const r = state.route;
		const hasProject = r.screen === "project" || r.screen === "task" || r.screen === "project-terminal" || r.screen === "project-settings";
		const hasTask = r.screen === "task" || (r.screen === "project" && Boolean(r.activeTaskId));
		const hasTerminal = r.screen === "task" || r.screen === "project-terminal";
		return {
			hasTask,
			hasProject,
			hasTerminal,
			agentTrafficEnabled: agentTrafficOn && !agentTrafficHidden,
			statsNavHidden,
		};
	}, [state.route, agentTrafficOn, agentTrafficHidden, statsNavHidden]);

	// Push the current MenuContext to the bun side on every route change so the
	// native menu can grey out task / project / terminal items that don't apply.
	useEffect(() => {
		try {
			void api.request.updateMenuContext?.(menuContext)?.catch(() => {});
		} catch {
			// In tests `api.request` is mocked without this method; safe to ignore.
		}
	}, [menuContext]);

	// Quit dialog
	const [showQuitDialog, setShowQuitDialog] = useState(false);
	// Pending agent requests; only the head is ever on screen, and only once the
	// user has stopped typing and clicking (see unsolicited-dialog-turn.ts).
	const [agentRequests, setAgentRequests] = useState<QueuedAgentRequest[]>([]);
	const [confirmBusy, setConfirmBusy] = useState(false);
	const pendingAgentRequest = agentRequests[0];
	// These modals draw below a full-screen viewer, so one already up gives its turn back while
	// a viewer covers it: queued again, its auto-approval is held, and it re-arms when shown.
	const viewerHoldsDialogs = useViewerHoldsUnsolicitedDialogs();
	// A launch waits for the user's pause only so long: its agent blocks on the answer. A secret keeps the full rule.
	// A launch's absolute bound counts from its arrival, not from reaching the head: its CLI has waited since then.
	const agentRequestTurn = useUnsolicitedDialogTurn(viewerHoldsDialogs ? null : pendingAgentRequest?.requestId ?? null, !confirmBusy, false, {
		boundedWait: pendingAgentRequest !== undefined && !("env" in pendingAgentRequest),
		boundFrom: pendingAgentRequest?.arrivedAt,
		justAsked: pendingAgentRequest !== undefined && !("env" in pendingAgentRequest) && !!pendingAgentRequest.job,
	});
	const agentRequestOnScreen = !confirmBusy && agentRequestTurn ? pendingAgentRequest : undefined;
	// Queued but not drawn: while the user's typing is what keeps them off screen,
	// the heartbeat tells the host, which then keeps their auto-approval from firing.
	useEffect(() => {
		queuedAgentRequests.ids = agentRequests.filter((request) => request !== agentRequestOnScreen).map((request) => request.requestId);
	}, [agentRequests, agentRequestOnScreen]);
	useEffect(() => () => { queuedAgentRequests.ids = []; }, []);

	// The bun `before-quit` gate asks us to confirm before the app actually quits
	// (Cmd+Q, menu Quit, dock Quit). We just open the dialog; the real quit
	// happens when the user confirms via `quitApp`.
	useEffect(() => {
		function onShowQuitDialog() {
			api.request.ackQuitDialog().catch((err) => console.warn("[quit] ackQuitDialog failed; the host quits after its timeout", err));
			setShowQuitDialog(true);
		}
		window.addEventListener("rpc:showQuitDialog", onShowQuitDialog);
		return () => window.removeEventListener("rpc:showQuitDialog", onShowQuitDialog);
	}, []);

	// If this window was reopened solely to host the quit dialog (a quit was
	// requested while the app sat window-less in the dock), pull the pending flag
	// on mount and show the dialog. Pulling (rather than the gate pushing) avoids
	// racing this window's not-yet-registered `rpc:showQuitDialog` listener.
	useEffect(() => {
		api.request
			.consumePendingQuitDialog()
			.then((pending) => {
				if (pending) setShowQuitDialog(true);
			})
			.catch(() => {});
	}, []);

	// About dialog (opened from the native menu's "About" item via rpc:showAbout)
	const [aboutVersion, setAboutVersion] = useState<string | null>(null);
	/** The channel baked into the running bundle — what tells a canary install from the release. */
	const [aboutBuildChannel, setAboutBuildChannel] = useState<string | null>(null);
	const [showFeatureFlags, setShowFeatureFlags] = useState(false);
	// Perf work means restarting the app between code changes, so the HUD survives
	// a reload rather than making the user re-open the menu every single time.
	const [showTerminalPerf, setShowTerminalPerf] = useState(
		() => localStorage.getItem(TERMINAL_PERF_KEY) === "1",
	);

	const { updateVersion, updateChangelog, updateAnnouncement } = useUpdateAnnouncements();

	// Remote access QR code modal
	const [remoteQR, setRemoteQR] = useState<RemoteAccessQRData | null>(null);
	const [remoteAccessActive, setRemoteAccessActive] = useState(false);
	const mesh = useMesh();
	const meshRef = useRef(mesh);
	meshRef.current = mesh;
	const [remoteTab, setRemoteTab] = useState<RemoteAccessTab>(loadRemoteAccessTab);
	const onMeshTab = mesh !== null && remoteTab === "mesh";
	/** The window opened on "My machines": the public tunnel starts only once the person turns to "Browser". */
	const tunnelWaitsForTabRef = useRef(false);
	const [tunnelWanted, setTunnelWanted] = useState(false);
	const [tunnelStarting, setTunnelStarting] = useState(false);
	const [cloudflaredCopied, setCloudflaredCopied] = useState(false);
	const [remoteUrlCopyState, setRemoteUrlCopyState] = useState<"idle" | "copying" | "copied">("idle");
	const applyRemoteQR = useCallback((next: RemoteAccessQRData) => {
		setRemoteQR(next);
		setRemoteAccessActive(isRemoteTunnelActive(next.tunnelState));
	}, []);

	// System requirements gate
	const [reqStatus, setReqStatus] = useState<"checking" | "failed" | "passed">("checking");
	const [reqResults, setReqResults] = useState<RequirementCheckResult[]>([]);
	const [reqChecking, setReqChecking] = useState(false);

	// GitHub CLI availability warning
	const [ghWarning, setGhWarning] = useState<{ notInstalled: boolean } | null>(null);
	const [showAddProjectModal, setShowAddProjectModal] = useState(false);
	// Spaces a project created from a space flow should join on creation.
	const [addProjectSpaceIds, setAddProjectSpaceIds] = useState<string[]>([]);
	// Projects waiting for the import dialog. A queue because the local tab adds
	// several folders at once and each gets its own answer. `autoOffer` separates
	// the two ways in: dev3's own one-time offer, which vanishes silently when it
	// has nothing to say, and the user asking, which always answers.
	const [importOfferQueue, setImportOfferQueue] = useState<{ project: Project; autoOffer: boolean }[]>([]);
	const enqueueImportOffer = useCallback((project: Project, autoOffer: boolean) => {
		setImportOfferQueue((q) => (q.some((entry) => entry.project.id === project.id) ? q : [...q, { project, autoOffer }]));
	}, []);
	const [openAddProjectOnDashboard, setOpenAddProjectOnDashboard] = useState(false);
	// The navigation palettes (⇧⌘K, ⇧⌘P, Find coordinator) share one slot: opening one
	// replaces whichever is open, so they can never stack.
	const [navPalette, setNavPalette] = useState<NavPalette | null>(null);
	const closeNavPalette = useCallback((kind: NavPalette) => setNavPalette((open) => (open === kind ? null : open)), []);
	const toggleNavPalette = useCallback((kind: NavPalette) => setNavPalette((open) => (open === kind ? null : kind)), []);
	const { spaces: appSpaces, file: spacesFile } = useSpaces();
	// Cmd/Ctrl+O picker when no app is chosen yet (or the chosen one is gone).
	const [openInPicker, setOpenInPicker] = useState<{ path: string; taskId?: string } | null>(null);
	// Vimium-style task hint navigation overlay (toggled with `f` on the board).
	const [hintMode, setHintMode] = useState(false);
	// Help mode — the "Explain this screen" overlay (bible §5.4). Entered via
	// ⇧⌘/, Help menu, the ⇧⌘P palette, or a HelpCard "Explain this screen" link.
	const [helpMode, setHelpMode] = useState(false);
	const [invitationVisible, setInvitationVisible] = useState(false);
	const firstStartOpen = useFirstStartOpen();
	// The chat dev3 opened by itself for the first job: a callout there would lie over the job's own question.
	const openTaskId = routeTaskId(state.route);
	const onFirstCoordinator = state.currentProjectTasks.some((task) => task.id === openTaskId && task.quietStart);

	// HelpCard navigation links dispatch a window event (no prop drilling from
	// arbitrary HelpSpot hosts) — route them to the owning overlays here.
	useEffect(() => {
		function onHelpLink(e: Event) {
			const action = (e as CustomEvent<HelpLinkAction>).detail;
			if (action === "open-keyboard-shortcuts") setShortcutsModal({ open: true, tab: "app" });
			else if (action === "enter-help-mode") setHelpMode(true);
		}
		window.addEventListener(HELP_LINK_ACTION_EVENT, onHelpLink);
		return () => window.removeEventListener(HELP_LINK_ACTION_EVENT, onHelpLink);
	}, []);
	const [createTaskProjectId, setCreateTaskProjectId] = useState<string | null>(null);
	// Prefill for the Create Task modal when opened from a `dev3://new-task` deep
	// link. Consumed once by CreateTaskModal's initial description; cleared on close.
	const [createTaskInitialText, setCreateTaskInitialText] = useState<string>("");
	const [launchModal, setLaunchModal] = useState<LaunchRequestedDetail | null>(null);
	// Surfaces that only know "move to status" (context menu, native menu) start a
	// To Do card through the same launch modal the board uses.
	useEffect(() => {
		const onLaunchRequested = (e: Event) => {
			setLaunchModal((e as CustomEvent<LaunchRequestedDetail>).detail);
		};
		window.addEventListener(LAUNCH_REQUESTED_EVENT, onLaunchRequested);
		return () => window.removeEventListener(LAUNCH_REQUESTED_EVENT, onLaunchRequested);
	}, []);
	// Lightbox for images an agent surfaced via `dev3 show-image`, bound to a task.
	// `newIds` freezes which images were unread at open time: opening marks them
	// read, so without the snapshot the "these three are new" highlight would
	// vanish on the same tick. It only ever grows while the viewer stays open.
	const [imageViewer, setImageViewer] = useState<{ taskId: string; projectId: string; images: SharedImage[]; index: number; newIds: string[]; from?: OpenedFromChat } | null>(null);
	const imageViewerTrigger = useRef<HTMLElement | null>(null);
	const imageTask = imageViewer ? state.currentProjectTasks.find((candidate) => candidate.id === imageViewer.taskId) : undefined;
	useWholeTask(imageTask);
	const [filePreview, setFilePreview] = useState<OpenFilePreviewDetail | null>(null);
	const markSharedItemsRead = useCallback((
		projectId: string,
		taskId: string,
		kind: "images" | "artifacts",
		items: Array<{ id: string; isUnread?: boolean }>,
	) => {
		const itemIds = items.filter((item) => item.isUnread).map((item) => item.id);
		if (itemIds.length === 0) return;
		void api.request.markTaskSharedItemsRead({ projectId, taskId, kind, itemIds })
			.then((task) => dispatch({ type: "updateTask", task }))
			.catch((error) => console.error("Failed to mark shared items read:", error));
	}, [dispatch]);
	/**
	 * Single entry point for the shared-images lightbox. Marks the batch read,
	 * remembers which ids were new, and — unless the caller picked a specific
	 * image — opens on the FIRST unread one so a batch of three is read in the
	 * order the agent published it. Re-opening while the viewer is already up for
	 * that task keeps the user's position and only widens the highlight.
	 */
	const openImageViewer = useCallback((
		projectId: string,
		taskId: string,
		images: SharedImage[],
		index?: number,
		from?: OpenedFromChat,
	) => {
		const unreadIds = images.filter((image) => image.isUnread).map((image) => image.id);
		const firstUnread = images.findIndex((image) => image.isUnread);
		markSharedItemsRead(projectId, taskId, "images", images);
		setImageViewer((prev) => {
			if (prev?.taskId === taskId) {
				return { ...prev, images, newIds: [...new Set([...prev.newIds, ...unreadIds])] };
			}
			return {
				taskId,
				projectId,
				images,
				index: index ?? (firstUnread >= 0 ? firstUnread : images.length - 1),
				newIds: unreadIds,
				from,
			};
		});
	}, [markSharedItemsRead]);
	const closeImageViewer = useCallback(() => {
		const taskId = imageViewerRef.current?.taskId;
		setImageViewer(null);
		const trigger = imageViewerTrigger.current;
		imageViewerTrigger.current = null;
		// Opened from a picture in a chat: back to it, when the chat still shows it.
		if (trigger?.isConnected) requestAnimationFrame(() => trigger.focus({ preventScroll: true }));
		else if (taskId) restoreFocusAfterViewer(() => routeRef.current, taskId, "image");
	}, []);
	const filePreviewRef = useRef(filePreview);
	filePreviewRef.current = filePreview;
	const closeFilePreview = useCallback(() => {
		const preview = filePreviewRef.current;
		setFilePreview(null);
		if (preview?.taskId && preview.returnFocus !== "opener") restoreFocusAfterViewer(() => routeRef.current, preview.taskId, "file-preview");
	}, []);
	// Live for the app's lifetime: the launch dialog this state feeds outlives
	// every visit to Settings and every provider connect, so a fetch-once
	// snapshot hid presets seeded or renamed after the first New Task modal.
	const agents = useAgents();
	const [globalSettings, setGlobalSettings] = useState<GlobalSettingsType>(DEFAULT_GLOBAL_SETTINGS);
	// The artifact viewer lives in the task dock's artifact panel; it only needs the presentation preferences.
	useEffect(() => {
		setArtifactPopupPreference(globalSettings.openArtifactsInPopup === true);
	}, [globalSettings.openArtifactsInPopup]);
	useEffect(() => {
		setDev3ArtifactsDocked(globalSettings.dockDev3AgentArtifacts === true);
	}, [globalSettings.dockDev3AgentArtifacts]);
	useEffect(() => {
		setTerminalFullWidth(globalSettings.terminalFullWidth === true);
	}, [globalSettings.terminalFullWidth]);
	// Auth failure for browser remote access (expired/invalid session).
	// Seeded from the transport: with a dead session the expired verdict lands
	// BEFORE React mounts (the boot probe on localhost beats the app bootstrap),
	// so waiting for the rpc:authFailed event alone would miss it and leave the
	// user on an eternal "Loading…" spinner.
	const [authFailed, setAuthFailed] = useState(() => getRpcConnectionState() === "auth-failed");
	const [signInLinkCopied, setSignInLinkCopied] = useState(false);

	useEffect(() => {
		function onAuthFailed() { setAuthFailed(true); }
		window.addEventListener("rpc:authFailed", onAuthFailed);
		return () => window.removeEventListener("rpc:authFailed", onAuthFailed);
	}, []);

	// Open the diagnostics viewer on request (floating indicator / menu action).
	useEffect(() => {
		function onOpenDiagnostics() { setShowDiagnostics(true); }
		window.addEventListener(DIAGNOSTICS_OPEN_EVENT, onOpenDiagnostics);
		return () => window.removeEventListener(DIAGNOSTICS_OPEN_EVENT, onOpenDiagnostics);
	}, []);

	useEffect(() => {
		initTaskSoundPlayback();
	}, []);

	// Load the settings this component mirrors into module state (completion
	// sound, shortcut rebinds, terminal BiDi). Without it they stay at the
	// hardcoded defaults until the user opens Settings — which re-enabled the
	// completion sound on every launch for users who had turned it off (#1337).
	// Guarded on by the guided tour: acting on default settings would replay a
	// finished tour on every launch.
	const [settingsLoaded, setSettingsLoaded] = useState(false);
	const settingsLoadedRef = useRef(false);
	const adoptHostSettings = useCallback((next: GlobalSettingsType) => {
		settingsLoadedRef.current = true;
		setGlobalSettings(next);
		setSettingsLoaded(true);
	}, []);
	useEffect(() => {
		let alive = true;
		startupRead("global settings", () => api.request.getGlobalSettings(), { isCancelled: () => !alive })
			.then((next) => { if (alive) adoptHostSettings(next); })
			.catch(ignoreStartupReadFailure);
		return () => { alive = false; };
	}, [adoptHostSettings]);

	// Every save sends the WHOLE object, so it is built from the host's settings —
	// never from the placeholder. Saving the placeholder (a lost load, then the
	// first `?`) overwrote settings.json and flipped the default preset to Fable 5.
	const persistAppSettings = useCallback((update: (prev: GlobalSettingsType) => GlobalSettingsType | null) => {
		const persist = () => setGlobalSettings((prev) => {
			const next = update(prev);
			if (!next) return prev;
			api.request.saveGlobalSettings(next).catch(() => {});
			return next;
		});
		if (settingsLoadedRef.current) {
			persist();
			return;
		}
		startupRead("global settings", () => api.request.getGlobalSettings())
			.then((loaded) => {
				if (!settingsLoadedRef.current) adoptHostSettings(loaded);
				persist();
			})
			.catch(ignoreStartupReadFailure);
	}, [adoptHostSettings]);

	// The header's `?` wears a dismissible callout on the main screens until help
	// mode has been opened once. Recorded here rather than at each entry point, so
	// the shortcut, the menu, the palette, a HelpCard link and the button itself
	// all count as discovery. One-way — never written back to false.
	const markHelpDiscovered = useCallback(() => {
		persistAppSettings((prev) => (prev.helpModeDiscovered ? null : { ...prev, helpModeDiscovered: true }));
	}, [persistAppSettings]);

	useEffect(() => {
		if (helpMode) markHelpDiscovered();
	}, [helpMode, markHelpDiscovered]);


	// ── Guided tours ──
	// Owned here rather than by a screen: a tour walks across the board, two modals
	// and the task screen, so anything mounted per-screen would unmount mid-step.
	const [tour, setTour] = useState<{ id: string; step: number } | null>(null);

	// Only walking to the end counts as done. Waving it off does not: the tour is
	// offered again on an empty sandbox board, which is the one place it belongs,
	// and a user who left because they were curious elsewhere gets it back.
	const finishTour = useCallback((tourId: string, completed: boolean) => {
		setTour(null);
		if (!completed) return;
		persistAppSettings((prev) => (
			prev.completedTours?.includes(tourId)
				? null
				: { ...prev, completedTours: [...(prev.completedTours ?? []), tourId] }
		));
	}, [persistAppSettings]);

	useEffect(() => {
		function onStart(e: Event) {
			const id = (e as CustomEvent<string>).detail;
			if (tourById(id)) setTour({ id, step: 0 });
		}
		window.addEventListener(TOUR_START_EVENT, onStart);
		return () => window.removeEventListener(TOUR_START_EVENT, onStart);
	}, []);

	// Landing on an EMPTY sandbox board starts the walkthrough — again on every
	// visit until it is walked to the end, because that board exists for nothing
	// else and a newcomer who dropped out cannot be expected to know how to ask for
	// it back. After it is finished, help mode's "Walk me through the first task"
	// is the way in. Guards: settings must have loaded, the board must be empty
	// ("your board is empty" is a lie next to a task the user made), and the
	// project must be the sandbox.
	const sandboxRouteProjectId = state.route.screen === "project" ? state.route.projectId : null;
	const currentProjectIsEmpty = state.currentProjectTasks.length === 0;
	const routeProject = state.projects.find((candidate) => candidate.id === sandboxRouteProjectId);
	const onSandboxBoard = !!routeProject?.sandbox;
	useEffect(() => {
		if (!settingsLoaded || tour || !onSandboxBoard || !currentProjectIsEmpty) return;
		if (globalSettings.completedTours?.includes(FIRST_TASK_TOUR_ID)) return;
		startTour(FIRST_TASK_TOUR_ID);
	}, [settingsLoaded, tour, onSandboxBoard, currentProjectIsEmpty, globalSettings.completedTours]);

	const activeTour = tour ? tourById(tour.id) : undefined;
	const activeTourStep = activeTour?.steps[tour?.step ?? 0];

	// A step's declared effect, run when the step opens. The registry stays data;
	// the doing lives here, where the state it touches already is.
	useEffect(() => {
		if (activeTourStep?.effect === "prefill-sandbox-prompt") setCreateTaskInitialText(SANDBOX_FIRST_PROMPT);
	}, [activeTourStep]);

	// Closing the callout counts too: the user has seen the button named, so
	// nagging them again would be the point of the flag missed.
	useEffect(() => {
		function onDismiss() { markHelpDiscovered(); }
		window.addEventListener(HELP_ATTRACTOR_DISMISS_EVENT, onDismiss);
		return () => window.removeEventListener(HELP_ATTRACTOR_DISMISS_EVENT, onDismiss);
	}, [markHelpDiscovered]);

	// Mirror the completion-sound setting into the task-sounds module so the UI
	// can gate its instant client-side playback without a round-trip.
	useEffect(() => {
		setTaskCompletionSoundEnabled(globalSettings.playSoundOnTaskComplete !== false);
	}, [globalSettings.playSoundOnTaskComplete]);

	// Mirror user shortcut rebinds into the keymap store — the keydown dispatcher
	// reads it synchronously, so it cannot go through React state.
	useEffect(() => {
		setShortcutOverrides(globalSettings.keyboardShortcuts);
	}, [globalSettings.keyboardShortcuts]);

	const checkRequirements = useCallback(async () => {
		setReqChecking(true);
		try {
			const results = await api.request.checkSystemRequirements();
			const allOk = results.every((r) => r.installed || r.optional);
			setReqResults(results);
			setReqStatus(allOk ? "passed" : "failed");
		} catch (err) {
			console.error("Failed to check system requirements:", err);
			// If we can't check, assume OK to avoid blocking the app
			setReqStatus("passed");
		}
		setReqChecking(false);
	}, []);

	// Refresh results without dismissing the screen (used after Set path)
	const refreshResults = useCallback(async () => {
		try {
			const results = await api.request.checkSystemRequirements();
			setReqResults(results);
		} catch (err) {
			console.error("Failed to refresh requirements:", err);
		}
	}, []);

	useEffect(() => {
		checkRequirements();
	}, [checkRequirements]);

	// Rosetta warning: an Intel (x64) build running translated on Apple Silicon.
	// Shown once per launch while the condition persists — it clears itself
	// after the user reinstalls the native arm64 build.
	const [rosettaWarning, setRosettaWarning] = useState<RosettaWarningInfo>(null);
	useEffect(() => {
		api.request
			.getRosettaWarning()
			.then(setRosettaWarning)
			.catch((err) => console.error("Failed to check Rosetta status:", err));
	}, []);

	// macOS: running from a DMG / translocated / read-only copy that can never update.
	// Blocking by design; a remote browser never sees it (the desktop owner has to act).
	const [launchLocationIssue, setLaunchLocationIssue] = useState<LaunchLocationIssue>(null);
	useEffect(() => {
		if (isRemote()) return;
		api.request
			.getLaunchLocationIssue()
			.then(setLaunchLocationIssue)
			.catch((err) => console.error("Failed to check the launch location:", err));
	}, []);

	// Navigation guard for unsaved-changes prompts (e.g. ProjectSettings, diff viewer)
	const navigationGuardRef = useRef<NavigationGuard | null>(null);
	const [pendingNavigation, setPendingNavigation] = useState<{ route: Route; options?: NavigateOptions } | null>(null);

	// Completion dialogs this window already has on screen, so the push and the
	// on-connect replay of the same request cannot stack two confirms.
	const completionDialogsShowingRef = useRef<Set<string>>(new Set());
	const cancellationDialogsShowingRef = useRef<Set<string>>(new Set());

	// Latest route mirror — async event handlers read this to make routing decisions
	// without re-subscribing every navigation.
	const routeRef = useRef<Route>(state.route);
	useEffect(() => {
		routeRef.current = state.route;
		forgetCompletionHandOffUnlessOn(routeTaskId(state.route));
	}, [state.route]);

	// On the task, an offer waits on its task's strip. Where no strip is on screen
	// (another task, the board, immersive fullscreen) the bell and a toast carry it.
	// The Dialog style is the modal alone, as before the setting: no bell, no toast.
	// The toast carries its own source line and click: the resolver only knows the open project's tasks.
	// Returns the bell's withdrawal, for once the offer settles - possibly on another client.
	const announceCompletionOffer = (offer: {
		taskId: string; projectId: string; taskTitle?: string; subject?: TaskDialogSubject; reason: string;
	}): (() => void) => {
		const { taskId, projectId, taskTitle, subject, reason } = offer;
		// A sensitive project on camera gets neither, like every other toast and bell here.
		if (getCompletionOfferStyle() !== "inline" || isProjectSilencedForDisplay(projectId)) return () => {};
		dispatch({ type: "addBell", taskId, reason, source: "offer" });
		const withdrawBell = () => dispatch({ type: "removeBellReason", taskId, reason });
		if (isCompletionStripMounted(taskId)) return withdrawBell;
		const context = subject ? [`#${subject.seqLabel}`, subject.projectName, taskTitle].filter(Boolean).join(" · ") : taskTitle;
		// The toast asks the bar's own question, so the two never read as different asks.
		toast.info(reason, { background: true, taskId, skipOverflowBell: true, context, onClick: () => openTaskFromNotification(taskId, projectId) });
		return withdrawBell;
	};

	// Drive document.title from the current route so the browser tab shows the
	// project/task name — the only orientation cue in remote (browser) mode. The
	// same context also goes to the host, which titles this window natively (the
	// only way to tell several windows apart in Mission Control / Window menu).
	// Streamer mode locks every project the user flagged `sensitive`: it cannot be
	// entered, so a stray click during a recording cannot expose it.
	const streamerModeOn = useStreamerMode();
	const isRouteLocked = useCallback(
		(route: Route) => {
			if (!streamerModeOn) return false;
			const projectId = projectIdForRoute(route);
			if (!projectId) return false;
			return Boolean(state.projects.find((p) => p.id === projectId)?.sensitive);
		},
		[streamerModeOn, state.projects],
	);

	// The base title (version string) from main.tsx is captured once on first run
	// and preserved as the suffix; only the context prefix changes per route.
	const baseTitleRef = useRef("");
	useEffect(() => {
		const { route } = state;
		if (!baseTitleRef.current) baseTitleRef.current = document.title;
		const base = baseTitleRef.current || "dev-3.0";
		let context: string | null = null;
		// A tab title cannot be blurred (CSS reaches the document, not the chrome),
		// so a sensitive project's context is replaced rather than masked.
		const locked = isRouteLocked(route);
		if (locked) {
			context = t("streamer.privateTitle");
		} else if (route.screen === "project" || route.screen === "project-terminal" || route.screen === "project-settings") {
			const project = state.projects.find((p) => p.id === route.projectId);
			if (project) context = project.name;
		} else if (route.screen === "task") {
			const task = state.currentProjectTasks.find((task) => task.id === route.taskId);
			if (task) context = getTaskTitle(task);
		}
		document.title = context ? `${context} · ${base}` : base;
		void api.request.setWindowTitleContext?.({ context })?.catch?.(() => { /* best-effort */ });
	}, [state.route, state.currentProjectTasks, state.projects, isRouteLocked, t]);

	// Route persistence is enabled only after the initial restore attempt has
	// run (see the projects-load effect). Without this gate, the bootstrap
	// dashboard render would immediately overwrite the persisted last route
	// before we get a chance to read it back.
	const routePersistEnabledRef = useRef(false);

	// Persist the current route (debounced) so the app reopens on the same
	// surface after any restart — quit, reboot, or auto-update — mirroring the
	// window position restore. Read back once at launch by the projects-load
	// effect below.
	useEffect(() => {
		if (!routePersistEnabledRef.current) return;
		const route = state.route;
		const id = setTimeout(() => {
			api.request.saveLastRoute({ route: JSON.stringify(route) }).catch(() => {
				// Best-effort persistence — a failed write just means the next
				// launch falls back to the previous saved route (or dashboard).
			});
		}, 400);
		return () => clearTimeout(id);
	}, [state.route]);

	// Close the task-hint overlay on any navigation so it never lingers with
	// detached card references (e.g. after a hint commits or an async route change).
	useEffect(() => {
		setHintMode(false);
	}, [state.route]);

	// Record a task VISIT for the "Go to" palette's recency the moment the route
	// lands on a task — any way it got there (a card, the switcher, a deep link,
	// back/forward, restore). This is why a task floats to the top on being VIEWED,
	// not only when picked from the palette (the persisted mirror of `taskMru`).
	useEffect(() => {
		const taskId = routeTaskId(state.route);
		if (taskId) {
			recordTaskVisit(taskId);
			// A task view records the TASK on the unified timeline (its project row
			// stays separate), so Combined mode can interleave the two by visit time.
			recordNavVisit(navKey("task", taskId));
		} else {
			const projectId = projectIdForRoute(state.route);
			if (projectId) recordNavVisit(navKey("project", projectId));
		}
	}, [state.route]);

	// Single chokepoint for committing a navigation. Records a project "jump"
	// for the Cmd+Shift+K recency list whenever the destination route lands on a
	// project, so every entry point (Dashboard click, Cmd+1..9, Cmd+Shift+1..9,
	// the palette, the `g`-prefix go-to, terminal toggles, future ones…) is
	// covered automatically — they all funnel through here.
	const commitNavigation = useCallback(
		(route: Route, options?: NavigateOptions) => {
			const projectId = projectIdForRoute(route);
			if (projectId) recordProjectJump(projectId);
			dispatch({ type: "navigate", route, inheritSpace: options?.inheritSpace, replace: options?.replace });
		},
		[dispatch],
	);
	const navigate = useCallback(
		(route: Route, options?: NavigateOptions) => {
			// One guard for every entry point into a sensitive project (card, Cmd+1..9,
			// Cmd+Shift+K, palette, deep link, notification click, hint overlay). Checked
			// before the dirty-form guard: a refused route must not prompt to save.
			if (isRouteLocked(route)) {
				toast.info(t("streamer.projectLocked"), { projectId: projectIdForRoute(route) ?? undefined });
				return;
			}
			if (navigationGuardRef.current?.isDirty()) {
				setPendingNavigation({ route, options });
				return;
			}
			commitNavigation(route, options);
		},
		[commitNavigation, isRouteLocked, t],
	);

	const toggleTerminalImmersive = useCallback(() => {
		if (!isTaskTerminalRoute(routeRef.current, harnessTaskIdsRef.current)) return;
		setTerminalImmersiveActive(!terminalImmersive);
	}, [setTerminalImmersiveActive, terminalImmersive]);

	// Shared click-to-open path for every task notification surface. Exiting the
	// ephemeral terminal view happens before applying the user's normal open mode.
	// `archived` means the caller already knows the task is not active (completed,
	// cancelled, todo): those have no terminal, so they land on their project's
	// Kanban with the board's detail modal open — the same surface the card opens.
	const openTaskFromNotification = useCallback(
		(taskId: string, projectId: string, opts?: { archived?: boolean }) => {
			setTerminalImmersiveActive(false);
			if (!taskId || !projectId) return;
			navigate(taskOpenRoute(taskId, projectId, getTaskOpenMode(), opts?.archived === true));
		},
		[navigate, setTerminalImmersiveActive],
	);

	const projectsRef = useRef(state.projects);
	projectsRef.current = state.projects;
	const taskSnapshotsRef = useRef(state.taskSnapshots);
	taskSnapshotsRef.current = state.taskSnapshots;

	// A task panel's file row opens the inline diff of the task on screen.
	const openPanelDiff = useCallback((request: TaskInlineDiffRequest) => dispatch({ type: "openTaskDiff", request }), [dispatch]);

	// A completion dialog's title hands its ask to the task's bar; remember the task the user left.
	const openTaskFromCompletionAsk = useCallback((taskId: string, projectId: string) => {
		const fromTaskId = routeTaskId(routeRef.current);
		startCompletionHandOff(taskId, fromTaskId && fromTaskId !== taskId ? routeRef.current : null);
		openTaskFromNotification(taskId, projectId);
	}, [openTaskFromNotification]);

	/**
	 * Where to go once the user completed `taskId` while viewing it: back to the task
	 * they left for it through a completion dialog, else their configured home.
	 */
	const routeAfterCompletedHere = useCallback((taskId: string): Route | null => {
		const home = routeAfterTaskClosed(routeRef.current, taskId, getTaskOpenMode());
		if (!home) return null;
		const back = takeCompletionReturnRoute(taskId, (id, projectId) => {
			const task = taskSnapshotsRef.current[projectId]?.find((candidate) => candidate.id === id);
			return !!task && ACTIVE_STATUSES.includes(task.status) && task.runtimeState?.runtime !== "tearing-down";
		});
		return back ?? home;
	}, []);

	// Every `moveTaskToStatus` close is announced here, so no surface has to navigate itself.
	useEffect(() => {
		const onTaskClosed = (e: Event) => {
			const { taskId } = (e as CustomEvent<TaskClosedDetail>).detail;
			const dest = routeAfterTaskClosed(routeRef.current, taskId, getTaskOpenMode());
			if (dest) navigate(dest);
		};
		window.addEventListener(TASK_CLOSED_EVENT, onTaskClosed);
		return () => window.removeEventListener(TASK_CLOSED_EVENT, onTaskClosed);
	}, [navigate]);

	/** True when finishing this task keeps its folder: it has no worktree of its own to destroy. */
	const keepsTaskFolder = useCallback((projectId: string | undefined, subject: TaskDialogSubject | undefined) => {
		if (subject?.keepsFolder !== undefined) return subject.keepsFolder;
		const project = projectId ? projectsRef.current.find((p) => p.id === projectId) : undefined;
		return !!project && !hasGitWorkflow(project);
	}, []);

	// The task a toast points at, looked up at click time (the toast can outlive it):
	// gone says so, finished or tearing down opens its board card. Never wakes it.
	const openToastTask = useCallback(
		async (end: AgentToastEnd, opts?: { asCard?: boolean }) => {
			const gone = () =>
				toast.info(end.seq ? t("toast.agent.taskGone", { seq: end.seq }) : t("toast.agent.taskGoneUnnumbered"), {
					context: [end.seq ? `#${end.seq}` : "", end.title].filter(Boolean).join(" "),
				});
			if (!projectsRef.current.some((p) => p.id === end.projectId)) {
				gone();
				return;
			}
			let tasks: Task[] | undefined;
			try {
				tasks = await api.request.getTasks({ projectId: end.projectId });
			} catch {
				tasks = undefined;
			}
			// No answer is not an answer: navigate as before rather than call it gone.
			const task = Array.isArray(tasks) ? tasks.find((candidate) => candidate.id === end.taskId) : undefined;
			if (Array.isArray(tasks) && !task) {
				gone();
				return;
			}
			// A task still tearing down keeps an active status but has no workspace to open.
			const archived = opts?.asCard
				|| (task ? !ACTIVE_STATUSES.includes(task.status) || task.runtimeState?.runtime === "tearing-down" : false);
			openTaskFromNotification(end.taskId, end.projectId, { archived });
		},
		[openTaskFromNotification, t],
	);


	useEffect(() => {
		if (terminalImmersive && !isTaskTerminalRoute(state.route, harnessTaskIds)) {
			setTerminalImmersiveActive(false);
		}
	}, [state.route, harnessTaskIds, setTerminalImmersiveActive, terminalImmersive]);

	// Deep-link into a Global Settings section (e.g. clicking a proxy-gated
	// preset in the launch picker dispatches this). Kept as a window event so no
	// surface needs a navigate prop threaded through it.
	useEffect(() => {
		function onOpenSettingsSection(e: Event) {
			const detail = (e as CustomEvent<OpenSettingsSectionDetail>).detail;
			if (typeof detail === "string") {
				navigate({ screen: "settings", section: detail });
				return;
			}
			navigate({
				screen: "settings",
				section: detail.section,
				agent: detail.agent,
				anchor: detail.anchor,
				preset: detail.preset,
			});
		}
		window.addEventListener(OPEN_SETTINGS_SECTION_EVENT, onOpenSettingsSection);
		return () => window.removeEventListener(OPEN_SETTINGS_SECTION_EVENT, onOpenSettingsSection);
	}, [navigate]);

	// Switch to a project, preserving the current view shape the same way Cmd+1..9
	// does: in a task view with split open-mode, land in the target's task view
	// (no task selected); otherwise land on its Kanban board. Shared by the
	// Cmd+1..9 index shortcuts and the Cmd+Shift+K quick-switch palette.
	const navigateToProject = useCallback(
		(projectId: string, spaceId?: string) => {
			const route = state.route;
			const taskOpenMode = getTaskOpenMode();
			const inTaskView = routeIsTaskView(route);
			navigate(
				inTaskView && taskOpenMode === "split"
					? { screen: "project", projectId, ...(spaceId ? { spaceId } : {}), taskView: true }
					: { screen: "project", projectId, ...(spaceId ? { spaceId } : {}) },
				{ inheritSpace: false },
			);
		},
		[navigate, state.route],
	);

	// A call site only names where a toast came from; the source line and the default
	// click are composed centrally. An app area is localized by the host itself.
	const currentProjectTasks = state.currentProjectTasks;
	const projects = state.projects;
	const resolveToastOrigin = useCallback(
		(origin: ToastOrigin) => resolveToastOriginFrom(origin, currentProjectTasks, projects, {
			task: openTaskFromNotification,
			taskElsewhere: (taskId, projectId) => void openToastTask({ taskId, projectId, seq: "" }),
			project: navigateToProject,
		}),
		[currentProjectTasks, projects, openTaskFromNotification, openToastTask, navigateToProject],
	);

	const isToastTaskInView = useCallback((taskId: string) => routeShowsTaskWorkspace(routeRef.current, taskId), []);

	// Route an inbound `dev3://…` deep link (resolved by the backend) to the right
	// surface: jump to a task, open a project board, or open the Create Task modal
	// on a project prefilled with text. Reuses the same navigation the toast click
	// and Cmd+1..9 paths use.
	const handleDeepLink = useCallback(
		(nav: DeepLinkNav) => {
			if (nav.kind === "task") {
				openTaskFromNotification(nav.taskId, nav.projectId, { archived: nav.archived });
			} else if (nav.kind === "project") {
				navigateToProject(nav.projectId);
			} else if (nav.kind === "space") {
				// The backend already picked a member project that exists here, so this
				// never has to re-resolve; a dead space never reaches the renderer.
				navigate({ screen: "project", projectId: nav.projectId, spaceId: nav.spaceId });
			} else {
				navigateToProject(nav.projectId);
				setCreateTaskInitialText(nav.text);
				setCreateTaskProjectId(nav.projectId);
			}
		},
		[navigate, navigateToProject, openTaskFromNotification],
	);

	const cycleVariant = useCallback((direction: -1 | 1): boolean => {
		const taskId = routeTaskId(state.route);
		const projectId = projectIdForRoute(state.route);
		if (!taskId || !projectId) return false;
		const currentTask = state.currentProjectTasks.find((candidate) => candidate.id === taskId);
		if (!currentTask?.groupId) return false;
		const variants = state.currentProjectTasks.filter(
			(candidate) => candidate.projectId === projectId && candidate.groupId === currentTask.groupId,
		);
		const next = getAdjacentAliveVariant(variants, currentTask.id, direction);
		if (!next) return false;
		navigate(state.route.screen === "task"
			? { screen: "task", projectId, taskId: next.id }
			: { screen: "project", projectId, activeTaskId: next.id });
		return true;
	}, [navigate, state.currentProjectTasks, state.route]);

	// Quick shell (⇧⌘`): spawn a fresh scratch op in the built-in Operations board
	// and jump to it. The backend launches it with the default agent + config.
	// Honor the `dev3-task-open-mode` preference like every other task-open path
	// (card click, notification, toast) — default "split" lands on the Operations
	// board with the task's workspace beside it (matching what the user sees when
	// they open the same task from the board), NOT a bare fullscreen terminal.
	const openingQuickShell = useRef(false);
	const openQuickShell = useCallback(async () => {
		if (openingQuickShell.current) return;
		openingQuickShell.current = true;
		try {
			const task = await api.request.openQuickShell({});
			const openMode = getTaskOpenMode();
			if (openMode === "fullscreen") {
				navigate({ screen: "task", projectId: task.projectId, taskId: task.id });
			} else {
				navigate({ screen: "project", projectId: task.projectId, activeTaskId: task.id });
			}
		} catch (err) {
			toast.error(String(err), { source: "dashboard" });
		} finally {
			openingQuickShell.current = false;
		}
	}, [navigate]);

	useEffect(() => {
		function onOpenQuickShell() { void openQuickShell(); }
		window.addEventListener("menu:open-quick-shell", onOpenQuickShell);
		return () => window.removeEventListener("menu:open-quick-shell", onOpenQuickShell);
	}, [openQuickShell]);

	// Cmd/Ctrl+O — always open the "Open in…" picker for the active task's worktree,
	// or the current project when no task is active. The picker lists the installed
	// apps and opens the chosen one (see OpenInPickerModal).
	const openInCurrent = useCallback(() => {
		const taskId = routeTaskId(state.route);
		const activeTask = taskId ? state.currentProjectTasks.find((task) => task.id === taskId) : null;
		const projectId = projectIdForRoute(state.route);
		const project = projectId ? state.projects.find((p) => p.id === projectId) : null;
		const path = activeTask?.worktreePath || project?.path || null;
		if (!path) return;
		setOpenInPicker({ path, taskId: activeTask?.id });
	}, [state.route, state.currentProjectTasks, state.projects]);

	// `g`-prefix "go to" sequence (Linear/GitHub style), kept in refs so the
	// global keydown handler stays pure. Tiny state machine:
	//   g          → arm "verb": expect d/p/t/s, or a 1–9 digit (= project N, keep view)
	//   g p / g t  → arm "index": expect an optional 1–9 digit (= project N board/tasks);
	//                on timeout or a non-digit, fall back to the CURRENT project
	//   g d / g s  → dashboard / settings (immediate)
	const goToModeRef = useRef<null | { stage: "verb" } | { stage: "index"; view: "project" | "task" }>(null);
	const goToTimerRef = useRef<number | null>(null);
	const clearGoTo = useCallback(() => {
		goToModeRef.current = null;
		if (goToTimerRef.current !== null) {
			window.clearTimeout(goToTimerRef.current);
			goToTimerRef.current = null;
		}
	}, []);
	const goToProjectView = useCallback(
		(projectId: string, view: "project" | "task", spaceId?: string) =>
			navigate(
				{ screen: "project", projectId, ...(spaceId ? { spaceId } : {}), ...(view === "task" ? { taskView: true } : {}) },
				{ inheritSpace: false },
			),
		[navigate],
	);
	// ⌘1..9, ⇧⌘1..9 and `g` + digit share this list; a space target opens its board
	// anchored on the member last used there, else the first one.
	const followSpaces = globalSettings.digitsFollowSpaces === true;
	const digitSpacesFile = useDigitSpacesFile(spacesFile);
	const digitTargetList = useMemo(
		() => digitTargets(state.projects, digitSpacesFile, followSpaces),
		[state.projects, digitSpacesFile, followSpaces],
	);
	const digitTargetBoard = useCallback((target: MixedEntry): { projectId: string; spaceId?: string } => {
		if (target.kind === "project") return { projectId: target.project.id };
		const remembered = lastProjectForSpace(target.space.id);
		const anchor = target.projects.find((p) => p.id === remembered) ?? target.projects[0];
		return { projectId: anchor.id, spaceId: target.space.id };
	}, []);
	const goToCurrentProject = useCallback(
		(view: "project" | "task") => {
			const projectId = "projectId" in state.route ? state.route.projectId : state.projects.find((p) => !p.deleted)?.id;
			if (!projectId) return navigate({ screen: "dashboard" });
			// Changing the view of the board on screen keeps its space.
			goToProjectView(projectId, view, routeSpaceId(state.route) ?? undefined);
		},
		[navigate, state.route, state.projects, goToProjectView],
	);
	// From a task view (Active Tasks or a full-page task) the digit opens the target's
	// most recent coordinator; with none, or when it is the task already open, it keeps the
	// view, and a target with no listed active task lands on its board. A lookup is dropped once a
	// later digit press or any navigation since the press has overtaken it.
	const digitJumpRef = useRef(0);
	const goToProjectBoardIndex = useCallback(
		(target: MixedEntry, view: "project" | "task" | "preserve") => {
			if (view === "preserve" && isDigitTargetOnScreen(target, state.route)) return;
			const { projectId, spaceId } = digitTargetBoard(target);
			if (view === "preserve") navigateToProject(projectId, spaceId);
			else goToProjectView(projectId, view, spaceId);
		},
		[digitTargetBoard, navigateToProject, goToProjectView, state.route],
	);
	const goToProjectIndex = useCallback(
		(n: number, view: "project" | "task" | "preserve") => {
			const target = digitTargetList[n - 1];
			if (!target) return; // out of range — no-op
			const token = ++digitJumpRef.current;
			const pressedRoute = state.route;
			if (view !== "preserve" || !routeIsTaskView(pressedRoute)) return goToProjectBoardIndex(target, view);
			const projectIds = target.kind === "project" ? [target.project.id] : target.projects.map((p) => p.id);
			const currentTaskId = routeTaskId(pressedRoute);
			const mru = state.taskMru;
			const loadActiveTasks = async (): Promise<Task[] | null> => {
				try {
					return (await api.request.getAllProjectTasks()).flatMap((r) => r.tasks);
				} catch {
					return null; // unreadable boards: keep the view, as before the lookup existed
				}
			};
			void loadActiveTasks().then((tasks) => {
				if (token !== digitJumpRef.current || routeRef.current !== pressedRoute) return;
				if (!tasks) return goToProjectBoardIndex(target, view);
				const coordinator = digitCoordinator(tasks, projectIds, currentTaskId, mru);
				if (!coordinator || coordinator.id === currentTaskId) {
					// Nothing the task view would list on the target: show its board instead.
					const hasSomethingToPick = hasListedActiveTask(tasks, projectIds) || isDigitTargetOnScreen(target, pressedRoute);
					const landingView = hasSomethingToPick ? view : "project";
					return goToProjectBoardIndex(target, landingView);
				}
				const route = taskOpenRoute(coordinator.id, coordinator.projectId, getTaskOpenMode(), false);
				const spaceId = target.kind === "space" ? target.space.id : undefined;
				navigate(spaceId && (route.screen === "task" || route.screen === "project") ? { ...route, spaceId } : route, { inheritSpace: false });
			});
		},
		[digitTargetList, goToProjectBoardIndex, navigate, state.route, state.taskMru],
	);
	const armGoToVerb = useCallback(() => {
		goToModeRef.current = { stage: "verb" };
		if (goToTimerRef.current !== null) window.clearTimeout(goToTimerRef.current);
		goToTimerRef.current = window.setTimeout(clearGoTo, 1500);
	}, [clearGoTo]);
	const armGoToIndex = useCallback(
		(view: "project" | "task") => {
			goToModeRef.current = { stage: "index", view };
			if (goToTimerRef.current !== null) window.clearTimeout(goToTimerRef.current);
			// No digit within the window → land on the current project in that view.
			goToTimerRef.current = window.setTimeout(() => {
				goToModeRef.current = null;
				goToTimerRef.current = null;
				goToCurrentProject(view);
			}, 1000);
		},
		[goToCurrentProject],
	);

	// `v`-prefix board-view sequence: `v 1..9` picks the Nth view, `v v` the previous
	// one. Armed only while a board is on screen, so a stray `v` elsewhere stays inert.
	const viewChordRef = useRef(false);
	const viewChordTimerRef = useRef<number | null>(null);
	const clearViewChord = useCallback(() => {
		viewChordRef.current = false;
		if (viewChordTimerRef.current !== null) {
			window.clearTimeout(viewChordTimerRef.current);
			viewChordTimerRef.current = null;
		}
	}, []);
	const armViewChord = useCallback(() => {
		viewChordRef.current = true;
		if (viewChordTimerRef.current !== null) window.clearTimeout(viewChordTimerRef.current);
		viewChordTimerRef.current = window.setTimeout(clearViewChord, 1500);
	}, [clearViewChord]);

	// Option+Tab (project) / Option+Shift+Tab (global) task switcher.
	const switcher = useTaskSwitcher({
		projectTasks: state.currentProjectTasks,
		currentProjectId: "projectId" in state.route ? state.route.projectId : null,
		currentTaskId: routeTaskId(state.route),
		mru: state.taskMru,
		navigate,
		disabled: hintMode,
	});
	const switcherProjectById = useMemo(() => {
		const map = new Map<string, Project>();
		for (const p of state.projects) map.set(p.id, p);
		return map;
	}, [state.projects]);

	// Quick-switch (Cmd+Shift+K) data, recomputed each time the palette opens so the
	// recency ordering reflects the latest jumps. Rows are MRU-first (then board
	// order); the ⌘N badge stays keyed to the stable board index.
	const quickSwitch = useMemo(() => {
		const boardProjects = state.projects.filter((p) => !p.deleted);
		// The ⌘N badges come from the same list the digit handlers walk, or a badge
		// would disagree with its shortcut. Spaces carry a badge too (mixed mode).
		const shortcutIndexById: Record<string, number> = {};
		digitTargetList.forEach((target, i) => {
			if (target) shortcutIndexById[mixedEntryId(target)] = i;
		});
		// Pin the builtin Operations board first (consistent with the dashboard,
		// header switcher, and sidebar), then recency, then board order. Any "Go to"
		// mode (project/task/combined) gets the recency ordering.
		const ordered = orderProjectsForDisplay(
			isGoToMode(navPalette) ? orderByRecency(boardProjects, getRecentProjectIds()) : boardProjects,
		);
		return { projects: ordered, shortcutIndexById };
	}, [state.projects, navPalette, digitTargetList]);

	const getProjectIdForRoute = useCallback((route: Route): string | null => projectIdForRoute(route), []);

	const openCreateTaskModal = useCallback(() => {
		const projectId = getProjectIdForRoute(state.route);
		if (!projectId) return false;
		if (document.querySelector('[data-create-task-modal="true"]')) return false;
		// On a space board the anchor project is an accident of how the user got
		// here, so the field starts on the project they last created in on THIS
		// board — and falls back to the anchor when that project has left.
		const spaceId = routeSpaceId(state.route);
		const remembered = spaceId ? lastProjectForSpace(spaceId) : null;
		const start = remembered && state.projects.some((p) => p.id === remembered) ? remembered : projectId;
		setCreateTaskProjectId((current) => current ?? start);
		return true;
	}, [getProjectIdForRoute, state.projects, state.route]);

	/**
	 * Open a space's unified board. A space is a SUBJECT, so the route still names
	 * a project — the first member this machine actually has, which is what keeps
	 * every existing `projectIdForRoute` reader working.
	 */
	const navigateToSpace = useCallback((spaceId: string) => {
		const space = appSpaces.find((candidate) => candidate.id === spaceId);
		const anchorId = space?.projectIds.find((id) => state.projects.some((p) => p.id === id));
		if (!anchorId) {
			toast.info(t("spaces.boardGone"));
			navigate({ screen: "dashboard" });
			return;
		}
		navigate({ screen: "project", projectId: anchorId, spaceId });
	}, [appSpaces, navigate, state.projects, t]);

	const openAddProject = useCallback(() => {
		if (state.route.screen === "dashboard") {
			setOpenAddProjectOnDashboard(false);
			setShowAddProjectModal(true);
			return;
		}
		setOpenAddProjectOnDashboard(true);
		navigate({ screen: "dashboard" });
	}, [navigate, state.route.screen]);

	// Run a command from the Cmd+Shift+P action palette against the current route.
	const runCommand = useCallback(
		(command: PaletteCommand) => {
			closeNavPalette("command");
			runCommandSafely(command, { state, dispatch, setLocale, t }, locale);
		},
		[state, dispatch, setLocale, closeNavPalette, locale],
	);

	// Browser-mode menu bar (`AppMenuBar`) dispatches through the same router as
	// the native menu.
	const handleMenuBarAction = useCallback(
		(actionId: string) => {
			handleMenuAction(actionId, { state, dispatch, setLocale, t }).catch((err) => {
				console.error("[App] menu bar action failed", err);
			});
		},
		[state, dispatch, setLocale],
	);

	// The create-flow commands (`open-new-task` / `open-add-project`) live as
	// App-owned modals, so the router emits CustomEvents the App opens here.
	useEffect(() => {
		const onNewTask = () => openCreateTaskModal();
		const onAddProject = () => openAddProject();
		// The View-menu palette items open (not toggle) the palettes — the
		// Cmd+Shift+K / Cmd+Shift+P keydown handlers below own the toggle behavior.
		const onProjectSwitch = () => setNavPalette("project");
		const onTaskSwitch = () => setNavPalette("task");
		const onCombinedSwitch = () => setNavPalette("combined");
		const onCommandPalette = () => setNavPalette("command");
		const onCoordinatorFinder = () => setNavPalette("coordinator");
		const onImportConversations = (e: Event) => {
			const projectId = (e as CustomEvent<{ projectId: string }>).detail?.projectId;
			const project = state.projects.find((p) => p.id === projectId);
			if (project) enqueueImportOffer(project, false);
		};
		window.addEventListener("menu:import-conversations", onImportConversations);
		window.addEventListener("menu:open-new-task", onNewTask);
		window.addEventListener("menu:open-add-project", onAddProject);
		window.addEventListener("menu:open-project-switch", onProjectSwitch);
		window.addEventListener("menu:open-task-switch", onTaskSwitch);
		window.addEventListener("menu:open-combined-switch", onCombinedSwitch);
		window.addEventListener("menu:open-command-palette", onCommandPalette);
		window.addEventListener("menu:open-coordinator-finder", onCoordinatorFinder);
		return () => {
			window.removeEventListener("menu:import-conversations", onImportConversations);
			window.removeEventListener("menu:open-new-task", onNewTask);
			window.removeEventListener("menu:open-add-project", onAddProject);
			window.removeEventListener("menu:open-project-switch", onProjectSwitch);
			window.removeEventListener("menu:open-task-switch", onTaskSwitch);
			window.removeEventListener("menu:open-combined-switch", onCombinedSwitch);
			window.removeEventListener("menu:open-command-palette", onCommandPalette);
			window.removeEventListener("menu:open-coordinator-finder", onCoordinatorFinder);
		};
	}, [openCreateTaskModal, openAddProject, enqueueImportOffer, state.projects]);

	// The one unprompted offer, for a project that predates the feature: the first
	// time its board is opened, dev3 looks for conversations it could import and
	// asks once. `conversationImportOfferedAt` is written whatever the answer is,
	// so this never asks a second time. The ref covers the gap between closing the
	// dialog and that flag arriving back through `projectUpdated`.
	const offeredThisSession = useRef<Set<string>>(new Set());
	useEffect(() => {
		const projectId = projectIdForRoute(state.route);
		if (!projectId || offeredThisSession.current.has(projectId)) return;
		const project = state.projects.find((p) => p.id === projectId);
		if (!project || !hasGitWorkflow(project) || project.conversationImportOfferedAt) return;
		offeredThisSession.current.add(projectId);
		enqueueImportOffer(project, true);
	}, [state.route, state.projects, enqueueImportOffer]);

	// Global app shortcuts — capture phase so the terminal can't swallow them.
	//
	// Every condition below is `matchesShortcut(e, "<keymap.ts id>")`: the registry
	// owns the combos, so a user rebind in Settings → Keyboard lands here for free.
	// Never hand-write a modifier condition — add the binding to `keymap.ts`.
	useGlobalShortcut(
		(e) => {
			if (!e.repeat && matchesShortcut(e, "terminal-fullscreen")) {
				if (!isTaskTerminalRoute(state.route, harnessTaskIdsRef.current)) return;
				e.preventDefault();
				e.stopPropagation();
				toggleTerminalImmersive();
				return;
			}
			// While hint mode is active the overlay owns every keystroke.
			if (hintMode) return;

			// ── A `g …` go-to sequence in flight owns the next keystroke, ahead of
			// every combo below — otherwise `g` then `c` would create a task instead
			// of cancelling. Structural (a key sequence, not a combo), so it stays
			// hand-written and non-remappable; see keymap.ts `go-to`. Matched on
			// `e.code` so it works on every layout (Cyrillic, Hebrew, …). ──
			if (goToModeRef.current && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && !isTypingContext()) {
				const mode = goToModeRef.current;
				clearGoTo();
				if (mode.stage === "verb") {
					if (e.code === "KeyD") {
						e.preventDefault();
						e.stopPropagation();
						return navigate({ screen: "dashboard" });
					}
					if (e.code === "KeyS") {
						e.preventDefault();
						e.stopPropagation();
						return navigate({ screen: "settings" });
					}
					if (e.code === "KeyP" || e.code === "KeyT") {
						e.preventDefault();
						e.stopPropagation();
						return armGoToIndex(e.code === "KeyT" ? "task" : "project");
					}
					if (e.code === "Digit0") {
						// `g 0` — the Operations board, mirroring ⌘0. The chord is the
						// only route in remote, where ⌘0 is the browser's reset-zoom.
						const ops = state.projects.find((p) => p.builtin && p.kind === "virtual" && !p.deleted);
						if (!ops) return;
						e.preventDefault();
						e.stopPropagation();
						return navigateToProject(ops.id);
					}
					const n = digitFromCode(e.code);
					if (n !== null) {
						// `g <digit>` — jump to project N keeping the current view.
						e.preventDefault();
						e.stopPropagation();
						return goToProjectIndex(n, "preserve");
					}
					return; // anything else cancels
				}
				// stage === "index": an optional digit picks project N in this view;
				// otherwise fall back to the current project.
				e.preventDefault();
				e.stopPropagation();
				const n = digitFromCode(e.code);
				if (n !== null) goToProjectIndex(n, mode.view);
				else goToCurrentProject(mode.view);
				return;
			}
			if (viewChordRef.current && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && !isTypingContext()) {
				clearViewChord();
				const n = digitFromCode(e.code);
				if (n === null && e.code !== "KeyV") return; // anything else cancels
				e.preventDefault();
				e.stopPropagation();
				runBoardViewCommand(n === null ? { kind: "previous" } : { kind: "nth", n });
				return;
			}
			// In browser remote mode the native menu is gone and the browser claims
			// several modifier combos. `scope: "desktop"` shortcuts and `desktopOnly`
			// bindings simply stop matching there, so the browser keeps its native
			// behavior; aliased ones (⌘1–9 → `G then 1–9`, ⌘N → `C`) fall back to
			// their bare-key path. Source of truth: `keymap.ts`.
			const remote = isRemote();
			if (matchesShortcut(e, "quit")) {
				// WKWebView swallows the native menu Cmd+Q accelerator while a
				// terminal has focus, so we catch it here (capture phase) and ask
				// the main process to start the quit. The `before-quit` gate then
				// pushes `showQuitDialog` back, or quits when nothing works.
				e.preventDefault();
				e.stopPropagation();
				api.request.requestQuit().catch(() => {});
			} else if (matchesShortcut(e, "hide")) {
				e.preventDefault();
				e.stopPropagation();
				api.request.hideApp().catch(() => {});
			} else if (matchesShortcut(e, "open-in")) {
				// Open the current project/worktree in the selected app, or the
				// "Open in..." picker when nothing is chosen yet.
				e.preventDefault();
				e.stopPropagation();
				openInCurrent();
			} else if (matchesShortcut(e, "new-window")) {
				// The native menu item has no accelerator because Electrobun can't bind
				// chord shortcuts (decision 044), so the renderer owns this one.
				e.preventDefault();
				e.stopPropagation();
				api.request.openNewWindow().catch(() => {});
			} else if (matchesShortcut(e, "new-task")) {
				if (createTaskProjectId || showAddProjectModal || showQuitDialog) return;
				if (!openCreateTaskModal()) return;
				e.preventDefault();
				e.stopPropagation();
			} else if (matchesShortcut(e, "add-project")) {
				e.preventDefault();
				e.stopPropagation();
				if (showQuitDialog) return;
				openAddProject();
			} else if (matchesShortcut(e, "zoom-out-to-space")) {
				// The header owns the rule (one space → go, several → ask) so the button
				// and the key can never disagree.
				e.preventDefault();
				e.stopPropagation();
				if (showQuitDialog || createTaskProjectId || showAddProjectModal) return;
				window.dispatchEvent(new CustomEvent("dev3:zoomOutToSpace"));
			} else if (matchesShortcut(e, "go-to-project")) {
				// Project quick-switch palette (Slack/Linear/VSCode "go to anything").
				// Not Cmd+T: that's the universal new-tab key and the live terminal
				// underneath (ghostty/tmux) intercepts it.
				e.preventDefault();
				e.stopPropagation();
				if (showQuitDialog || createTaskProjectId || showAddProjectModal) return;
				toggleNavPalette("project");
			} else if (matchesShortcut(e, "go-to-task")) {
				// Same "Go to" palette, opened on the Tasks mode (recent-first, token-DSL).
				e.preventDefault();
				e.stopPropagation();
				if (showQuitDialog || createTaskProjectId || showAddProjectModal) return;
				toggleNavPalette("task");
			} else if (matchesShortcut(e, "go-to-combined")) {
				// Same "Go to" palette, opened on the Combined (projects + tasks) mode.
				e.preventDefault();
				e.stopPropagation();
				if (showQuitDialog || createTaskProjectId || showAddProjectModal) return;
				toggleNavPalette("combined");
			} else if (matchesShortcut(e, "command-palette")) {
				// The action (command) palette (VSCode convention). The navigation
				// sibling is `go-to-project`.
				e.preventDefault();
				e.stopPropagation();
				if (showQuitDialog || createTaskProjectId || showAddProjectModal) return;
				toggleNavPalette("command");
			} else if (matchesShortcut(e, "keyboard-shortcuts")) {
				// Capture phase so the live terminal underneath can't swallow it. Bare
				// `?` is intentionally NOT used — the terminal must still receive it.
				e.preventDefault();
				e.stopPropagation();
				setShortcutsModal((s) => (s.open ? { ...s, open: false } : { open: true, tab: "app" }));
			} else if (matchesShortcut(e, "agent-traffic-log") && isAgentTrafficVisible()) {
				// Reachable from wherever the user is, including a focused terminal. Read
				// through the module getter so the beta flag needs no effect re-bind.
				// Pressed again ON the screen it steps back, so the one key both opens and
				// leaves — what the overlay's toggle did, expressed as navigation.
				e.preventDefault();
				e.stopPropagation();
				if (showQuitDialog) return;
				if (state.route.screen === "agent-traffic") dispatch({ type: "goBack" });
				else navigate({ screen: "agent-traffic", scopeProjectId: projectIdForRoute(state.route) ?? undefined });
			} else if (matchesShortcut(e, "toggle-file-explorer")) {
				// Capture phase so a focused terminal cannot swallow it.
				e.preventDefault();
				e.stopPropagation();
				if (showQuitDialog) return;
				// Through the router: on a board the toggle navigates to the Repo screen.
				handleMenuBarAction("view-toggle-file-explorer");
			} else if (matchesShortcut(e, "toggle-side-panels")) {
				handleSidePanelsShortcut(e, routeTaskId(state.route), showQuitDialog);
			} else if (matchesShortcut(e, "help-mode")) {
				// Help mode ("Explain this screen"): every data-help-id zone gets an (i)
				// badge with a HelpCard. Sibling of the shortcuts reference overlay.
				e.preventDefault();
				e.stopPropagation();
				if (showQuitDialog) return;
				setHelpMode((open) => !open);
			} else if (matchesShortcut(e, "settings")) {
				e.preventDefault();
				e.stopPropagation();
				navigate({ screen: "settings" });
			} else if (matchesShortcut(e, "zoom-in")) {
				e.preventDefault();
				e.stopPropagation();
				adjustZoom(ZOOM_STEP);
			} else if (matchesShortcut(e, "zoom-out")) {
				e.preventDefault();
				e.stopPropagation();
				adjustZoom(-ZOOM_STEP);
			} else if (matchesShortcut(e, "zoom-reset")) {
				e.preventDefault();
				e.stopPropagation();
				applyZoom(DEFAULT_ZOOM);
			} else if (matchesShortcut(e, "jump-operations")) {
				// The built-in Operations board is the special "slot 0" of the
				// Cmd+digit project family; Cmd+1..9 address ordinary projects.
				const ops = state.projects.find((p) => p.builtin && p.kind === "virtual" && !p.deleted);
				if (ops) {
					e.preventDefault();
					e.stopPropagation();
					navigateToProject(ops.id);
				}
			} else if (matchesShortcut(e, "previous-variant")) {
				if (!cycleVariant(-1)) return;
				e.preventDefault();
				e.stopPropagation();
			} else if (matchesShortcut(e, "next-variant")) {
				if (!cycleVariant(1)) return;
				e.preventDefault();
				e.stopPropagation();
			} else if (matchesShortcut(e, "back")) {
				e.preventDefault();
				e.stopPropagation();
				dispatch({ type: "goBack" });
			} else if (matchesShortcut(e, "forward")) {
				e.preventDefault();
				e.stopPropagation();
				dispatch({ type: "goForward" });
			} else if (matchesShortcut(e, "open-quick-shell")) {
				e.preventDefault();
				e.stopPropagation();
				if (!e.repeat) void openQuickShell();
			} else if (matchesShortcut(e, "toggle-project-terminal")) {
				const { route } = state;
				if (route.screen === "project-terminal") {
					e.preventDefault();
					e.stopPropagation();
					navigate({ screen: "project", projectId: route.projectId });
				} else if ("projectId" in route) {
					// Virtual ("Operations") boards have no project terminal — their
					// synthetic path is created lazily per-task, so opening one throws
					// "Project path does not exist". Ignore the hotkey there.
					const isVirtual = state.projects.find((p) => p.id === route.projectId)?.kind === "virtual";
					if (!isVirtual) {
						e.preventDefault();
						e.stopPropagation();
						navigate({ screen: "project-terminal", projectId: route.projectId });
					}
				}
			} else if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && /^Digit[1-9]$/.test(e.code)) {
				// Cmd+Shift+1..9 — switch to project by index landing on the
				// OPPOSITE view of the current one (the mirror of Cmd+1..9, which
				// PRESERVES the view):
				//  - on the Kanban board  → target project's task view (split layout,
				//                            empty terminal placeholder, no task picked).
				//  - in a task view       → target project's Kanban board.
				// `e.code` (not `e.key`) because Shift+digit yields the shifted symbol
				// ("!", "@", …) in `e.key`. Open-mode is intentionally ignored here —
				// the explicit Shift means "give me the other view" regardless of the
				// `dev3-task-open-mode` preference. Note: macOS reserves Cmd+Shift+3/4/5
				// for screenshots, so those may be swallowed by the OS before reaching us.
				const target = digitTargetList[parseInt(e.code.slice(5), 10) - 1];
				if (target) {
					e.preventDefault();
					e.stopPropagation();
					const { route } = state;
					const inTaskView = routeIsTaskView(route);
					const { projectId, spaceId } = digitTargetBoard(target);
					navigate(
						{
							screen: "project",
							projectId,
							...(spaceId ? { spaceId } : {}),
							...(inTaskView ? {} : { taskView: true }),
						},
						{ inheritSpace: false },
					);
				}
			} else if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key >= "1" && e.key <= "9") {
				// ⌘1..9 switches the browser's own tabs in remote (not cancelable), so
				// don't double-fire a project switch — the `G then 1–9` go-to chord is
				// the remote alias (keymap.ts `switch-project` remoteKeys).
				if (remote) return;
				// Cmd+1..9 — switch to project by index (like Slack workspaces).
				// View-mode preservation is gated on the `dev3-task-open-mode` setting:
				//  - "split"      users live in the sidebar+terminal layout, so if they
				//                 are in a task view we land in the target project's task
				//                 view with no task selected (empty terminal placeholder).
				//  - "fullscreen" users have no task to show full-page after a switch, so
				//                 dropping them into a split they never use is jarring —
				//                 land on the Kanban board instead (pre-#619 behavior).
				// From a task view the digit first tries the target's coordinator
				// (`goToProjectIndex`); otherwise the board already on screen is a no-op,
				// so the selection stays, and a full-page task's own digit leads to a board.
				// Built-in Operations board is reached via Cmd+0, not Cmd+1..9.
				const n = parseInt(e.key, 10);
				if (digitTargetList[n - 1]) {
					e.preventDefault();
					e.stopPropagation();
					goToProjectIndex(n, "preserve");
				}
			} else if (matchesShortcut(e, "task-hints")) {
				// Vimium-style hint navigation. Works on any screen that has hint
				// targets ([data-hint-id]); the overlay self-closes if nothing is
				// actually visible (e.g. a modal covers the board). Never hideable
				// (§5.10 §2.5) — it has no visible anchor to right-click and no row
				// to restore, so gating it here would silently dead-key ⌘/'s advert.
				if (!document.querySelector("[data-hint-id]")) return;
				e.preventDefault();
				e.stopPropagation();
				setHintMode(true);
			} else if (matchesShortcut(e, "focus-search")) {
				// Focus the visible search input (Linear/Gmail convention).
				const input = findVisibleSearchInput();
				if (!input) return;
				e.preventDefault();
				e.stopPropagation();
				input.focus();
			} else if (!e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && !isTypingContext()) {
				// `g` arms a "go to" sequence; the next key picks d/p/t/s or a project
				// digit. Consumption of that next key happens at the top of this handler.
				if (e.code === "KeyG") {
					e.preventDefault();
					e.stopPropagation();
					armGoToVerb();
				} else if (e.code === "KeyV" && isBoardMounted()) {
					e.preventDefault();
					e.stopPropagation();
					armViewChord();
				}
			}
		},
		[armGoToIndex, armGoToVerb, armViewChord, clearGoTo, clearViewChord, createTaskProjectId, cycleVariant, digitTargetBoard, digitTargetList, dispatch, goToCurrentProject, goToProjectIndex, handleMenuBarAction, hintMode, navigate, navigateToProject, openAddProject, openCreateTaskModal, openInCurrent, openQuickShell, showAddProjectModal, showQuitDialog, state.projects, state.route, toggleTerminalImmersive],
		{ capture: true },
	);

	// Mouse side buttons (back = button 3, forward = button 4) drive route history,
	// mirroring browser navigation. WKWebView has no native back/forward to fight,
	// but we preventDefault to avoid any stray default handling.
	useEffect(() => {
		function handleMouseUp(e: MouseEvent) {
			if (e.button === 3) {
				e.preventDefault();
				dispatch({ type: "goBack" });
			} else if (e.button === 4) {
				e.preventDefault();
				dispatch({ type: "goForward" });
			}
		}
		window.addEventListener("mouseup", handleMouseUp);
		return () => window.removeEventListener("mouseup", handleMouseUp);
	}, [dispatch]);

	// Asked again when a project is added, since the first one on GitHub is what makes gh matter; answered once per run.
	const ghAnswered = useRef(false);
	const projectCount = state.projects.length;
	useEffect(() => {
		if (reqStatus !== "passed" || ghAnswered.current) return;
		if (isGhWarningDismissed()) return;
		api.request.checkGhAvailable()
			.then(({ available, notInstalled, needed }) => {
				if (!needed || ghAnswered.current) return;
				ghAnswered.current = true;
				if (!available) {
					setGhWarning({ notInstalled });
				}
			})
			.catch(() => {
				// Ignore — don't block the app if this check fails
			});
	}, [reqStatus, projectCount]);

	// Load projects + restore the last route. Extracted from the mount effect so
	// the bootstrap "Retry" button can re-run it when a load hangs (remote/mobile).
	// A failed or hung load must not read as "no project is sensitive" (sensitive-projects.ts).
	const [projectsFetched, setProjectsFetched] = useState(false);
	const loadProjects = useCallback(async () => {
		dispatch({ type: "setLoading", loading: true });
		try {
			const projects = await api.request.getProjects();
			dispatch({ type: "setProjects", projects });
			setProjectsFetched(true);

			// A board named in the URL wins over the last route, except on a reload of a task opened from that board.
			const urlProjectId = takeBoardUrlProject();
			const urlProject = urlProjectId ? projects.find((p) => p.id === urlProjectId && !p.deleted) : undefined;
			if (urlProjectId && !urlProject) console.warn(`[board-url] no project ${urlProjectId}`);
			if (urlProject && !isPageReload()) {
				dispatch({ type: "navigate", route: { screen: "project", projectId: urlProject.id } });
				return;
			}
			let restored = false;

			// Restore the last route the user was on (persisted across quit,
			// reboot, and update restarts). Guard against a stale project route
			// whose project no longer exists — fall back to the dashboard.
			try {
				const { route: savedRoute } = await api.request.getLastRoute();
				if (savedRoute) {
					const route = JSON.parse(savedRoute) as Route;
					const projectId = projectIdForRoute(route);
					const projectExists =
						!projectId || projects.some((p) => p.id === projectId && !p.deleted);
					if (projectExists && route.screen !== "dashboard" && (!urlProject || projectId === urlProject.id)) {
						dispatch({ type: "navigate", route });
						restored = true;
					}
				}
			} catch {
				// Ignore — file may not exist or be malformed.
			}
			if (urlProject && !restored) dispatch({ type: "navigate", route: { screen: "project", projectId: urlProject.id } });
		} catch (err) {
			console.error("Failed to load projects:", err);
		} finally {
			// Enable route persistence now that the restore attempt is done,
			// so subsequent navigations (and the restored route) are saved.
			routePersistEnabledRef.current = true;
			dispatch({ type: "setLoading", loading: false });
		}
	}, [dispatch]);

	useEffect(() => leaveBoardUrl(projectIdForRoute(state.route) ?? null), [state.route]);

	// Load projects on mount — gated on requirements passing
	useEffect(() => {
		if (reqStatus !== "passed") return;
		void loadProjects();
	}, [reqStatus, loadProjects]);

	// Refresh projects from disk whenever user returns to the dashboard project list
	useEffect(() => {
		if (state.route.screen !== "dashboard" || state.loading) return;
		(async () => {
			try {
				const projects = await api.request.getProjects();
				dispatch({ type: "setProjects", projects });
				setProjectsFetched(true);
			} catch (err) {
				console.error("Failed to refresh projects:", err);
			}
		})();
	}, [dispatch, state.route.screen, state.loading]);

	// Listen for push messages from bun
	useEffect(() => {
		function onTaskUpdated(e: Event) {
			const { task } = (e as CustomEvent).detail;
			dispatch({ type: "updateTask", task });
		}
		function onDescriptions(e: Event) {
			dispatch({ type: "setFinishedDescriptions", ...(e as CustomEvent<FinishedDescriptions>).detail });
		}
		window.addEventListener("rpc:taskUpdated", onTaskUpdated);
		window.addEventListener(FINISHED_DESCRIPTIONS_EVENT, onDescriptions);
		return () => {
			window.removeEventListener("rpc:taskUpdated", onTaskUpdated);
			window.removeEventListener(FINISHED_DESCRIPTIONS_EVENT, onDescriptions);
		};
	}, [dispatch]);

	useEffect(() => {
		const onAutoHibernate = (event: Event) => {
			const { taskId, projectId } = (event as CustomEvent).detail;
			toast.info(t("task.autoHibernated"), { background: true, taskId, projectId });
		};
		const onRelief = (event: Event) => showRelief((event as CustomEvent<MemoryPressureRelief>).detail, t);
		window.addEventListener("rpc:taskAutoHibernated", onAutoHibernate);
		window.addEventListener("rpc:memoryPressureRelief", onRelief);
		return () => {
			window.removeEventListener("rpc:taskAutoHibernated", onAutoHibernate);
			window.removeEventListener("rpc:memoryPressureRelief", onRelief);
		};
	}, [t]);

	// A task left a project's board (deleted, or moved to another project). Scoped to
	// the source project so a window viewing a move's TARGET keeps the just-added card.
	useEffect(() => {
		function onTaskRemoved(e: Event) {
			const { taskId, projectId } = (e as CustomEvent).detail;
			dispatch({ type: "removeTask", taskId, projectId });
		}
		window.addEventListener("rpc:taskRemoved", onTaskRemoved);
		return () => window.removeEventListener("rpc:taskRemoved", onTaskRemoved);
	}, [dispatch]);

	const confirmTabClose = globalSettings.remoteConfirmTabClose !== false;
	useEffect(() => {
		setTabCloseGuardEnabled(confirmTabClose);
	}, [confirmTabClose]);

	const autoFullscreen = globalSettings.remoteAutoFullscreen !== false;
	useEffect(() => {
		setDesktopAutoFullscreen(autoFullscreen);
	}, [autoFullscreen]);

	const chatAutoCopy = globalSettings.harnessAutoCopySelection !== false;
	useEffect(() => {
		setChatAutoCopy(chatAutoCopy);
	}, [chatAutoCopy]);

	const coordinatorQuestionsSetting = globalSettings.coordinatorQuestions;
	useEffect(() => {
		setCoordinatorQuestions(coordinatorQuestionsSetting);
	}, [coordinatorQuestionsSetting]);

	const completionOfferStyle = globalSettings.completionOfferStyle ?? DEFAULT_COMPLETION_OFFER_STYLE;
	useEffect(() => {
		setCompletionOfferStyle(completionOfferStyle);
	}, [completionOfferStyle]);

	useEffect(() => {
		function onGlobalSettingsUpdated(e: Event) {
			adoptHostSettings((e as CustomEvent<GlobalSettingsType>).detail);
		}
		window.addEventListener("rpc:globalSettingsUpdated", onGlobalSettingsUpdated);
		return () => window.removeEventListener("rpc:globalSettingsUpdated", onGlobalSettingsUpdated);
	}, [adoptHostSettings]);

	// Terminal panes read the BiDi flag from a module cache, not from React state —
	// one effect here covers every path that lands settings (initial load, push,
	// the Settings screen's own setter).
	useEffect(() => {
		syncTerminalBidiFromGlobalSettings(globalSettings);
	}, [globalSettings]);

	// Same shape for the agent-traffic beta: registries outside React (the keymap,
	// the palette, the tip pool) read the module mirror, so it is fed here.
	useEffect(() => {
		syncAgentTrafficFromGlobalSettings(globalSettings);
	}, [globalSettings]);

	// The hidden-controls set (§5.10) — same reasoning, plus it needs the FULL
	// settings object cached so hide/restore/preset actions fired from anywhere
	// (a right-click on a task card, say) can patch-and-save without owning
	// Settings screen state.
	useEffect(() => {
		// The cache is a save base, so it never holds the pre-load placeholder.
		if (settingsLoaded) syncGlobalSettingsCache(globalSettings);
		syncHiddenControlsFromGlobalSettings(globalSettings);
		syncTaskHeaderLayout(globalSettings.taskHeaderLayout);
	}, [globalSettings, settingsLoaded]);

	useEffect(() => {
		function onProjectUpdated(e: Event) {
			const { project } = (e as CustomEvent).detail;
			dispatch({ type: "updateProject", project });
		}
		window.addEventListener("rpc:projectUpdated", onProjectUpdated);
		return () => window.removeEventListener("rpc:projectUpdated", onProjectUpdated);
	}, [dispatch]);

	// `addProject` upserts, so a push for a project this window already shows is harmless.
	useEffect(() => {
		function onProjectAdded(e: Event) {
			const { project } = (e as CustomEvent).detail;
			dispatch({ type: "addProject", project });
		}
		window.addEventListener("rpc:projectAdded", onProjectAdded);
		return () => window.removeEventListener("rpc:projectAdded", onProjectAdded);
	}, [dispatch]);

	useEffect(() => {
		function onTaskSound(e: Event) {
			const { status } = (e as CustomEvent).detail;
			playTaskSoundFromPush(status);
		}
		window.addEventListener("rpc:taskSound", onTaskSound);
		return () => window.removeEventListener("rpc:taskSound", onTaskSound);
	}, []);

	// Attention badge: `dev3 attention "reason"` or a task newly entering User
	// questions (`kind: "questions"`). Carries a hoverable reason.
	useEffect(() => {
		function onCliAttention(e: Event) {
			const { taskId, projectId, reason, kind, beforeMoveOf, clear, withdraw } = (e as CustomEvent).detail as { taskId: string; projectId?: string; reason: string; kind?: "questions"; beforeMoveOf?: string | null; clear?: boolean; withdraw?: boolean };
			if (!taskId) return;
			// Clearing shows nothing, so a silenced project must not keep a stale
			// badge lit; only raising a badge is gated on display silencing.
			if (clear) {
				dispatch({ type: "clearBell", taskId });
				return;
			}
			// Its cause went away (a question closed unanswered): only that bell goes, the others keep ringing.
			if (withdraw) {
				dispatch(kind === "questions" ? { type: "removeQuestionBell", taskId } : { type: "removeBellReason", taskId, reason });
				return;
			}
			if (isProjectSilencedForDisplay(projectId)) return;
			dispatch(kind === "questions"
				? { type: "addBell", taskId, reason: t("kanban.badge.waitingForAnswer"), source: "question", beforeMoveOf }
				: { type: "addBell", taskId, reason: reason ?? "" });
		}
		window.addEventListener("rpc:cliAttention", onCliAttention);
		return () => window.removeEventListener("rpc:cliAttention", onCliAttention);
	}, [dispatch, t]);

	useEffect(() => {
		const notify = () => {
			const { overview } = getPluginsSnapshot();
			if (overview) showExtensionTrustNotice(overview, t);
		};
		notify();
		return subscribePlugins(notify);
	}, [t]);

	useEffect(() => {
		const onStaleAgentPath = (e: Event) => showStaleAgentPathToast((e as CustomEvent).detail as StaleAgentPathDetail, t);
		window.addEventListener("rpc:staleAgentPath", onStaleAgentPath);
		return () => window.removeEventListener("rpc:staleAgentPath", onStaleAgentPath);
	}, [t]);

	useEffect(() => {
		const onUserProfileNotice = (e: Event) => {
			const notice = (e as CustomEvent).detail as UserProfileNotice;
			if (!isProjectSilencedForDisplay(notice.projectId)) showUserProfileToast(notice, t);
		};
		window.addEventListener("rpc:userProfileNotice", onUserProfileNotice);
		return () => window.removeEventListener("rpc:userProfileNotice", onUserProfileNotice);
	}, [t]);

	useEffect(() => {
		const onAgentsStoreNotice = (e: Event) => showAgentsStoreNoticeToast((e as CustomEvent).detail as AgentsStoreNotice, t);
		window.addEventListener("rpc:agentsStoreNotice", onAgentsStoreNotice);
		// The host may have hit the problem before this page mounted.
		Promise.resolve().then(() => api.request.getAgentsStoreNotice()).then((notice) => {
			if (notice) showAgentsStoreNoticeToast(notice, t);
		}).catch(() => {});
		return () => window.removeEventListener("rpc:agentsStoreNotice", onAgentsStoreNotice);
	}, [t]);

	// CLI-initiated in-app toast (`dev3 notify`). When a task is attached the toast
	// is clickable and opens that task, honoring the user's task-open-mode.
	useEffect(() => {
		function onCliToast(e: Event) {
			const { taskId, projectId, message, messageKey, messageParams, level, durationMs, taskSeq, taskTitle, projectName, openAsCard } = (e as CustomEvent).detail as {
				taskId: string | null;
				projectId: string | null;
				message: string;
				messageKey?: CliToastMessageKey;
				messageParams?: Record<string, string | number>;
				level: "info" | "success" | "error";
				durationMs?: number;
				taskSeq?: number;
				taskTitle?: string;
				projectName?: string;
				openAsCard?: true;
			};
			if (!message) return;
			if (isProjectSilencedForDisplay(projectId)) return;
			const onClick =
				taskId && projectId
					? () => void openToastTask({ taskId, projectId, seq: String(taskSeq ?? ""), title: taskTitle }, { asCard: openAsCard })
					: undefined;
			const context = taskToastContext(taskSeq, projectName, taskTitle);
			toast[level](messageKey ? t(messageKey, messageParams) : message, { background: true, durationMs, onClick, context, taskId: taskId ?? undefined });
		}
		window.addEventListener("rpc:cliToast", onCliToast);
		return () => window.removeEventListener("rpc:cliToast", onCliToast);
	}, [openToastTask, t]);

	// One agent wrote into another task's agent (`dev3 message` from a worktree).
	// Its own violet variant and a two-identity source line — the only toast whose
	// event has a sender AND a receiver. The card's own click opens the SENDER;
	// both names and the labelled actions open each end, and only the traffic action
	// opens traffic (decisions/2026/10/08/agent-message-toast-card-opens-the-sender.md).
	useEffect(() => {
		function onAgentMessage(e: Event) {
			const detail = (e as CustomEvent).detail as AgentMessageDetail;
			const { taskId, projectId, fromProjectId, preview } = detail;
			if (!taskId || !preview) return;
			// This window is already showing the traffic screen, where the message
			// lands in full — a toast previewing it would cover its own destination.
			// Per window, via this renderer's own route: another window keeps its toast.
			if (isAgentTrafficVisible() && routeRef.current.screen === "agent-traffic") return;
			// Either side sensitive on camera drops the whole toast: it names both.
			if (isProjectSilencedForDisplay(projectId) || isProjectSilencedForDisplay(fromProjectId)) return;

			// Decided once, when the toast is raised, because the card's accessible name
			// and the traffic action both say where a click goes. A beta switched OFF
			// later leaves nothing to open, so the click then falls back to the receiver.
			const trafficOffered = isAgentTrafficVisible();
			const openTraffic = (recipient: AgentToastEnd) => {
				if (!trafficOffered || !isAgentTrafficVisible()) {
					void openToastTask(recipient);
					return;
				}
				// Already there — the shortcut toggles, but a toast has nothing to
				// toggle back to, and navigating again would stack a second identical
				// history entry and make Back a dead key.
				if (routeRef.current.screen === "agent-traffic") return;
				// All projects, never the board in view: the message the toast is
				// about may belong to any board, and seeding the current one hides
				// exactly the traffic the click was asking to see. The RECEIVER
				// rides along as the screen's subject — the click is about one
				// task, and it lands the same way clicking that card would.
				openAgentTrafficLog("all-projects", { taskId: recipient.taskId, projectId: recipient.projectId });
			};

			const { message, opts } = agentMessageToast(detail, {
				t,
				projectName: (id) => projectsRef.current.find((p) => p.id === id)?.name,
				trafficOffered,
				openEnd: (end) => void openToastTask(end),
				openTraffic,
			});
			toast.agent(message, { ...opts, background: true });
		}
		window.addEventListener("rpc:agentMessage", onAgentMessage);
		return () => window.removeEventListener("rpc:agentMessage", onAgentMessage);
	}, [openToastTask, t]);

	// A task reached Completed/Cancelled with no approval dialog (`--force`
	// self-completion, a creator or coordinator closing it). The chime alone does
	// not say which task or who did it; arrivals together become one toast.
	const closedToastDepsRef = useRef({ t, openToastTask });
	closedToastDepsRef.current = { t, openToastTask };
	useEffect(() => {
		const silenced = (p: AgentClosedTaskPayload) =>
			isProjectSilencedForDisplay(p.projectId) || (p.by.kind === "task" && isProjectSilencedForDisplay(p.by.projectId));
		const batcher = createClosedTaskBatcher((groups) => {
			for (const group of groups) {
				const visible = { ...group, tasks: group.tasks.filter((p) => !silenced(p)) };
				if (!visible.tasks.length) continue;
				// Read at flush time: re-subscribing on every callback change would drop a pending batch.
				const { t, openToastTask } = closedToastDepsRef.current;
				const { variant, message, opts } = closedTaskToast(visible, {
					t,
					projectName: (id) => projectsRef.current.find((p) => p.id === id)?.name,
					openEnd: (end) => void openToastTask(end),
				});
				toast[variant](message, { ...opts, background: true });
			}
		});
		function onClosed(e: Event) {
			const detail = (e as CustomEvent).detail as AgentClosedTaskPayload;
			if (!detail?.taskId || silenced(detail)) return;
			batcher.add(detail);
		}
		window.addEventListener("rpc:agentClosedTask", onClosed);
		return () => {
			window.removeEventListener("rpc:agentClosedTask", onClosed);
			batcher.dispose();
		};
	}, []);

	useEffect(() => {
		function onLogChanged(event: Event) {
			if (!isAgentTrafficVisible()) return;
			const { projectId } = (event as CustomEvent<{ projectId: string }>).detail;
			noteTrafficArrival(projectId);
		}
		window.addEventListener("rpc:agentMessageLogChanged", onLogChanged);
		return () => window.removeEventListener("rpc:agentMessageLogChanged", onLogChanged);
	}, []);

	// Everything that opens agent traffic goes through one event: the header
	// readout, the native View menu and the command palette all fire it, and it
	// lands as an ordinary navigation — so Back returns to wherever they were.
	// The project in view rides along as the screen's initial scope, unless the
	// opener asked for all projects (a notification click — see the toast above).
	useEffect(() => {
		function onOpen(event: Event) {
			if (!isAgentTrafficVisible()) return;
			const detail = (event as CustomEvent<OpenAgentTrafficLogDetail>).detail;
			const scope = detail?.scope ?? "current-project";
			const scopeProjectId =
				scope === "all-projects" ? undefined : projectIdForRoute(state.route) ?? undefined;
			navigate({
				screen: "agent-traffic",
				scopeProjectId,
				focusTaskId: detail?.focus?.taskId,
				focusProjectId: detail?.focus?.projectId,
			});
		}
		window.addEventListener(OPEN_AGENT_TRAFFIC_LOG_EVENT, onOpen);
		return () => window.removeEventListener(OPEN_AGENT_TRAFFIC_LOG_EVENT, onOpen);
	}, [navigate, state.route]);

	// Switching the beta off, or hiding the control, while the screen is open
	// must not leave the user on a destination nothing can reach any more.
	useEffect(() => {
		if (state.route.screen === "agent-traffic" && (!agentTrafficOn || agentTrafficHidden)) {
			navigate({ screen: "dashboard" });
		}
	}, [state.route.screen, agentTrafficOn, agentTrafficHidden, navigate]);

	// Same for Stats (§5.10 finding #5): a hidden nav entry must not strand a
	// window (or a remote session) already parked on the screen it hides.
	useEffect(() => {
		if (state.route.screen === "stats" && statsNavHidden) navigate({ screen: "dashboard" });
	}, [state.route.screen, statsNavHidden, navigate]);

	// Cmd/Ctrl+Click on a file path in any terminal (preview mode).
	useEffect(() => {
		function onOpenFilePreview(e: Event) {
			const detail = (e as CustomEvent<OpenFilePreviewDetail>).detail;
			if (detail?.path) setFilePreview(detail);
		}
		window.addEventListener(OPEN_FILE_PREVIEW_EVENT, onOpenFilePreview);
		return () => window.removeEventListener(OPEN_FILE_PREVIEW_EVENT, onOpenFilePreview);
	}, []);

	// Keep the current viewer visible to the cliShowImage listener without
	// re-subscribing it every time the viewer opens/closes.
	const imageViewerRef = useRef(imageViewer);
	imageViewerRef.current = imageViewer;

	// CLI-shared images (`dev3 show-image`). Always raise the attention badge; auto-open
	// the lightbox ONLY when the user is already looking at this task (never steal focus).
	useEffect(() => {
		function onCliShowImage(e: Event) {
			const { taskId, projectId, images, newCount, newKind, taskSeq, taskTitle, projectName } = (e as CustomEvent).detail as {
				taskId: string;
				projectId: string;
				images: SharedImage[];
				newCount: number;
				newKind?: SharedArrivalKind;
				taskSeq?: number;
				taskTitle?: string;
				projectName?: string;
			};
			if (!taskId || !images?.length) return;

			// Attention badge (the reducer self-suppresses it when already viewing the task).
			const noun = sharedArrivalNoun(newKind);
			dispatch({ type: "addBell", taskId, reason: t.plural(`${noun}.attention`, newCount ?? 1) });

			const viewingThisTask =
				(state.route.screen === "task" && state.route.taskId === taskId) ||
				(state.route.screen === "project" && state.route.activeTaskId === taskId);
			const autoOpen = localStorage.getItem("dev3-auto-open-shared-images") !== "off";
			const foreground = typeof document === "undefined" || (document.visibilityState === "visible" && document.hasFocus());
			const alreadyOpenForTask = imageViewerRef.current?.taskId === taskId;
			// Never drop the lightbox over an agent's dialog the user may be reading: the toast below opens it instead.
			const dialogUp = unsolicitedDialogOnScreen();

			if (alreadyOpenForTask || (viewingThisTask && autoOpen && foreground && !dialogUp)) {
				openImageViewer(projectId, taskId, images);
				return;
			}

			// Elsewhere: don't steal focus automatically — a clickable toast both
			// navigates to the owning task and opens the viewer (honoring open-mode).
			const context = taskToastContext(taskSeq, projectName, taskTitle);
			toast.info(t.plural(`${noun}.toast`, newCount ?? 1), {
				background: true,
				context,
				onClick: () => {
					openTaskFromNotification(taskId, projectId);
					openImageViewer(projectId, taskId, images);
				},
			});
		}
		window.addEventListener("rpc:cliShowImage", onCliShowImage);
		return () => window.removeEventListener("rpc:cliShowImage", onCliShowImage);
	}, [dispatch, openImageViewer, openTaskFromNotification, t, state.route]);

	// Reopen the image viewer from a task-scoped trigger (the inspector image badge).
	useEffect(() => {
		function onOpenViewer(e: Event) {
			const { taskId, projectId, images, index, from, trigger, late } = (e as CustomEvent).detail as {
				taskId: string;
				projectId: string;
				images: SharedImage[];
				index?: number;
				from?: OpenedFromChat;
				/** Gets the focus back when the viewer closes. */
				trigger?: HTMLElement;
				/** More of the same block, for a viewer still open from it. */
				late?: true;
			};
			if (!taskId || !projectId || !images?.length) return;
			if (late) {
				setImageViewer((prev) => (prev?.taskId === taskId && prev.from ? { ...prev, images, from: { ...from!, startAt: prev.from.startAt } } : prev));
				return;
			}
			imageViewerTrigger.current = trigger ?? null;
			openImageViewer(projectId, taskId, images, index, from);
		}
		window.addEventListener("dev3:openImageViewer", onOpenViewer);
		return () => window.removeEventListener("dev3:openImageViewer", onOpenViewer);
	}, [openImageViewer]);

	const openPublishedArtifact = useCallback(({ taskId, projectId, artifacts, dev3Agent }: PublishedArtifact) => {
		markSharedItemsRead(projectId, taskId, "artifacts", artifacts);
		// A republish keeps the presentation the open viewer already had; a fresh one
		// lands on the task the user is looking at, so it can dock.
		showArtifactViewer((prev) => ({
			taskId,
			projectId,
			artifacts,
			index: artifacts.length - 1,
			paneless: prev?.taskId === taskId ? prev.paneless : false,
			dev3Agent,
		}));
	}, [markSharedItemsRead]);
	const announceArtifact = useCallback(({ taskId, projectId, artifacts, dev3Agent, newCount, taskSeq, taskTitle, projectName }: PublishedArtifact) => {
		toast.info(t.plural("showArtifact.toast", newCount ?? 1), {
			background: true,
			context: taskToastContext(taskSeq, projectName, taskTitle),
			onClick: () => {
				// The click navigates to the task first, so the viewer has its pane rather
				// than opening as a popup over the board it came from.
				openTaskFromNotification(taskId, projectId);
				markSharedItemsRead(projectId, taskId, "artifacts", artifacts);
				showArtifactViewer({ taskId, projectId, artifacts, index: artifacts.length - 1, paneless: false, dev3Agent }, { reveal: true });
			},
		});
	}, [markSharedItemsRead, openTaskFromNotification, t]);
	const stateRef = useRef(state);
	stateRef.current = state;
	/** Published in the dev3 Agent task on screen, and waiting until it may cover the chat. */
	const [heldArtifact, setHeldArtifact] = useState<PublishedArtifact | null>(null);

	useEffect(() => {
		function onCliShowArtifact(e: Event) {
			const published = (e as CustomEvent<PublishedArtifact>).detail;
			const { taskId, artifacts, newCount, dev3Agent } = published;
			if (!taskId || !artifacts?.length) return;
			dispatch({ type: "addBell", taskId, reason: t.plural("showArtifact.attention", newCount ?? 1) });
			// The diff hides the dock, so a fresh artifact there would open hidden: the
			// toast is the signal, and clicking it returns to the task's terminal.
			const watching = routeShowsTaskWorkspace(state.route, taskId) && windowInFront();
			// A viewer waiting offscreen is not "already open" — republishing into it
			// would update a panel nobody can see and swallow the toast that is the
			// only signal left.
			if (isArtifactViewerShowing(taskId)) {
				openPublishedArtifact(published);
			} else if (watching && artifactPopupCoversChat(taskId, dev3Agent)) {
				if (artifactPopupMayOpen(taskId)) openPublishedArtifact(published);
				else setHeldArtifact(published);
			} else if (watching && !unsolicitedDialogOnScreen()) {
				openPublishedArtifact(published);
			} else {
				announceArtifact(published);
			}
		}
		window.addEventListener("rpc:cliShowArtifact", onCliShowArtifact);
		return () => window.removeEventListener("rpc:cliShowArtifact", onCliShowArtifact);
	}, [announceArtifact, dispatch, openPublishedArtifact, state.route, t]);

	useEffect(() => {
		if (!heldArtifact) return;
		const { taskId, newCount } = heldArtifact;
		const settle = () => {
			if (!routeShowsTaskWorkspace(state.route, taskId) || !windowInFront()) {
				// The user left before it could open: from here it is news about another task.
				dispatch({ type: "addBell", taskId, reason: t.plural("showArtifact.attention", newCount ?? 1) });
				announceArtifact(heldArtifact);
			} else if (artifactPopupMayOpen(taskId)) {
				openPublishedArtifact(heldArtifact);
			} else {
				return;
			}
			setHeldArtifact(null);
		};
		settle();
		const timer = setInterval(settle, ARTIFACT_POPUP_RETRY_MS);
		return () => clearInterval(timer);
	}, [announceArtifact, dispatch, heldArtifact, openPublishedArtifact, state.route, t]);

	useEffect(() => {
		function onOpenArtifactViewer(e: Event) {
			const { taskId, taskStatus, projectId, artifacts, index, paneless, live } = (e as CustomEvent).detail as {
				taskId: string;
				taskStatus?: TaskStatus;
				projectId: string;
				artifacts: SharedArtifact[];
				index?: number;
				paneless?: boolean;
				live?: LiveArtifact;
			};
			if (!taskId || !projectId || (!artifacts?.length && !live)) return;
			markSharedItemsRead(projectId, taskId, "artifacts", artifacts);
			// Opened by hand: a held arrival of the same task has nothing left to show.
			setHeldArtifact((held) => (held?.taskId === taskId ? null : held));
			// Opened for a task that is not on screen, or from over its diff? Then no
			// pane offers a slot for it, so it lives as a popup — only a viewer that
			// started docked may later hide itself when the route walks away from it.
			const noPane = paneless === true || !routeShowsTaskWorkspace(routeRef.current, taskId);
			showArtifactViewer({ taskId, projectId, taskStatus, artifacts: artifacts ?? [], index: index ?? artifacts.length - 1, paneless: noPane, live, dev3Agent: isHarnessTaskIn(stateRef.current, taskId) }, { reveal: true });
		}
		window.addEventListener("dev3:openArtifactViewer", onOpenArtifactViewer);
		return () => window.removeEventListener("dev3:openArtifactViewer", onOpenArtifactViewer);
	}, [markSharedItemsRead]);

	// The system draws the app's own notifications, out of this window's reach. A browser translates its own below.
	useEffect(() => {
		if (isElectrobun) void api.request.setAttentionWords?.({ words: locale === "en" ? null : attentionWords(t) })?.catch?.(() => {});
	}, [locale, t]);

	// Browser Web Notifications (remote mode). The desktop WKWebView already shows
	// the native banner, so it ignores this push; only browsers act on it, falling
	// back to an in-app toast on insecure LAN contexts or when permission is denied.
	useEffect(() => {
		if (isElectrobun) return;
		function onWebNotification(e: Event) {
			const detail = (e as CustomEvent).detail as WebNotificationDetail;
			if (!detail?.body) return;
			if (isProjectSilencedForDisplay(detail.projectId)) return;
			showWebNotificationOrToast({ ...detail, body: attentionText(t, detail.body) }, openTaskFromNotification);
		}
		window.addEventListener("rpc:webNotification", onWebNotification);
		return () => window.removeEventListener("rpc:webNotification", onWebNotification);
	}, [openTaskFromNotification, t]);

	// Listen for port scan updates
	useEffect(() => {
		function onPortsUpdated(e: Event) {
			const { taskId, ports } = (e as CustomEvent).detail;
			dispatch({ type: "setPorts", taskId, ports });
		}
		window.addEventListener("rpc:portsUpdated", onPortsUpdated);
		return () => window.removeEventListener("rpc:portsUpdated", onPortsUpdated);
	}, [dispatch]);

	// Listen for dev-server state, which the board's dev control renders
	useEffect(() => {
		function onDevServerUpdated(e: Event) {
			dispatch({ type: "setDevServer", summary: (e as CustomEvent).detail });
		}
		window.addEventListener("rpc:devServerUpdated", onDevServerUpdated);
		return () => window.removeEventListener("rpc:devServerUpdated", onDevServerUpdated);
	}, [dispatch]);

	// Listen for resource usage updates
	useEffect(() => {
		function onResourceUsageUpdated(e: Event) {
			const { taskId, usage } = (e as CustomEvent).detail;
			dispatch({ type: "setResourceUsage", taskId, usage });
		}
		window.addEventListener("rpc:resourceUsageUpdated", onResourceUsageUpdated);
		return () => window.removeEventListener("rpc:resourceUsageUpdated", onResourceUsageUpdated);
	}, [dispatch]);

	// Listen for branch merge detection — offer to complete the task
	useEffect(() => {
		async function onBranchMerged(e: Event) {
			await offerMerged((e as CustomEvent).detail);
		}

		async function offerMerged(detail: {
			taskId: string;
			projectId: string;
			taskTitle: string;
			branchName: string;
			fingerprint?: string | null;
			subject?: TaskDialogSubject;
			shouldPrompt?: boolean;
			shouldNotify?: boolean;
		}) {
			const { taskId, projectId, taskTitle, branchName, fingerprint, subject, shouldPrompt, shouldNotify } = detail;
			// Reservation + shouldPrompt/shouldNotify were decided server-side in the
			// poller before pushing, so this path does not re-reserve. The shared
			// primitive owns the dialog copy, context card, notify/suppress gate,
			// cross-client abort, once-guard de-dup, manual opt-out and dismiss.
			let withdrawBell: (() => void) | undefined;
			try {
				await offerMergeCompletion({
					context: { taskId, projectId, taskTitle, branchName, subject },
					t,
					fingerprint: fingerprint ?? null,
					shouldPrompt,
					shouldNotify,
					onOffered: () => {
						withdrawBell = announceCompletionOffer({
							taskId, projectId, taskTitle, subject,
							reason: t("completionStrip.mergedTitle"),
						});
					},
					onComplete: () => {
						// Sound first, exactly like `moveTaskToStatus` does for the board
						// surfaces — this handler is a hand-rolled move and used to leave the
						// chime to the backend push, which lands after the whole teardown.
						// One chime for the merged-branch list's whole Complete click.
						const { clientPlayedSound, soundBatchId } = claimTaskCompletionSound(taskId, "completed");
						const sound = { clientPlayedSound, ...(soundBatchId ? { soundBatchId } : {}) };
						// If the user is currently inside this task's view, leave it BEFORE
						// the worktree is destroyed (otherwise TaskTerminal reacts to
						// ptyDied / missing worktree and shows the "session ended / restart
						// session" screen). routeAfterTaskClosed sends the user back to their
						// configured home surface: fullscreen open-mode → the board, split
						// open-mode → the split task view (task deselected). A Kanban board is
						// left untouched.
						const dest = routeAfterCompletedHere(taskId);
						if (dest) navigate(dest);
						dispatch({
							type: "updateTask",
							task: {
								id: taskId,
								projectId,
								status: "completed",
								worktreePath: null,
								branchName: null,
								movedAt: new Date().toISOString(),
							} as any,
						});
						dispatch({ type: "clearBell", taskId });
						trackEvent("task_moved", { from_status: "review-by-user", to_status: "completed" });
						api.request.moveTask({
							taskId,
							projectId,
							newStatus: "completed",
							...sound,
						}).catch(() => {
							api.request.moveTask({
								taskId,
								projectId,
								newStatus: "completed",
								force: true,
								...sound,
							}).catch((err) => console.error("moveTask (branch-merged) failed:", err));
						});
					},
				});
			} finally {
				withdrawBell?.();
			}
		}
		window.addEventListener("rpc:branchMerged", onBranchMerged);

		// On the task, `branchMerged` is one-shot, so a reload or a reconnect asks what is
		// still unanswered. The offer store and the once-guard drop what is already shown.
		// The Dialog style does not replay, as before the setting.
		function replayPendingMergeOffers() {
			if (getCompletionOfferStyle() !== "inline") return;
			api.request.listPendingMergeOffers({}).then((pending) => {
				for (const offer of pending) void offerMerged(offer);
			}).catch((err) => console.error("listPendingMergeOffers failed:", err));
		}
		if (settingsLoaded) replayPendingMergeOffers();
		const onRpcStatus = (e: Event) => {
			if ((e as CustomEvent).detail?.state === "connected") replayPendingMergeOffers();
		};
		window.addEventListener(RPC_STATUS_EVENT, onRpcStatus);
		return () => {
			window.removeEventListener("rpc:branchMerged", onBranchMerged);
			window.removeEventListener(RPC_STATUS_EVENT, onRpcStatus);
		};
	}, [dispatch, navigate, openTaskFromNotification, routeAfterCompletedHere, t, settingsLoaded, completionOfferStyle]);

	// Agent-initiated changes are intentionally visible because they change how
	// future merge events behave; user toggles in the inspector stay silent.
	useEffect(() => {
		function onManualCompletionChanged(e: Event) {
			const { taskId, projectId, manualCompletion, selfCompletion, taskSeq, taskTitle, projectName } = (e as CustomEvent).detail as {
				taskId: string;
				projectId: string;
				manualCompletion: boolean;
				selfCompletion?: boolean;
				taskSeq?: number;
				taskTitle?: string;
				projectName?: string;
			};
			toast.info(
				selfCompletion !== undefined
					? t(selfCompletion ? "app.selfCompletionAgentEnabled" : "app.selfCompletionAgentDisabled")
					: t(manualCompletion ? "app.manualCompletionAgentEnabled" : "app.manualCompletionAgentDisabled"),
				{
					background: true,
					taskId,
					context: taskToastContext(taskSeq, projectName, taskTitle),
					onClick: () => openTaskFromNotification(taskId, projectId),
				},
			);
		}
		window.addEventListener("rpc:manualCompletionChanged", onManualCompletionChanged);
		return () => window.removeEventListener("rpc:manualCompletionChanged", onManualCompletionChanged);
	}, [openTaskFromNotification, t]);

	// Listen for agent-initiated completion requests — the CLI is blocked on a
	// socket waiting for the user's decision, so always respond, even on cancel.
	// The request becomes a completion offer (completion-offers.ts): the modal by
	// default, a bar on its task with the "On the task" style.
	useEffect(() => {
		// One dialog per request on this client. The push and the on-connect replay
		// can both name the same request (a reload that raced the push), and two
		// stacked confirms for one approval is worse than the bug being fixed. The
		// set lives in a ref because this effect re-runs on every `t`/`navigate`
		// identity change — a set rebuilt per run would forget what is on screen.
		const showing = completionDialogsShowingRef.current;

		async function showCompletionDialog(request: {
			requestId: string;
			taskId: string;
			projectId: string;
			taskTitle: string;
			subject?: TaskDialogSubject;
			reason?: ApprovalReason;
			requester?: ApprovalRequester;
			noTaskView?: boolean;
			nothingToDestroy?: boolean;
			batch?: ApprovalBatch;
		}) {
			// A startup replay can arrive before the project list: mask against the real verdict.
			await whenSensitiveProjectsKnown();
			const { requestId, taskId, projectId, taskTitle, subject, reason, requester, noTaskView, nothingToDestroy, batch } = maskSilencedRequester(request);
			// One question per task: this ask takes over a merge offer for it, batched or not.
			if (!isAgentRequestResolved(requestId)) holdMergeOffersForAgentAsk(requestId, taskId);
			// Asked together with other tasks by one CLI call: the batch dialog shows it, unless the
			// task's merge offer is already on screen; that one answers this request alone.
			if (batch && !hasMergeOfferOnScreen(taskId) && addBatchRow({ requestId, kind: "complete", batch, taskId, projectId, taskTitle, subject, requester, reason, nothingToDestroy })) return;
			if (showing.has(requestId)) return;
			showing.add(requestId);
			let approved = false;
			// The same dialog is up on every connected client; the first answer
			// closes the rest (see createAgentRequestAbort).
			const abort = createAgentRequestAbort(requestId);
			// Already settled (answered elsewhere, or its task finished meanwhile).
			if (abort.signal.aborted) {
				abort.cleanup();
				showing.delete(requestId);
				return;
			}
			let withdrawBell: (() => void) | undefined;
			// The repo the check covered: only it is reported back as approved, and none if the check never succeeded.
			let checkedAttachedRepo: string | null = null;
			try {
				const isNew = !hasCompletionOffer(taskId, "agent");
				// The task's merge offer on screen takes this ask: it is already in front of the user.
				const joinsMergeOffer = hasMergeOfferOnScreen(taskId);
				const answer = offerCompletion({
					taskId, projectId, kind: "agent", ...(reason ? { reason } : {}), ...(requester ? { requester } : {}), ...(nothingToDestroy ? { nothingToDestroy } : {}),
					dialogInfo: taskDialogInfoFromSubject(taskTitle, projectId, subject, taskId),
					// Without its own worktree nothing is deleted: the folder outlives the task.
					keepsFolder: keepsTaskFolder(projectId, subject),
					...(noTaskView ? { noTaskView } : {}),
					// A linked worktree in the task's own folder is removed on completion: the ask checks it first.
					...(subject?.attachedRepoInFolder
						? { attachedWorktree: { repo: subject.attachedRepo ?? null, onChecked: (repo: string | null) => { checkedAttachedRepo = repo; } } }
						: {}),
					signal: abort.signal,
				});
				// A dialog ask raises no bell or toast, in either style; nor does one the merge offer on screen took.
				if (isNew && !noTaskView && !joinsMergeOffer) withdrawBell = announceCompletionOffer({
					taskId, projectId, taskTitle, subject,
					reason: completionOfferTitle({ kind: "agent", requester }, t),
				});
				const result = await answer;
				// Unanswered on purpose: answering would decide an ask the user never saw. The
				// server joins retries into one pending ask per task, so this needs a stale offer
				// still on the task; the next replay asks again, and the CLI times out otherwise.
				if (result === null) return;
				approved = result === true;
			} catch (err) {
				console.error("[App] agent completion offer failed:", err);
			} finally {
				withdrawBell?.();
				abort.cleanup();
				showing.delete(requestId);
			}
			// Answered on another client — that client owns every side effect, and
			// the CLI already has its decision.
			if (abort.signal.aborted) return;
			if (approved) {
				// Leave the task's view BEFORE the worktree is destroyed (same
				// reasoning as the branch-merged flow above). routeAfterTaskClosed sends
				// the user to their configured home (fullscreen → board, split → split
				// task view, deselected), or back to the task they opened this one from.
				const dest = routeAfterCompletedHere(taskId);
				if (dest) navigate(dest);
				dispatch({ type: "clearBell", taskId });
				trackEvent("task_moved", { to_status: "completed", agent_requested: true });
			}
			api.request.respondToAgentCompletionRequest({ requestId, approved, attachedRepo: checkedAttachedRepo }).catch((err) =>
				console.error("respondToAgentCompletionRequest failed:", err),
			);
		}

		function onAgentCompletionRequested(e: Event) {
			void showCompletionDialog((e as CustomEvent).detail);
		}
		window.addEventListener("rpc:agentCompletionRequested", onAgentCompletionRequested);
		function onAgentRequestResolved(e: Event) {
			const requestId = (e as CustomEvent).detail?.requestId;
			if (typeof requestId === "string") endAgentAsk(requestId);
		}
		window.addEventListener("rpc:agentRequestResolved", onAgentRequestResolved);

		// The push above is a one-shot event, so a client that was not listening for
		// it — starting up, or a transport that dropped and came back without a
		// page reload — would never see that dialog. Ask what is still pending on
		// connect and on every reconnect. `showing` dedups, so an offer already on
		// its task is untouched.
		function replayPending() {
			const listedAt = Date.now();
			api.request.listPendingCompletionRequests({}).then((pending) => {
				// A resolution pushed while the transport was down never arrived.
				retainAgentAsks(pending.map((request) => request.requestId), listedAt);
				// No host to wait for: an offer lives in a store, not in ConfirmHost.
				for (const request of pending) void showCompletionDialog(request);
			}).catch((err) => console.error("listPendingCompletionRequests failed:", err));
		}
		replayPending();
		const onRpcStatus = (e: Event) => {
			if ((e as CustomEvent).detail?.state === "connected") replayPending();
		};
		window.addEventListener(RPC_STATUS_EVENT, onRpcStatus);

		return () => {
			window.removeEventListener("rpc:agentCompletionRequested", onAgentCompletionRequested);
			window.removeEventListener("rpc:agentRequestResolved", onAgentRequestResolved);
			window.removeEventListener(RPC_STATUS_EVENT, onRpcStatus);
		};
	}, [dispatch, navigate, t, keepsTaskFolder, routeAfterCompletedHere]);

	// Agent-initiated CANCELLATION and RESET requests. Same blocked-CLI contract as the
	// completion effect above, deliberately its own dialog: cancelling throws the
	// worktree and everything uncommitted in it away, so the prompt is red from
	// border to badge, Cancel is autofocused, and the local git check is streamed
	// in with the confirm button gated until it settles — a mis-click cannot get
	// past a warning that has not arrived yet.
	useEffect(() => {
		const showing = cancellationDialogsShowingRef.current;
		// Cancellation and reset both destroy the worktree, so they share this
		// red dialog; each keeps its own channel, copy and answer RPC.
		const kinds = [
			{
				event: "rpc:agentCancellationRequested",
				toStatus: "cancelled" as const,
				copy: { title: "app.agentCancellationTitle", message: "app.agentCancellationMessage", confirm: "app.agentCancellationConfirm", cancel: "app.agentCancellationCancel" } as const,
				folderCopy: { title: "app.agentCancellationTitle", message: "app.agentCancellationMessageFolder", confirm: "app.agentCancellationConfirmFolder", cancel: "app.agentCancellationCancel" } as const,
				fromTaskCopy: { title: "app.agentCancellationTitleFromTask", intro: "app.agentCancellationIntroFromTask", boardTitle: "app.agentCancellationTitleFromBoard", boardIntro: "app.agentCancellationIntroFromBoard", effect: "app.agentCancellationEffect", folderEffect: "app.agentCancellationEffectFolder", ownIntro: "app.agentCancellationIntro" } as const,
				listPending: () => api.request.listPendingCancellationRequests({}),
				respond: (params: { requestId: string; approved: boolean; attachedRepo: string | null }) => api.request.respondToAgentCancellationRequest(params),
			},
			{
				event: "rpc:agentResetRequested",
				toStatus: "todo" as const,
				copy: { title: "app.agentResetTitle", message: "app.agentResetMessage", confirm: "app.agentResetConfirm", cancel: "app.agentResetCancel" } as const,
				folderCopy: { title: "app.agentResetTitle", message: "task.confirmResetMessageVirtual", confirm: "app.agentResetConfirm", cancel: "app.agentResetCancel" } as const,
				// Reset copy already says "a dev3 command" asks, so it needs no other-task wording.
				fromTaskCopy: null,
				listPending: () => api.request.listPendingResetRequests({}),
				respond: (params: { requestId: string; approved: boolean; attachedRepo: string | null }) => api.request.respondToAgentResetRequest(params),
			},
		];
		type DialogKind = (typeof kinds)[number];

		async function showDestructiveDialog(kind: DialogKind, pushed: {
			requestId: string;
			taskId: string;
			projectId: string;
			taskTitle: string;
			subject?: TaskDialogSubject;
			branchKept?: boolean;
			reason?: ApprovalReason;
			requester?: ApprovalRequester;
			notRunning?: boolean;
			nothingToDestroy?: boolean;
			batch?: ApprovalBatch;
		}) {
			await whenSensitiveProjectsKnown();
			const request = maskSilencedRequester(pushed);
			const { requestId, taskId, projectId, taskTitle, subject, branchKept } = request;
			if (request.batch && addBatchRow({
				requestId, kind: kind.toStatus === "cancelled" ? "cancel" : "reset", batch: request.batch, taskId, projectId, taskTitle, subject,
				requester: request.requester, reason: request.reason, nothingToDestroy: request.nothingToDestroy,
			})) return;
			if (showing.has(requestId)) return;
			showing.add(requestId);
			let approved = false;
			const abort = createAgentRequestAbort(requestId);
			if (abort.signal.aborted) {
				abort.cleanup();
				showing.delete(requestId);
				return;
			}
			// Without the git workflow nothing is deleted: the folder outlives the task.
			const copy = keepsTaskFolder(projectId, subject) ? kind.folderCopy : kind.copy;
			// The repo the check covered: only it is reported back as approved, and none if the check never succeeded.
			let checkedAttachedRepo: string | null = null;
			try {
				const expectedAttachedRepo = subject?.attachedRepo ?? null;
				const unsaved = api.request.getUnsavedWork({ taskId, projectId, expectedAttachedRepo }).then((status) => {
					checkedAttachedRepo = expectedAttachedRepo;
					return status;
				});
				const fromTask = request.requester && kind.fromTaskCopy && subject?.seqLabel ? { copy: kind.fromTaskCopy, ...approvalRequesterVars(request.requester, { ...subject, taskId }, projectId) } : null;
				// No bar to wait on: a task link opens behind the dialog, which stays unanswered.
				const taskLinks = fromTask ? approvalDialogLinks(fromTask.links, t) : undefined;
				const nothingToDestroy = request.nothingToDestroy && kind.fromTaskCopy ? t("app.approvalNothingToDestroy") : "";
				// Reset copy has its own wording for the task state, so only cancellation adds this line.
				const notRunning = request.notRunning && kind.fromTaskCopy ? t("app.approvalTargetNotRunning") : "";
				approved = await confirm({
					title: fromTask ? t(fromTask.crossBoard ? fromTask.copy.boardTitle : fromTask.copy.title, fromTask.vars) : t(copy.title),
					message: (fromTask
						? `${t(fromTask.crossBoard ? fromTask.copy.boardIntro : fromTask.copy.intro, fromTask.vars)}${notRunning && ` ${notRunning}`}\n\n${nothingToDestroy || t(copy === kind.copy ? fromTask.copy.effect : fromTask.copy.folderEffect)}`
						: nothingToDestroy && kind.fromTaskCopy
							? `${t(kind.fromTaskCopy.ownIntro)}${notRunning && ` ${notRunning}`}\n\n${nothingToDestroy}`
							: t(branchKept && copy === kind.copy && kind.toStatus === "todo" ? "app.agentResetMessageBranchKept" : copy.message) + (notRunning && `\n\n${notRunning}`))
						+ (subject?.attachedRepoInFolder ? `\n\n${t("task.attachedWorktreeNote")}` : ""),
					info: taskDialogInfoFromSubject(taskTitle, projectId, subject, taskId),
					...(request.reason ? { reason: request.reason } : {}),
					...(taskLinks ? { taskLinks, ...(request.reason?.from && taskLinks.from ? { reasonFrom: taskLinks.from } : {}) } : {}),
					confirmLabel: t(nothingToDestroy ? kind.folderCopy.confirm : copy.confirm),
					cancelLabel: t(copy.cancel),
					danger: true,
					tone: "danger",
					agentInitiated: true,
					deferred: {
						pending: t("task.checkingBranchState"),
						unknown: t("task.branchStateUnknown"),
						gateConfirm: true,
						promise: unsaved.then((status) => unsavedWorkWarning(status, t)),
					},
					signal: abort.signal,
				});
			} catch (err) {
				console.error(`[App] confirm (${kind.event}) failed:`, err);
			} finally {
				abort.cleanup();
				showing.delete(requestId);
			}
			if (abort.signal.aborted) return;
			if (approved) {
				// Leave the task's view BEFORE the worktree is destroyed, same as the
				// completion path.
				const openMode = getTaskOpenMode();
				const dest = routeAfterTaskClosed(routeRef.current, taskId, openMode);
				if (dest) navigate(dest);
				dispatch({ type: "clearBell", taskId });
				trackEvent("task_moved", { to_status: kind.toStatus, agent_requested: true });
			}
			kind.respond({ requestId, approved, attachedRepo: checkedAttachedRepo }).catch((err) =>
				console.error(`[App] answering ${kind.event} failed:`, err),
			);
		}

		const listeners = kinds.map((kind) => {
			const onRequested = (e: Event) => { void showDestructiveDialog(kind, (e as CustomEvent).detail); };
			window.addEventListener(kind.event, onRequested);
			return { kind, onRequested };
		});

		// Replayed on connect AND on every reconnect, for the same reason as the
		// completion dialogs: the push is one-shot, so a transport that dropped
		// while the request was created leaves nothing on screen.
		function replayPending() {
			for (const kind of kinds) {
				kind.listPending().then(async (pending) => {
					if (pending.length === 0) return;
					if (!await whenConfirmHostMounted()) {
						console.error(`[App] pending ${kind.event} dialogs skipped — ConfirmHost never mounted`);
						return;
					}
					for (const request of pending) void showDestructiveDialog(kind, request);
				}).catch((err) => console.error(`listPending (${kind.event}) failed:`, err));
			}
		}
		replayPending();
		const onRpcStatus = (e: Event) => {
			if ((e as CustomEvent).detail?.state === "connected") replayPending();
		};
		window.addEventListener(RPC_STATUS_EVENT, onRpcStatus);

		return () => {
			for (const { kind, onRequested } of listeners) window.removeEventListener(kind.event, onRequested);
			window.removeEventListener(RPC_STATUS_EVENT, onRpcStatus);
		};
	}, [dispatch, navigate, t, keepsTaskFolder]);

	// An agent wants to set another task running. Queued, never stacked: two
	// agents can ask at once, and overlapping dialogs would make the user answer
	// the wrong one. The head of the queue is on screen; the rest wait their turn.
	useEffect(() => {
		const resolvedRequestIds = new Set<string>();
		function onAgentLaunchRequested(e: Event) {
			const request = (e as CustomEvent).detail as AgentLaunchRequest;
			if (resolvedRequestIds.has(request.requestId)) return;
			if (request.batch && addBatchRow(launchBatchRow(request, request.batch))) return;
			setAgentRequests((queue) => (
				queue.some((r) => r.requestId === request.requestId) ? queue : [...queue, { ...request, arrivedAt: Date.now() }]
			));
		}
		// Someone answered on another window / the remote browser: drop the request
		// here too, whether it is on screen or still waiting in the queue.
		function onAgentRequestResolved(e: Event) {
			const { requestId } = (e as CustomEvent).detail as { requestId: string };
			resolvedRequestIds.add(requestId);
			setAgentRequests((queue) => queue.filter((r) => r.requestId !== requestId));
		}
		let cancelled = false;
		function restoreLaunchRequests() {
			startupRead("pending agent launch requests", () => api.request.getPendingAgentLaunchRequests({}), { isCancelled: () => cancelled }).then((requests) => {
				if (cancelled) return;
				const fresh = requests.filter((r) => !resolvedRequestIds.has(r.requestId));
				const single = fresh.filter((r) => !r.batch || !addBatchRow(launchBatchRow(r, r.batch)));
				setAgentRequests((queue) => [...queue, ...single.filter((r) => !queue.some((q) => q.requestId === r.requestId)).map((r) => ({ ...r, arrivedAt: Date.now() }))]);
			}).catch(ignoreStartupReadFailure);
		}
		window.addEventListener(RPC_STATUS_EVENT, restoreLaunchRequests);
		restoreLaunchRequests();
		window.addEventListener("rpc:agentLaunchRequested", onAgentLaunchRequested);
		window.addEventListener("rpc:agentRequestResolved", onAgentRequestResolved);
		return () => {
			cancelled = true;
			window.removeEventListener(RPC_STATUS_EVENT, restoreLaunchRequests);
			window.removeEventListener("rpc:agentLaunchRequested", onAgentLaunchRequested);
			window.removeEventListener("rpc:agentRequestResolved", onAgentRequestResolved);
		};
	}, []);

	useEffect(() => {
		let cancelled = false;
		const resolved = new Set<string>();
		const add = (requests: SecretRequest[]) => setAgentRequests((queue) => [
			...queue, ...requests.filter((request) => !resolved.has(request.requestId) && !queue.some((item) => item.requestId === request.requestId)).map((request) => ({ ...request, arrivedAt: Date.now() })),
		]);
		const restore = () => {
			void startupRead("pending secret requests", () => api.request.listSecretRequests({}), { isCancelled: () => cancelled })
				.then((requests) => { if (!cancelled) add(requests); })
				.catch(ignoreStartupReadFailure);
		};
		const requested = (event: Event) => add([(event as CustomEvent<SecretRequest>).detail]);
		const finished = (event: Event) => {
			const { requestId } = (event as CustomEvent<{ requestId: string }>).detail;
			resolved.add(requestId);
			setAgentRequests((queue) => queue.filter((request) => request.requestId !== requestId));
		};
		window.addEventListener("rpc:secretRequested", requested);
		window.addEventListener("rpc:secretRequestResolved", finished);
		window.addEventListener(RPC_STATUS_EVENT, restore);
		restore();
		return () => {
			cancelled = true;
			window.removeEventListener("rpc:secretRequested", requested);
			window.removeEventListener("rpc:secretRequestResolved", finished);
			window.removeEventListener(RPC_STATUS_EVENT, restore);
		};
	}, []);

	// One answer per row of a batch dialog, over the same RPC its single dialog uses.
	const answerBatchRow = useCallback<BatchAnswer>((row, approved, { attachedRepo }) => {
		const { requestId } = row;
		if (row.kind === "launch") {
			api.request.respondToAgentLaunchRequest({ requestId, approved })
				.catch((err) => console.error("respondToAgentLaunchRequest (batch) failed:", err));
			return;
		}
		const respond = row.kind === "complete" ? api.request.respondToAgentCompletionRequest
			: row.kind === "cancel" ? api.request.respondToAgentCancellationRequest
				: api.request.respondToAgentResetRequest;
		if (approved) trackEvent("task_moved", { to_status: row.kind === "complete" ? "completed" : row.kind === "cancel" ? "cancelled" : "todo", agent_requested: true });
		respond({ requestId, approved, attachedRepo }).catch((err) => console.error(`answering a batch ${row.kind} request failed:`, err));
	}, []);

	// Leave a task's view BEFORE its worktree goes, as the single completion and cancel dialogs do.
	const leaveApprovedBatchTasks = useCallback((rows: BatchRow[]) => {
		const current = routeTaskId(routeRef.current);
		for (const row of rows) {
			if (row.kind === "launch") continue;
			dispatch({ type: "clearBell", taskId: row.taskId });
			if (row.taskId !== current) continue;
			const dest = routeAfterTaskClosed(routeRef.current, row.taskId, getTaskOpenMode());
			if (dest) navigate(dest);
		}
	}, [dispatch, navigate]);

	const respondToLaunchRequest = useCallback((
		request: AgentLaunchRequest & { arrivedAt: number },
		approved: boolean,
		launch?: AgentLaunchChoice,
	) => {
		const { requestId } = request;
		setAgentRequests((queue) => queue.filter((r) => r.requestId !== requestId));
		if (approved && !request.spawn && !request.resume && !request.sessionAction) {
			trackEvent("task_moved", { to_status: "in-progress", agent_requested: true });
			const variantCount = launch?.variants.length ?? 1;
			if (variantCount > 1) trackEvent("task_spawned", { agent_requested: true, variant_count: variantCount });
		}
		api.request.respondToAgentLaunchRequest({
			requestId,
			approved,
			...(approved && launch ? { launch } : {}),
		}).catch((err) => {
			console.error("respondToAgentLaunchRequest failed:", err);
			if (!approved || request.spawn || !launch) return;
			// Refused before anything started, and the asker still waits: the dialog comes back with what the user picked.
			toast.error(String((err as Error)?.message ?? err));
			setAgentRequests((queue) => (queue.some((r) => r.requestId === requestId) ? queue : [{ ...request, draft: launch }, ...queue]));
		});
	}, []);

	// Open the in-app About dialog when the native menu's "About" item is clicked.
	useEffect(() => {
		function onShowAbout(e: Event) {
			const { version, buildChannel } = (e as CustomEvent).detail as { version: string; buildChannel?: string };
			setAboutVersion(version);
			setAboutBuildChannel(buildChannel ?? null);
		}
		window.addEventListener("rpc:showAbout", onShowAbout);
		return () => window.removeEventListener("rpc:showAbout", onShowAbout);
	}, []);

	// Debug -> Feature Flags: a read-only look at what the app is gating code on.
	useEffect(() => {
		function onShowFeatureFlags() {
			setShowFeatureFlags(true);
		}
		window.addEventListener("rpc:showFeatureFlags", onShowFeatureFlags);
		return () => window.removeEventListener("rpc:showFeatureFlags", onShowFeatureFlags);
	}, []);

	// Debug -> Terminal Performance: the live fps/latency HUD. A toggle, because
	// the menu item is the only way in and the only way back out of it.
	useEffect(() => {
		function onToggle() {
			setShowTerminalPerf((on) => {
				localStorage.setItem(TERMINAL_PERF_KEY, on ? "0" : "1");
				return !on;
			});
		}
		window.addEventListener("rpc:toggleTerminalPerf", onToggle);
		return () => window.removeEventListener("rpc:toggleTerminalPerf", onToggle);
	}, []);

	// Surface the result of a manual "Check for Updates" menu action as a toast.
	// (Available updates flow through rpc:updateAvailable → the header plaque.)
	useEffect(() => {
		function onUpdateCheckOutcome(e: Event) {
			const { status, version, detail } = (e as CustomEvent).detail as {
				status: "none" | "error" | "dev";
				version?: string;
				detail?: string;
			};
			if (status === "dev") {
				toast.info(t("update.devBuildNotice"), { source: "update" });
			} else if (status === "none") {
				toast.info(t("update.upToDateVersion", { version: version ?? "" }), { source: "update" });
			} else {
				toast.error(t("update.checkFailedDetail", { error: detail ?? "" }), { source: "update" });
			}
		}
		window.addEventListener("rpc:updateCheckOutcome", onUpdateCheckOutcome);
		return () => window.removeEventListener("rpc:updateCheckOutcome", onUpdateCheckOutcome);
	}, [t]);

	useEffect(() => {
		function onOpenDeepLink(e: Event) {
			handleDeepLink((e as CustomEvent).detail as DeepLinkNav);
		}
		window.addEventListener("rpc:openDeepLink", onOpenDeepLink);
		return () => window.removeEventListener("rpc:openDeepLink", onOpenDeepLink);
	}, [handleDeepLink]);

	// If this window was reopened by a `dev3://…` deep link while the app sat
	// window-less in the dock, the target is waiting in the backend — pull it on
	// mount (a push would race the listener above; same as consumePendingQuitDialog).
	useEffect(() => {
		const pending = api.request.consumePendingDeepLinkNav?.();
		if (!pending) return;
		pending
			.then((nav) => {
				if (nav) handleDeepLink(nav);
			})
			.catch(() => {});
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	// Report window focus state to the backend (`dev3 ui state`, time tracking,
	// and a notification click leaving an already-focused window alone).
	useEffect(() => {
		const report = (focused: boolean) => {
			// Optional-chained: best-effort telemetry, and some tests mock `api`
			// without this method.
			void api.request.setWindowForeground?.({ focused })?.catch?.(() => { /* best-effort */ });
		};
		const onFocus = () => report(true);
		const onBlur = () => report(false);
		window.addEventListener("focus", onFocus);
		window.addEventListener("blur", onBlur);
		// Sync the initial state on mount (the window may already be focused).
		report(document.hasFocus());
		return () => {
			window.removeEventListener("focus", onFocus);
			window.removeEventListener("blur", onBlur);
		};
	}, []);

	// Report the active project board / task to the backend so its background git
	// pollers poll the on-screen project at full cadence and throttle every
	// off-screen project heavily — the fix for the git-process storm that stalled
	// the main loop when many worktrees were polled blindly.
	useEffect(() => {
		const route = state.route;
		const projectId =
			route.screen === "project" ||
			route.screen === "project-terminal" ||
			route.screen === "task" ||
			route.screen === "project-settings"
				? route.projectId
				: null;
		const taskId = routeTaskId(route);
		onScreen.projectId = projectId;
		onScreen.taskId = taskId;
		void api.request.setActiveContext?.({ projectId, taskId })?.catch?.(() => { /* best-effort */ });
	}, [state.route]);


	// Publish the sensitive ids so surfaces that only know a projectId (tmux
	// sessions, notification payloads) can ask for the privacy verdict.
	useEffect(() => {
		setSensitiveProjectIds(state.projects.filter((p) => p.sensitive).map((p) => p.id), projectsFetched);
		if (!state.loading) releaseSensitiveProjectWaiters();
	}, [state.projects, projectsFetched, state.loading]);

	// Report streamer mode + the sensitive projects so the backend drops the OS
	// notifications no renderer gate can intercept. Streamer mode is per-client
	// localStorage state, so the renderer is its only authority.
	useEffect(() => {
		void api.request.setStreamerPrivacy?.({
			streamerMode: streamerModeOn,
			sensitiveProjectIds: state.projects.filter((p) => p.sensitive).map((p) => p.id),
		})?.catch?.(() => { /* best-effort */ });
	}, [streamerModeOn, state.projects]);

	// A sensitive project must not stay on screen the moment the camera goes on.
	useEffect(() => {
		if (!streamerModeOn) return;
		const projectId = projectIdForRoute(state.route);
		if (!projectId) return;
		if (!state.projects.find((p) => p.id === projectId)?.sensitive) return;
		commitNavigation({ screen: "dashboard" });
		toast.info(t("streamer.projectLocked"), { projectId });
	}, [streamerModeOn, state.route, state.projects, commitNavigation, t]);

	// Notify user when a column-agent launch fails. Built-in AI Review also parks the
	// task in Your Review; a custom column leaves it where it is.
	useEffect(() => {
		function onColumnAgentFailed(e: Event) {
			const payload = (e as CustomEvent).detail as AppRPCSchema["bun"]["messages"]["columnAgentFailed"];
			// Copy is chosen from the failure's structural `reason` and whether the task
			// was moved — never by reading the backend's English error string. Saying
			// where the task ended up is what stops a card moving on its own from
			// reading as "the action did nothing".
			const copy = columnAgentFailureCopy(payload, (status) => t(statusKey(status)));
			toast.error(t(copy.key, copy.params), { background: true, taskId: payload.taskId, projectId: payload.projectId });
		}
		window.addEventListener("rpc:columnAgentFailed", onColumnAgentFailed);
		return () => window.removeEventListener("rpc:columnAgentFailed", onColumnAgentFailed);
	}, []);

	// A board-copy write failed. The backend sends this once per failure streak.
	useEffect(() => {
		const keys = {
			"missing-folder": "boardCopy.failed.missingFolder",
			"not-writable": "boardCopy.failed.notWritable",
			"disk-full": "boardCopy.failed.diskFull",
			"kept-copy": "boardCopy.failed.keptCopy",
			"unsupported-copy": "boardCopy.failed.unsupportedCopy",
			other: "boardCopy.failed.other",
		} as const satisfies Record<BoardCopyFailureReason, TranslationKey>;
		function onBoardCopyFailed(e: Event) {
			const payload = (e as CustomEvent).detail as AppRPCSchema["bun"]["messages"]["boardCopyFailed"];
			if (isProjectSilencedForDisplay(payload.projectId)) return;
			toast.error(t(keys[payload.reason] ?? keys.other, { name: payload.projectName }), { background: true, projectId: payload.projectId });
		}
		window.addEventListener("rpc:boardCopyFailed", onBoardCopyFailed);
		return () => window.removeEventListener("rpc:boardCopyFailed", onBoardCopyFailed);
	}, []);

	// Notify user when background worktree/PTY preparation fails (e.g. empty repo,
	// missing base branch). The task is back in todo, or a refused reopen in its finished column; surface
	// the real error so the user isn't left with a misleading "[session ended]".
	useEffect(() => {
		function onTaskPreparationFailed(e: Event) {
			const { taskId, projectId, taskTitle, error, reopenRefused } = (e as CustomEvent).detail as AppRPCSchema["bun"]["messages"]["taskPreparationFailed"];
			toast.error(t(reopenRefused ? "kanban.taskReopenRefused" : "kanban.taskPreparationFailed", { taskTitle, error: preparationFailureMessage(error, t) }), { background: true, taskId, projectId });
		}
		window.addEventListener("rpc:taskPreparationFailed", onTaskPreparationFailed);
		return () => window.removeEventListener("rpc:taskPreparationFailed", onTaskPreparationFailed);
	}, []);

	// A scheduled run that did not start needs the user, who may be away: it stays until they close it.
	useEffect(() => {
		function onAutomationRunBlocked(e: Event) {
			const { projectId, automationName, block } = (e as CustomEvent<{ projectId: string; automationId: string; automationName: string; block: AutomationBlock }>).detail;
			toast.warning(t("automations.blockedToast", { name: automationName, reason: automationBlockReason(block, t, locale) }), {
				background: true,
				durationMs: Infinity,
				projectId,
				contextDetail: automationName,
				actions: [{ label: t("automations.openAutomations"), onClick: () => navigate({ screen: "project-settings", projectId, tab: "automations" }) }],
			});
		}
		window.addEventListener("rpc:automationRunBlocked", onAutomationRunBlocked);
		return () => window.removeEventListener("rpc:automationRunBlocked", onAutomationRunBlocked);
	}, [t, locale, navigate]);

	// Surface automation occurrences that were missed while the app was offline —
	// missed runs are never silently skipped (scheduler pushes this on startup).
	useEffect(() => {
		function onAutomationRunsMissed(e: Event) {
			const { projectId, automationName, missedCount, caughtUp } = (e as CustomEvent).detail as {
				projectId: string;
				automationId: string;
				automationName: string;
				missedCount: number;
				caughtUp: boolean;
			};
			const message = caughtUp
				? t.plural("automations.missedToastCaughtUp", missedCount, { name: automationName })
				: t.plural("automations.missedToast", missedCount, { name: automationName });
			toast.warning(message, { background: true, projectId, contextDetail: automationName });
		}
		window.addEventListener("rpc:automationRunsMissed", onAutomationRunsMissed);
		return () => window.removeEventListener("rpc:automationRunsMissed", onAutomationRunsMissed);
	}, []);

	// Listen for Cmd+, (Settings menu item)
	useEffect(() => {
		if (!openAddProjectOnDashboard) return;
		if (state.route.screen === "dashboard") {
			setShowAddProjectModal(true);
			setOpenAddProjectOnDashboard(false);
			return;
		}
		if (pendingNavigation === null) {
			setOpenAddProjectOnDashboard(false);
		}
	}, [openAddProjectOnDashboard, pendingNavigation, state.route.screen]);

	useEffect(() => {
		function onNavigateToSettings() {
			navigate({ screen: "settings" });
		}
		window.addEventListener("rpc:navigateToSettings", onNavigateToSettings);
		return () => window.removeEventListener("rpc:navigateToSettings", onNavigateToSettings);
	}, [navigate]);

	useEffect(() => {
		function onOpenCreateTaskModal() {
			openCreateTaskModal();
		}
		window.addEventListener("rpc:openCreateTaskModal", onOpenCreateTaskModal);
		return () => window.removeEventListener("rpc:openCreateTaskModal", onOpenCreateTaskModal);
	}, [openCreateTaskModal]);

	useEffect(() => {
		function onOpenAddProjectModal() {
			openAddProject();
		}
		window.addEventListener("rpc:openAddProjectModal", onOpenAddProjectModal);
		return () => window.removeEventListener("rpc:openAddProjectModal", onOpenAddProjectModal);
	}, [openAddProject]);

	// Listen for View > Gauge Demo menu item
	useEffect(() => {
		function onNavigateToGaugeDemo() {
			navigate({ screen: "gauge-demo" });
		}
		window.addEventListener("rpc:navigateToGaugeDemo", onNavigateToGaugeDemo);
		return () => window.removeEventListener("rpc:navigateToGaugeDemo", onNavigateToGaugeDemo);
	}, [navigate]);

	// Listen for View > Viewport Lab menu item
	useEffect(() => {
		function onNavigateToViewportLab() {
			navigate({ screen: "viewport-lab" });
		}
		window.addEventListener("rpc:navigateToViewportLab", onNavigateToViewportLab);
		return () => window.removeEventListener("rpc:navigateToViewportLab", onNavigateToViewportLab);
	}, [navigate]);

	// QR token consumed — someone connected via the QR code
	const [qrConsumed, setQrConsumed] = useState(false);
	const [qrCountdown, setQrCountdown] = useState(QR_REFRESH_SECONDS);

	useEffect(() => {
		function onQrConsumed() {
			setQrConsumed(true);
			setRemoteUrlCopyState("idle");
		}
		window.addEventListener("rpc:qrTokenConsumed", onQrConsumed);
		return () => window.removeEventListener("rpc:qrTokenConsumed", onQrConsumed);
	}, []);

	// Bring the public Cloudflare tunnel up in the background while the modal is
	// already open, driving the in-modal "starting…" state. Opening Remote Access
	// must never block on this handshake — awaiting it froze the header button.
	const startRemoteTunnel = useCallback(() => {
		setTunnelWanted(true);
		setRemoteAccessActive(true);
		setTunnelStarting(true);
		api.request.getRemoteAccessQR({ tunnel: true }).then((res) => {
			applyRemoteQR(res);
			setTunnelStarting(false);
			setQrCountdown(25);
		}).catch(() => {
			setTunnelStarting(false);
			setRemoteAccessActive(false);
		});
	}, [applyRemoteQR]);

	const closeRemoteQR = useCallback(() => {
		setRemoteQR(null);
		setRemoteUrlCopyState("idle");
		setTunnelStarting(false);
	}, []);

	// Tear the public tunnel down and fall back to the local-network QR. Shared by
	// the toggle and the explicit Stop button so both paths behave identically.
	const stopRemoteTunnel = useCallback(() => {
		setTunnelWanted(false);
		setTunnelStarting(false);
		setRemoteAccessActive(false);
		api.request.stopTunnel().then(() => {
			api.request.getRemoteAccessQR({ tunnel: false }).then((res) => {
				applyRemoteQR(res);
				setQrCountdown(25);
			}).catch(() => {});
		}).catch(() => {});
	}, [applyRemoteQR]);

	// Listen for the Remote Access open request (header button, kebab, native menu)
	useEffect(() => {
		function onShowRemoteQR(e: Event) {
			const detail = (e as CustomEvent<RemoteAccessQRData & { autoStartTunnel?: boolean; tab?: RemoteAccessTab }>).detail;
			if (!detail) return;
			applyRemoteQR(detail);
			setRemoteUrlCopyState("idle");
			setQrConsumed(false); // Reset consumed state when opening fresh QR
			// A share-intent open auto-starts the public tunnel in the background
			// rather than blocking the modal on the handshake.
			const autoStart = detail.autoStartTunnel === true && detail.tunnelBinaryInstalled && detail.tunnelState === "idle";
			const tab = detail.tab ?? loadRemoteAccessTab();
			setRemoteTab(tab);
			tunnelWaitsForTabRef.current = autoStart && tab === "mesh" && meshRef.current !== null;
			if (autoStart && !tunnelWaitsForTabRef.current) {
				startRemoteTunnel();
				return;
			}
			// Sync tunnel checkbox with actual tunnel state
			setTunnelWanted(detail.tunnelState === "connected" || detail.tunnelState === "starting");
			setTunnelStarting(detail.tunnelState === "starting");
		}
		window.addEventListener("rpc:showRemoteAccessQR", onShowRemoteQR);
		return () => window.removeEventListener("rpc:showRemoteAccessQR", onShowRemoteQR);
	}, [applyRemoteQR, startRemoteTunnel]);

	const selectRemoteTab = useCallback((tab: RemoteAccessTab) => {
		setRemoteTab(tab);
		if (tab !== "browser" || !tunnelWaitsForTabRef.current) return;
		tunnelWaitsForTabRef.current = false;
		startRemoteTunnel();
	}, [startRemoteTunnel]);

	// Auto-refresh QR code every 60 seconds while modal is open (JWT tokens expire in 65s)
	// After a QR is consumed, keep polling without visually rotating the token:
	// a recovered Quick Tunnel gets a new hostname, and the open modal must
	// reactivate with that new URL instead of staying green on a dead domain.
	const qrModalOpen = remoteQR !== null;
	const tunnelWantedRef = useRef(tunnelWanted);
	tunnelWantedRef.current = tunnelWanted;
	const qrConsumedRef = useRef(qrConsumed);
	qrConsumedRef.current = qrConsumed;
	const remoteQRRef = useRef(remoteQR);
	remoteQRRef.current = remoteQR;
	// Preserve the chosen interface/IP across the 60s token refresh — without
	// this, picking a host would snap back to the auto-pick on the next tick.
	const selectedHostRef = useRef<string | undefined>(undefined);
	selectedHostRef.current = remoteQR?.selectedHost;
	useEffect(() => {
		if (!qrModalOpen) return;
		setQrCountdown(QR_REFRESH_SECONDS);
		let counter = QR_REFRESH_SECONDS;
		let refreshInFlight = false;
		const tick = setInterval(() => {
			counter -= 1;
			if (counter <= 0) {
				counter = QR_REFRESH_SECONDS;
				const host = tunnelWantedRef.current ? undefined : selectedHostRef.current;
				if (!refreshInFlight) {
					refreshInFlight = true;
					api.request.getRemoteAccessQR({ tunnel: tunnelWantedRef.current, host }).then((next) => {
						const current = remoteQRRef.current;
						let hostnameChanged = false;
						if (current?.tunnelState === "connected" && next.tunnelState === "connected") {
							try {
								hostnameChanged = new URL(current.accessUrl).hostname !== new URL(next.accessUrl).hostname;
							} catch {
								hostnameChanged = current.accessUrl !== next.accessUrl;
							}
						}
						if (!qrConsumedRef.current || hostnameChanged) {
							applyRemoteQR(next);
							if (hostnameChanged) setQrConsumed(false);
						} else {
							setRemoteAccessActive(isRemoteTunnelActive(next.tunnelState));
						}
					}).catch(() => {}).finally(() => {
						refreshInFlight = false;
					});
				}
			}
			if (!qrConsumedRef.current) setQrCountdown(counter);
		}, 1000);
		return () => clearInterval(tick);
	}, [applyRemoteQR, qrModalOpen]);

	// Track page views on route changes. The path names the screen only — no
	// project or task identifier goes into it (see AnalyticsLocation).
	useEffect(() => {
		// Moving between settings pages stays one visit.
		if (state.route.screen !== "settings" || pageScreen.name !== "settings") trackPageView(state.route);
		pageScreen.name = state.route.screen;
	}, [state.route]);

	// Escape: navigate back from settings screens
	// (skipped when a terminal has focus — Escape must reach the shell)
	useGlobalShortcut(
		(e) => {
			if (e.key !== "Escape") return;
			// Help mode owns Escape while active — HelpOverlay (or its open card)
			// consumes it; navigating away at the same time would double-act.
			if (helpMode) return;
			const terminalEl = document.querySelector('[data-terminal="true"]');
			if (terminalEl?.contains(document.activeElement)) return;
			const { route } = state;
			if (route.screen === "agent-traffic") {
				// The overlay dismissed on Escape and this screen inherits the reflex:
				// step back to where the user opened it from, or home if it was a
				// restored session with nothing behind it.
				e.preventDefault();
				if (canGoBack(state)) dispatch({ type: "goBack" });
				else navigate({ screen: "dashboard" });
			} else if (route.screen === "settings") {
				e.preventDefault();
				// One level at a time: an agent's page steps back to the list of agents first.
				if (settingsLocation(route).agentId) navigate(AGENTS_SETTINGS_ROUTE, { replace: true });
				// Opened from a task, by a link in its chat above all: back to that place, not home.
				else if (canGoBack(state) && routeTaskId(state.routeHistory[state.historyIndex - 1])) dispatch({ type: "goBack" });
				else navigate({ screen: "dashboard" });
			} else if (route.screen === "project-settings") {
				e.preventDefault();
				navigate({ screen: "project", projectId: route.projectId });
			} else if (route.screen === "project-terminal") {
				e.preventDefault();
				navigate({ screen: "project", projectId: route.projectId });
			} else if (route.screen === "project" && (route.activeTaskId || route.taskView)) {
				// Inside a task view Escape belongs to the agent, not to navigation:
				// it is how you interrupt the running agent. The old "step back to
				// the board" branch fired whenever focus was not inside the first
				// [data-terminal] node — a second native pane, a just-clicked header
				// button — and threw the user out mid-interrupt. No preventDefault:
				// the keystroke stays unconsumed so the terminal keeps receiving it.
				return;
			} else if (route.screen === "project") {
				e.preventDefault();
				navigate({ screen: "dashboard" });
			}
		},
		[state, navigate, helpMode],
	);

	if (authFailed) {
		return <RemoteSignIn onSignedIn={() => setAuthFailed(false)} />;
	}

	// Requirements check failed \u2014 a real, actionable screen; keep it ahead of the
	// generic bootstrap loader.
	if (reqStatus === "failed") {
		// The host has to come along: this screen returns early, and its "Browse…"
		// button would otherwise queue a picker request nothing ever renders.
		return (
			<>
				<RequirementsCheck
					results={reqResults}
					checking={reqChecking}
					onRefresh={checkRequirements}
					onRefreshResults={refreshResults}
				/>
				<FolderPickerHost />
			</>
		);
	}

	if (reqStatus === "checking" || state.loading) {
		// In remote mode a not-yet-connected socket is the real reason the bootstrap
		// hangs, so surface that phase first; otherwise name the local step.
		const remote = isRemote();
		const connectionStuck = remote && rpcState !== "connected" && rpcState !== "auth-failed";
		const phase: BootPhase = connectionStuck
			? rpcState === "authenticating"
				? "authenticating"
				: rpcState === "connecting"
					? "connecting"
					: "reconnecting" // "reconnecting" | "closed"
			: reqStatus === "checking"
				? "checking"
				: "loading";

		const onBootRetry = () => {
			if (connectionStuck) {
				reconnectRpc();
				return;
			}
			if (reqStatus !== "passed") {
				void checkRequirements();
				return;
			}
			void loadProjects();
		};

		return <BootstrapScreen phase={phase} onRetry={onBootRetry} />;
	}

	const { route } = state;

	// Screen-reader heading for the current route — gives AT users an h1 to orient by.
	const routeH1 = (() => {
		switch (route.screen) {
			case "dashboard": return t("dashboard.screenTitle");
			case "project":
			case "project-terminal":
			case "project-settings": {
				const proj = state.projects.find((p) => p.id === route.projectId);
				return proj?.name ?? "";
			}
			case "task": {
				const task = state.currentProjectTasks.find((task) => task.id === route.taskId);
				return task ? getTaskTitle(task) : "";
			}
			case "settings": return t("settings.screenTitle");
			case "changelog": return t("changelog.screenTitle");
			case "stats": return t("stats.title");
			case "sessions": return t("sessions.title");
			case "library": return t("library.title");
			case "agent-traffic": return t("traffic.label");
			default: return "";
		}
	})();

	const createTaskProject = createTaskProjectId
		? state.projects.find((project) => project.id === createTaskProjectId) ?? null
		: null;
	// On a space board the field offers the space's members and nothing else: work
	// started from this board cannot land outside the space by a mis-click.
	const createTaskSpaceId = routeSpaceId(state.route);
	const createTaskSpace = createTaskSpaceId ? appSpaces.find((sp) => sp.id === createTaskSpaceId) ?? null : null;
	const createTaskProjects = createTaskSpace
		? state.projects.filter((p) => createTaskSpace.projectIds.includes(p.id))
		: state.projects;
	// While the public tunnel is still coming up, the QR and the URL still point at
	// the LAN address. Scanned from another network that link just fails, so publish
	// nothing until the tunnel hostname lands.
	const tunnelUrlPending = remoteQR !== null
		&& tunnelWanted
		&& remoteQR.tunnelBinaryInstalled
		&& (tunnelStarting || remoteQR.tunnelState === "starting");
	const localNetworkOff = remoteQR?.serverStatus?.localNetwork === "off";
	// The public link is then the only address another device can use.
	const noRemoteAddress = localNetworkOff
		&& !tunnelUrlPending
		&& remoteQR.tunnelState !== "connected";
	const remoteCopyLabel = qrConsumed
		? "remote.copyUrl"
		: remoteUrlCopyState === "copying"
			? "remote.copyingUrl"
			: remoteUrlCopyState === "copied"
				? "remote.urlCopied"
				: "remote.copyUrl";

	return (
		<div className="h-full w-full flex flex-col">
			{/* Elsewhere this reserves the iOS status-bar inset (viewport-fit=cover); zero height on desktop. */}
			{!mobileBrowser && <div aria-hidden className="shrink-0 bg-base" style={{ height: "env(safe-area-inset-top, 0px)" }} />}
			{terminalImmersiveVisible ? (
				<div className={mobileBrowser ? MOBILE_BROWSER_TOP_BAND : undefined}>
					<TerminalImmersiveChrome onExit={() => setTerminalImmersiveActive(false)} />
				</div>
			) : (
				<header ref={toastClearanceRef} aria-label={t("nav.appHeader")} className={mobileBrowser ? MOBILE_BROWSER_TOP_BAND : undefined}>
					{!isElectrobun && <AppMenuBar context={menuContext} onAction={handleMenuBarAction} />}
					<GlobalHeader
						meshAvailable={mesh !== null}
						route={route}
						projects={state.projects}
						tasks={state.currentProjectTasks}
						agents={agents}
						navigate={navigate}
						goBack={() => dispatch({ type: "goBack" })}
						goForward={() => dispatch({ type: "goForward" })}
						canGoBack={state.historyIndex > 0}
						canGoForward={state.historyIndex < state.routeHistory.length - 1}
						updateVersion={updateVersion}
						updateAnnouncement={updateAnnouncement}
						updateChangelog={updateChangelog}
						remoteAccessActive={remoteAccessActive}
						helpDiscovered={globalSettings.helpModeDiscovered}
						suppressHelpCallout={invitationVisible || firstStartOpen || onFirstCoordinator}
						tourRunning={!!tour}
						digitsFollowSpaces={followSpaces}
					/>
					<AgentLossBanner />
					{ghWarning && (
						<GhWarningBanner
							notInstalled={ghWarning.notInstalled}
							onDismiss={() => setGhWarning(null)}
						/>
					)}
				</header>
			)}
			<main className="flex-1 min-h-0 flex flex-col overflow-hidden">
				{routeH1 && <h1 className="sr-only">{routeH1}</h1>}
				{terminalImmersiveVisible ? renderTerminalImmersiveScreen() : renderScreen()}
			</main>
			<InterfaceOnboarding route={state.route} onVisibilityChange={setInvitationVisible} blocked={helpMode || hintMode || !!tour || terminalImmersiveVisible || !!switcher.session} />
			{!terminalImmersiveVisible && (
			<>
			{switcher.session && (
				<TaskSwitcherOverlay
					session={switcher.session}
					projectById={switcherProjectById}
					onHover={switcher.setIndex}
					onCommit={switcher.commit}
					onCancel={switcher.cancel}
				/>
			)}
			{hintMode && <HintOverlay onExit={() => setHintMode(false)} />}
			{helpMode && (
				<HelpOverlay
					onExit={() => setHelpMode(false)}
					onRunTour={onSandboxBoard ? () => { setHelpMode(false); startTour(FIRST_TASK_TOUR_ID); } : undefined}
				/>
			)}
			{activeTour && tour && !helpMode && (
				<TourOverlay
					tour={activeTour}
					stepIndex={tour.step}
					onStepChange={(step) => setTour({ id: activeTour.id, step })}
					onExit={(completed) => finishTour(activeTour.id, completed)}
				/>
			)}
			{isGoToMode(navPalette) && (
				<GoToPalette
					mode={navPalette}
					onModeChange={(m) => setNavPalette(m)}
					projects={quickSwitch.projects}
					shortcutIndexById={quickSwitch.shortcutIndexById}
					projectById={switcherProjectById}
					taskPorts={state.taskPorts}
					currentTaskId={routeTaskId(state.route)}
					onSelectProject={(projectId) => {
						setNavPalette(null);
						navigateToProject(projectId);
					}}
					onSelectSpace={(spaceId) => {
						setNavPalette(null);
						navigateToSpace(spaceId);
					}}
					onSelectTask={(task) => {
						setNavPalette(null);
						navigate(taskOpenRoute(task.id, task.projectId, getTaskOpenMode(), false));
					}}
					onClose={() => setNavPalette(null)}
				/>
			)}
			{openInPicker && (
				<OpenInPickerModal
					path={openInPicker.path}
					taskId={openInPicker.taskId}
					onClose={() => setOpenInPicker(null)}
				/>
			)}
			{navPalette === "command" && (
				<CommandPaletteModal
					context={{
						hasProject: Boolean(getProjectIdForRoute(state.route)),
						hasTask: Boolean(routeTaskId(state.route)),
						projectId: getProjectIdForRoute(state.route) ?? null,
						taskId: routeTaskId(state.route),
						harnessTask: isHarnessTaskIn(state, routeTaskId(state.route)),
						isVirtual: state.projects.find((p) => p.id === getProjectIdForRoute(state.route))?.kind === "virtual",
						gitless: (() => {
							const project = state.projects.find((p) => p.id === getProjectIdForRoute(state.route));
							return !!project && !hasGitWorkflow(project);
						})(),
						remote: isRemote(),
					}}
					onRun={runCommand}
					onClose={() => closeNavPalette("command")}
				/>
			)}
			{navPalette === "coordinator" && (
				<CoordinatorFinderModal
					projectById={switcherProjectById}
					currentTaskId={routeTaskId(state.route)}
					mru={state.taskMru}
					onSelect={(task) => {
						closeNavPalette("coordinator");
						navigate(taskOpenRoute(task.id, task.projectId, getTaskOpenMode(), false));
					}}
					onClose={() => closeNavPalette("coordinator")}
				/>
			)}
			{showAddProjectModal && (
				<AddProjectModal
					dispatch={dispatch}
					initialSpaceIds={addProjectSpaceIds}
					onGitProjectsAdded={(projects) => projects.forEach((p) => enqueueImportOffer(p, true))}
					onClose={() => {
						setShowAddProjectModal(false);
						setAddProjectSpaceIds([]);
					}}
				/>
			)}
			{importOfferQueue.length > 0 && (
				<ImportConversationsModal
					key={importOfferQueue[0].project.id}
					project={importOfferQueue[0].project}
					autoOffer={importOfferQueue[0].autoOffer}
					onClose={() => setImportOfferQueue((q) => q.slice(1))}
				/>
			)}
			{createTaskProject && (
				<CreateTaskModal
					project={createTaskProject}
					projects={createTaskProjects}
					onProjectChange={(projectId) => {
						if (createTaskSpaceId) rememberProjectForSpace(createTaskSpaceId, projectId);
					}}
					dispatch={dispatch}
					initialText={createTaskInitialText}
					onClose={() => {
						setCreateTaskProjectId(null);
						setCreateTaskInitialText("");
					}}
					onCreateAndRun={(task, project) => {
						setCreateTaskProjectId(null);
						setCreateTaskInitialText("");
						setLaunchModal({ task, targetStatus: "in-progress", project });
					}}
					onOpenAutomations={(project) => {
						setCreateTaskProjectId(null);
						setCreateTaskInitialText("");
						navigate({ screen: "project-settings", projectId: project.id, tab: "automations" });
					}}
				/>
			)}
			{launchModal && (
				<LaunchVariantsModal
					task={launchModal.task}
					project={launchModal.project}
					targetStatus={launchModal.targetStatus}
					agents={agents}
					globalSettings={globalSettings}
					dispatch={dispatch}
					onClose={() => setLaunchModal(null)}
					mode={launchModal.mode}
					initialStartAfter={launchModal.startAfter}
					onGlobalSettingsChange={setGlobalSettings}
				/>
			)}
			{pendingNavigation && (
				<div
					className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 glass-scrim"
					onMouseDown={(e) => {
						if (e.target === e.currentTarget) setPendingNavigation(null);
					}}
				>
					<div className="glass-dialog border border-edge rounded-2xl shadow-2xl w-[26.25rem] p-6 space-y-4">
						<h2 className="text-fg text-lg font-semibold">{t("unsavedChanges.title")}</h2>
						<p className="text-fg-2 text-sm leading-relaxed">{t("unsavedChanges.message")}</p>
						<div className="flex justify-end gap-2 pt-1">
							<button
								onClick={() => setPendingNavigation(null)}
								className="px-4 py-2 text-sm rounded-lg text-fg-2 hover:text-fg hover:bg-overlay-hover transition-colors"
							>
								{t("unsavedChanges.cancel")}
							</button>
							<button
								onClick={() => {
									const { route, options } = pendingNavigation;
									navigationGuardRef.current?.onDiscard();
									navigationGuardRef.current = null;
									setPendingNavigation(null);
									commitNavigation(route, options);
								}}
								className="px-4 py-2 text-sm rounded-lg text-danger hover:bg-danger/10 transition-colors"
							>
								{t("unsavedChanges.discard")}
							</button>
							<button
								onClick={async () => {
									const { route, options } = pendingNavigation;
									if (navigationGuardRef.current) {
										await navigationGuardRef.current.onSave();
									}
									navigationGuardRef.current = null;
									setPendingNavigation(null);
									commitNavigation(route, options);
								}}
								className="px-4 py-2 text-sm rounded-lg bg-accent-fill text-white hover:bg-accent-fill-hover transition-colors"
							>
								{t("unsavedChanges.save")}
							</button>
						</div>
					</div>
				</div>
			)}
			{showQuitDialog && <QuitDialog tasks={state.currentProjectTasks} projects={state.projects} onClose={() => setShowQuitDialog(false)} />}
			{remoteQR && (
				<RemoteAccessDialog
					titleId="remote-access-dialog-title"
					onClose={closeRemoteQR}
					header={(
						<>
							<h2 id="remote-access-dialog-title" className="text-fg text-lg font-semibold">{t(mesh ? "mesh.windowTitle" : "remote.title")}</h2>
							{mesh && <RemoteAccessTabs tab={remoteTab} onSelect={selectRemoteTab} />}
						</>
					)}
					panel={onMeshTab ? <MeshPanel mesh={mesh} onClose={closeRemoteQR} /> : undefined}
					footer={remoteQR.serverStatus && !remoteQR.serverStatus.running ? undefined : (
						<div className="flex items-center justify-center gap-2">
							{!noRemoteAddress && <button
								type="button"
								onClick={async () => {
									if (qrConsumed || tunnelUrlPending || remoteUrlCopyState === "copying") return;
									setRemoteUrlCopyState("copying");
									try {
										await navigator.clipboard.writeText(remoteQR.accessUrl);
										setRemoteUrlCopyState("copied");
										setTimeout(() => setRemoteUrlCopyState("idle"), 2000);
									} catch {
										setRemoteUrlCopyState("idle");
									}
								}}
								disabled={qrConsumed || tunnelUrlPending || remoteUrlCopyState === "copying"}
								aria-label={t(remoteCopyLabel)}
								className={`inline-flex min-w-[7.25rem] items-center justify-center gap-1.5 px-4 py-2 text-sm rounded-lg transition-[background-color,color,transform] active:scale-[0.98] ${qrConsumed || tunnelUrlPending ? "bg-elevated text-fg-3 cursor-not-allowed" : remoteUrlCopyState === "copying" ? "bg-accent-fill text-white cursor-wait" : remoteUrlCopyState === "copied" ? "bg-success-fill text-white hover:bg-success-fill-hover" : "bg-accent-fill text-white hover:bg-accent-fill-hover"}`}
							>
								{remoteUrlCopyState === "copying" && (
									<svg
										className="w-3.5 h-3.5 animate-spin"
										viewBox="0 0 24 24"
										fill="none"
										stroke="currentColor"
										aria-hidden="true"
									>
										<circle cx="12" cy="12" r="9" strokeWidth="3" opacity="0.25" />
										<path d="M21 12a9 9 0 0 1-9 9" strokeWidth="3" strokeLinecap="round" />
									</svg>
								)}
								{remoteUrlCopyState === "copied" && (
									<span
										aria-hidden="true"
										className="leading-none"
										style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
									>
										{"\uF00C"}
									</span>
								)}
								{t(remoteCopyLabel)}
							</button>}
							<button
								type="button"
								onClick={closeRemoteQR}
								className="px-4 py-2 text-sm rounded-lg text-fg-2 hover:text-fg hover:bg-overlay-hover transition-colors"
							>
								{t("remote.close")}
							</button>
						</div>
					)}
				>
					{remoteQR.serverStatus && !remoteQR.serverStatus.running ? (
						// Nothing is listening, so there is no URL and no QR to show — a code
						// minted on port 0 would look scannable and go nowhere.
						<>
							<RemoteAccessDownNotice
								status={remoteQR.serverStatus}
								onOpenSettings={() => {
									closeRemoteQR();
									navigate({ screen: "settings", section: "system" });
								}}
							/>
						</>
					) : (
					<>
						{!noRemoteAddress && (
						<>
						<p className="text-fg-2 text-sm">{t("remote.subtitle")}</p>
						<div className="flex justify-center relative">
							{tunnelUrlPending ? (
								<div
									data-testid="remote-qr-pending"
									className={`${QR_BOX_SIZE} rounded-lg bg-base border border-edge flex flex-col items-center justify-center gap-3 px-4`}
								>
									<svg className="w-7 h-7 animate-spin text-accent" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
										<circle cx="12" cy="12" r="9" strokeWidth="3" opacity="0.25" />
										<path d="M21 12a9 9 0 0 1-9 9" strokeWidth="3" strokeLinecap="round" />
									</svg>
									<span className="text-fg-2 text-sm">{t("remote.qrWaitingTunnel")}</span>
									<span className="text-fg-muted text-xs leading-snug">{t("remote.qrWaitingTunnelHint")}</span>
								</div>
							) : (
								<img src={remoteQR.qrDataUrl} alt="QR Code" className={`${QR_BOX_SIZE} rounded-lg transition-[opacity,filter] duration-500 streamer-private-media ${qrConsumed ? "opacity-20 grayscale" : ""}`} />
							)}
							{qrConsumed && !tunnelUrlPending && (
								<div className="absolute inset-0 flex items-center justify-center">
									<div className="bg-base/90 rounded-lg px-4 py-2">
										<span className="text-accent text-sm font-medium">{t("remote.connected")}</span>
									</div>
								</div>
							)}
						</div>
						{!qrConsumed && !tunnelUrlPending && (
							<div className="flex items-center justify-center gap-2 text-fg-muted text-xs">
								<div className="w-4 h-4 relative">
									<svg className="w-4 h-4 -rotate-90" viewBox="0 0 20 20">
										<circle cx="10" cy="10" r="8" fill="none" stroke="currentColor" strokeWidth="2" opacity="0.2" />
										<circle cx="10" cy="10" r="8" fill="none" stroke="currentColor" strokeWidth="2"
											strokeDasharray={`${(qrCountdown / QR_REFRESH_SECONDS) * 50.3} 50.3`}
											strokeLinecap="round"
											className="transition-[stroke-dasharray] duration-1000 ease-linear"
										/>
									</svg>
								</div>
								<span>{t("remote.refreshIn", { seconds: String(qrCountdown) })}</span>
							</div>
						)}
						{/* Interface picker — choose which local IP the QR/URL points at.
						    Only relevant when the tunnel is off (the tunnel URL is public). */}
						{!tunnelWanted && remoteQR.interfaces && remoteQR.interfaces.length > 0 && (
							<div className="text-left">
								<label htmlFor="remote-iface-select" className="text-fg-2 text-xs">{t("remote.addressLabel")}</label>
								<select
									id="remote-iface-select"
									value={remoteQR.selectedHost ?? ""}
									disabled={qrConsumed}
									onChange={(e) => {
										const host = e.target.value;
										api.request.getRemoteAccessQR({ tunnel: false, host }).then((res) => {
											applyRemoteQR(res);
											setQrCountdown(25);
										}).catch(() => {});
									}}
									className="mt-1 w-full px-2 py-1.5 bg-elevated border border-edge rounded-lg text-fg text-xs outline-none focus:border-accent/40 transition-colors disabled:opacity-40 streamer-private"
								>
									{remoteQR.interfaces.map((iface) => (
										<option key={`${iface.name}-${iface.address}`} value={iface.address}>
											{iface.internal ? `${t("remote.localhostLabel")} · ${iface.address}` : `${iface.name} · ${iface.address}`}
										</option>
									))}
								</select>
							</div>
						)}
						{!tunnelUrlPending && (
							<div className={`bg-base rounded-lg p-3 ${qrConsumed ? "opacity-40" : ""}`}>
								{/* Clamped: a tunnel URL with a sign-in token wraps over seven lines and
								    pushed the action row off screen. The copy button below carries it. */}
								<code
									data-testid="remote-access-url"
									title={remoteQR.accessUrl}
									className={`text-xs break-all line-clamp-2 streamer-private ${qrConsumed ? "text-fg-3" : "text-fg select-all"}`}
								>
									{remoteQR.accessUrl}
								</code>
							</div>
						)}

						{/* A permanent access code is a second, always-open door — say so here,
						    because otherwise it is discoverable only from a CLI command. */}
						{remoteQR.staticCodeActive && (
							<div data-testid="remote-static-code-active" className="bg-base rounded-lg p-3 text-left space-y-1">
								<p className="text-fg text-xs font-semibold">{t("remote.staticCodeActive")}</p>
								<p className="text-fg-3 text-xs leading-snug">{t("remote.staticCodeActiveDesc")}</p>
								{isRemoteTunnelActive(remoteQR.tunnelState) && (
									<p data-testid="remote-static-code-tunnel-warning" className="text-warning-strong text-xs leading-snug">
										{t("remote.staticCodeTunnelWarning")}
									</p>
								)}
								{remoteQR.signInLink && (
									<>
										<p className="text-fg-muted text-xs leading-snug pt-1">{t("remote.signInLinkHint")}</p>
										{/* Copied, never rendered: the link holds the code, and this modal
										    is the one people screenshot to share the QR. */}
										<button
											type="button"
											data-testid="remote-copy-sign-in-link"
											onClick={async () => {
												try {
													await navigator.clipboard.writeText(remoteQR.signInLink!);
													setSignInLinkCopied(true);
													setTimeout(() => setSignInLinkCopied(false), 2000);
												} catch { /* clipboard blocked — nothing copied, nothing claimed */ }
											}}
											className="w-full min-h-8 px-3 py-1.5 rounded-lg border border-edge text-fg-2 text-xs hover:text-fg hover:bg-elevated hover:border-edge-active transition-[color,background-color,border-color,transform] active:scale-[0.96]"
										>
											{t(signInLinkCopied ? "remote.copySignInLinkDone" : "remote.copySignInLink")}
										</button>
									</>
								)}
							</div>
						)}
						</>
						)}

						{localNetworkOff && (
							<RemoteAccessLocalOnlyNotice
								onOpenSettings={() => {
									closeRemoteQR();
									navigate({ screen: "settings", section: "system", anchor: "local-network-access" });
								}}
							/>
						)}

						{/* Tunnel toggle */}
						<div className="bg-base rounded-lg p-3 text-left space-y-2">
							<label className="flex items-center gap-2 cursor-pointer select-none">
								<input
									type="checkbox"
									checked={tunnelWanted}
									onChange={(e) => {
										const want = e.target.checked;
										setTunnelWanted(want);
										if (want && remoteQR.tunnelBinaryInstalled && remoteQR.tunnelState === "idle") {
											startRemoteTunnel();
										} else if (!want && (tunnelStarting || remoteQR.tunnelState === "connected" || remoteQR.tunnelState === "starting")) {
											stopRemoteTunnel();
										}
									}}
									className="accent-accent w-4 h-4"
								/>
								<span className="text-fg text-sm">
									{t(remoteQR.tunnelProvider === "cloudflare" || !remoteQR.tunnelProvider ? "remote.anywhereToggle" : "remote.anywhereToggleCustom")}
								</span>
							</label>

							{tunnelWanted && !remoteQR.tunnelBinaryInstalled && remoteQR.tunnelProvider === "misconfigured" && (
								<div className="text-left space-y-2">
									<p className="text-danger text-xs font-medium">{t("remote.customTunnelEmpty")}</p>
									<p className="text-fg-2 text-xs">{t("remote.customTunnelEmptyHint")}</p>
									<div className="flex items-center gap-4">
										<button
											type="button"
											data-testid="remote-tunnel-settings-link"
											onClick={() => {
												closeRemoteQR();
												navigate({ screen: "settings", section: "system" });
											}}
											className="text-xs text-accent hover:text-accent-emphasis transition-colors"
										>
											{t("remote.tunnelSettingsLink")}
										</button>
										<button
											type="button"
											onClick={() => {
												api.request.getRemoteAccessQR({ tunnel: tunnelWanted }).then((res) => {
													applyRemoteQR(res);
												}).catch(() => {});
											}}
											className="text-xs text-accent hover:text-accent-emphasis transition-colors"
										>
											{t("remote.recheckTunnelBinary")}
										</button>
									</div>
								</div>
							)}

							{tunnelWanted && !remoteQR.tunnelBinaryInstalled && remoteQR.tunnelProvider !== "custom" && remoteQR.tunnelProvider !== "misconfigured" && (
								<div className="text-left space-y-2">
									<p className="text-danger text-xs font-medium">{t("remote.cloudflaredNotFound")}</p>
									<p className="text-fg-2 text-xs">{t("remote.cloudflaredInstallHint")}</p>
									<div className="flex items-center gap-2">
										<code className="flex-1 text-warning-strong bg-warning/10 px-3 py-2 rounded text-xs font-mono break-all select-all">
											{CLOUDFLARED_INSTALL_CMD}
										</code>
										<button
											onClick={() => {
												navigator.clipboard.writeText(CLOUDFLARED_INSTALL_CMD).catch(() => {});
												setCloudflaredCopied(true);
												setTimeout(() => setCloudflaredCopied(false), 2000);
											}}
											className="p-2 rounded hover:bg-elevated transition-colors text-fg-3 hover:text-fg shrink-0"
											aria-label={t("remote.copyCommand")}
											title={t("remote.copyCommand")}
										>
											{cloudflaredCopied ? (
												<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
													<polyline points="20 6 9 17 4 12" />
												</svg>
											) : (
												<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
													<rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
													<path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
												</svg>
											)}
										</button>
									</div>
									{cloudflaredCopied && <p className="text-success text-xs">{t("requirements.copied")}</p>}
									<button
										onClick={() => {
											api.request.getRemoteAccessQR({ tunnel: tunnelWanted }).then((res) => {
												applyRemoteQR(res);
											}).catch(() => {});
										}}
										className="text-xs text-accent hover:text-accent-emphasis transition-colors"
									>
										{t("remote.recheckTunnelBinary")}
									</button>
								</div>
							)}

							{tunnelWanted && remoteQR.tunnelBinaryInstalled && (tunnelStarting || remoteQR.tunnelState === "starting") && (
								<div className="flex items-center gap-2">
									<div className="w-3 h-3 rounded-full bg-accent animate-pulse" />
									<span className="text-fg-3 text-xs">{t("remote.tunnelStarting")}</span>
								</div>
							)}

							{tunnelWanted && remoteQR.tunnelState === "connected" && (
								<div className="flex items-center gap-2">
									<div className="w-2 h-2 rounded-full bg-success" />
									<span className="text-success text-xs">{t("remote.tunnelConnected")}</span>
									<button
										type="button"
										data-testid="remote-stop-tunnel"
										onClick={stopRemoteTunnel}
										title={localNetworkOff ? undefined : t("remote.stopTunnelHint")}
										className="ml-auto min-h-6 px-2 py-1.5 rounded-lg border border-edge text-fg-2 text-xs hover:text-fg hover:bg-elevated hover:border-edge-active transition-[color,background-color,border-color,transform] active:scale-[0.96]"
									>
										{t("remote.stopTunnel")}
									</button>
								</div>
							)}

							{tunnelWanted && remoteQR.tunnelState === "connected" && remoteQR.tunnelProvider !== "custom" && (
								<div className="flex items-start gap-2 rounded-lg bg-warning/10 border border-warning/20 px-2.5 py-2 text-left">
									<span
										aria-hidden="true"
										className="text-warning-strong text-sm leading-none mt-px shrink-0"
										style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
									>
										{"\uF071"}
									</span>
									<p className="text-warning-strong/90 text-xs leading-snug">{t("remote.tunnelPropagationHint")}</p>
								</div>
							)}

							{tunnelWanted && remoteQR.tunnelState === "failed" && (
								<div className="text-left space-y-2">
									<div className="flex items-center gap-2">
										<div className="w-2 h-2 rounded-full bg-danger" />
										<span className="text-danger text-xs">
											{t(remoteQR.tunnelFailureReason === "command-not-found" ? "remote.customTunnelNotFound" : "remote.tunnelFailed")}
										</span>
									</div>
									{remoteQR.tunnelFailureReason === "command-not-found" && (
										<>
											<p className="text-fg-2 text-xs">{t("remote.customTunnelNotFoundHint")}</p>
											<button
												type="button"
												data-testid="remote-tunnel-settings-link-failed"
												onClick={() => {
													closeRemoteQR();
													navigate({ screen: "settings", section: "system" });
												}}
												className="text-xs text-accent hover:text-accent-emphasis transition-colors"
											>
												{t("remote.tunnelSettingsLink")}
											</button>
										</>
									)}
								</div>
							)}
						</div>

						<RemoteAccessExposedPorts />
					</>
					)}
				</RemoteAccessDialog>
			)}
			<StuckPreparationPopover tasks={state.currentProjectTasks} />
			<FolderPickerHost />
			{shortcutsModal.open && (
				<KeyboardShortcutsModal
					tab={shortcutsModal.tab}
					onTabChange={(tab) => setShortcutsModal((s) => ({ ...s, tab }))}
					onClose={() => setShortcutsModal((s) => ({ ...s, open: false }))}
				/>
			)}
			{updatePreviewOpen && <UpdatePopoverSimulatorModal onClose={() => setUpdatePreviewOpen(false)} />}
			{imageViewer && (
				<TaskImageViewer
					taskId={imageViewer.taskId}
					projectId={imageViewer.projectId}
					task={imageTask}
					images={imageViewer.images}
					initialIndex={imageViewer.index}
					newIds={imageViewer.newIds}
					from={imageViewer.from}
					onClose={closeImageViewer}
				/>
			)}
			{aboutVersion && (
				<AboutModal
					version={aboutVersion}
					buildChannel={aboutBuildChannel}
					onClose={() => setAboutVersion(null)}
				/>
			)}
			{showFeatureFlags && <FeatureFlagsModal onClose={() => setShowFeatureFlags(false)} />}
			{showTerminalPerf && (
				<TerminalPerfOverlay
					onClose={() => {
						localStorage.setItem(TERMINAL_PERF_KEY, "0");
						setShowTerminalPerf(false);
					}}
				/>
			)}
			{rosettaWarning && (
				<RosettaWarningModal
					command={rosettaWarning.command}
					kind={rosettaWarning.kind}
					onClose={() => setRosettaWarning(null)}
				/>
			)}
			</>
			)}
			{launchLocationIssue && <LaunchLocationGate issue={launchLocationIssue} />}
			{/* Task panels outlive immersive fullscreen: there they wait parked, still mounted. */}
			<TaskPanelInstances tasks={state.currentProjectTasks} projects={state.projects} diffTaskId={routeTaskId(state.route)} onOpenDiff={openPanelDiff} />
			{/* Agents block on these answers, and confirm() declines when no host is
			    mounted — so the hosts stay up in immersive fullscreen too. */}
			<ConfirmHost onBusyChange={setConfirmBusy} />
			<AttachmentPreviewHost />
			<ExpandedChartHost />
			<CompletionOfferDialogHost ready={settingsLoaded} onOpenTask={openTaskFromCompletionAsk} />
			<AgentBatchRequestHost answer={answerBatchRow} onApproved={leaveApprovedBatchTasks} held={confirmBusy} />
			{/* Answering these is not the user working elsewhere: the next queued request need not wait. */}
			<AgentRequestDialogScope>
				<AutoHibernateSuggestions blocked={!settingsLoaded || confirmBusy || !!pendingAgentRequest} />
				{agentRequestOnScreen && ("env" in agentRequestOnScreen ? (
					<SecretRequestModal key={agentRequestOnScreen.requestId} request={agentRequestOnScreen}
						onDone={() => setAgentRequests((queue) => queue.filter((request) => request.requestId !== agentRequestOnScreen.requestId))} />
				) : (
					<AgentLaunchRequestModal
						key={agentRequestOnScreen.requestId}
						request={agentRequestOnScreen}
						onRespond={(approved, launch) => respondToLaunchRequest(agentRequestOnScreen, approved, launch)}
					/>
				))}
			</AgentRequestDialogScope>
			{/* File preview opens from Cmd/Ctrl+Click in ANY terminal, including the
			    immersive fullscreen one, so it lives outside the chrome conditional. */}
			{filePreview && (
				<FilePreviewModal
					path={filePreview.path}
					line={filePreview.line}
					note={filePreview.note}
					taskId={filePreview.taskId}
					projectId={state.currentProjectTasks.find((candidate) => candidate.id === filePreview.taskId)?.projectId}
					task={state.currentProjectTasks.find((candidate) => candidate.id === filePreview.taskId)}
					onClose={closeFilePreview}
				/>
			)}
			{/* Transport health is not immersive chrome either — a dropped socket must
			    stay visible (and retryable) while the terminal is fullscreen. */}
			<StatusDock />
			{showDiagnostics && <DiagnosticsPanel onClose={() => setShowDiagnostics(false)} />}
			{/* Toasts are transient feedback, not immersive chrome; notification toasts
			    must remain clickable so their handler can exit fullscreen first. */}
			<PushEnrollmentInvite t={t} />
			<ArtifactFreezeNotice t={t} />
			<RunningPeerNotice t={t} />
			<ToastHost onTaskOverflow={handleToastOverflow} resolveOrigin={resolveToastOrigin} isTaskInView={isToastTaskInView} />
		</div>
	);

	function renderTerminalImmersiveScreen() {
		const taskId = routeTaskId(route);
		const projectId = projectIdForRoute(route);
		if (!taskId || !projectId) return null;
		return (
			<TaskWorkspaceView
				projectId={projectId}
				taskId={taskId}
				tasks={state.currentProjectTasks}
				projects={state.projects}
				route={state.route}
				navigate={navigate}
				dispatch={dispatch}
				navigationGuardRef={navigationGuardRef}
				immersive
				isTerminalFullscreen
				onToggleTerminalFullscreen={toggleTerminalImmersive}
				skipCopyModeReset={skipTerminalCopyReset}
				openUnresolvedComments={route.screen === "task" ? route.openUnresolvedComments : undefined}
			/>
		);
	}

	function renderScreen() {
		switch (route.screen) {
			case "dashboard":
				return (
					<DestinationBody
						destination="dashboard"
						props={{
							projects: state.projects,
							dispatch,
							navigate,
							bellCounts: state.bellCounts,
							onOpenAddProject: (spaceIds) => {
								setAddProjectSpaceIds(spaceIds ?? []);
								setShowAddProjectModal(true);
							},
							digitsFollowSpaces: followSpaces,
						}}
					/>
				);
			case "project":
				return (
					<ProjectView
						projectId={route.projectId}
						spaceId={route.spaceId}
						projects={state.projects}
						tasks={state.currentProjectTasks}
						taskSnapshots={state.taskSnapshots}
						dispatch={dispatch}
						route={state.route}
						navigate={navigate}
						bellCounts={state.bellCounts}
						bellReasons={state.bellReasons}
						taskPorts={state.taskPorts}
						taskDevServers={state.taskDevServers}
						taskResourceUsage={state.taskResourceUsage}
						activeTaskId={route.activeTaskId}
						returnToBoardOnActiveTaskClick={globalSettings.returnToBoardOnActiveTaskClick}
						taskView={route.taskView}
						navigationGuardRef={navigationGuardRef}
						isTerminalFullscreen={terminalImmersiveVisible}
						onToggleTerminalFullscreen={toggleTerminalImmersive}
						skipCopyModeReset={skipTerminalCopyReset}
						openUnresolvedComments={route.openUnresolvedComments}
						taskDetailId={route.taskDetailId}
					/>
				);
			case "project-terminal": {
				const proj = state.projects.find((p) => p.id === route.projectId);
				return proj ? (
					<div className="flex-1 min-h-0 flex flex-col">
						<ProjectTerminal
							projectId={route.projectId}
							projectPath={proj.path}
							projectName={proj.name}
							onBack={() => navigate({ screen: "project", projectId: route.projectId })}
							onSessionGone={() => navigate({ screen: "project", projectId: route.projectId }, { replace: true })}
							onEditFolders={() => navigate({ screen: "project-settings", projectId: route.projectId, tab: "project" })}
						/>
					</div>
				) : null;
			}
			case "task":
				return (
					<TaskWorkspaceView
						projectId={route.projectId}
						taskId={route.taskId}
						tasks={state.currentProjectTasks}
						projects={state.projects}
						route={state.route}
						navigate={navigate}
						dispatch={dispatch}
						navigationGuardRef={navigationGuardRef}
						isTerminalFullscreen={terminalImmersiveVisible}
						onToggleTerminalFullscreen={toggleTerminalImmersive}
						skipCopyModeReset={skipTerminalCopyReset}
						openUnresolvedComments={route.openUnresolvedComments}
					/>
				);
			case "project-settings":
				return (
					<ProjectSettings
						projectId={route.projectId}
						projects={state.projects}
						tasks={state.currentProjectTasks}
						dispatch={dispatch}
						navigate={navigate}
						navigationGuardRef={navigationGuardRef}
						initialTab={route.tab}
						initialWorktreeTaskId={route.worktreeTaskId}
					/>
				);
			case "settings":
				return <GlobalSettings route={route} navigate={navigate} />;
			case "changelog":
				return (
					<DestinationBody
						destination="changelog"
						props={{ navigate, goBack: () => dispatch({ type: "goBack" }), canGoBack: state.historyIndex > 0 }}
					/>
				);
			case "stats":
				return (
					<DestinationBody
						destination="stats"
						props={{ navigate, goBack: () => dispatch({ type: "goBack" }), canGoBack: state.historyIndex > 0 }}
					/>
				);
			case "sessions":
				return (
					<DestinationBody
						// A new entry is a new scope: remount so the old scope state does not survive it.
						key={route.scopeProjectId ?? "all"}
						destination="sessions"
						props={{
							projectId: route.scopeProjectId ?? null,
							projectName: state.projects.find((p) => p.id === route.scopeProjectId)?.name ?? null,
							onOpenTask: openTaskFromNotification,
						}}
					/>
				);
			case "library":
				return (
					<DestinationBody
						key={route.scopeProjectId ?? "all"}
						destination="library"
						props={{ projectId: route.scopeProjectId ?? null, onOpenTask: openTaskFromNotification }}
					/>
				);
			case "agent-traffic":
				// The flag effect above navigates away when the beta goes off; rendering
				// nothing here keeps that single frame from showing a screen the user
				// just switched off.
				return agentTrafficOn ? (
					<DestinationBody
						destination="agent-traffic"
						props={{
							projectId: route.scopeProjectId ?? null,
							focus:
								route.focusTaskId && route.focusProjectId
									? { taskId: route.focusTaskId, projectId: route.focusProjectId }
									: null,
							onOpenTask: openTaskFromNotification,
						}}
					/>
				) : null;
			case "gauge-demo":
				return <GaugeDemo navigate={navigate} />;
			case "viewport-lab":
				return <ViewportLab navigate={navigate} />;
			case "native-pane-layout-lab":
				return <NativePaneLayoutLab navigate={navigate} />;
			default:
				return null;
		}
	}
}

export default App;
