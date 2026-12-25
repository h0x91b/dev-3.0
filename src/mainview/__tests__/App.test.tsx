import { act, cleanup, fireEvent, render, screen, waitFor, within, renderHook } from "@testing-library/react";
import { startAutoClock } from "../../../test-auto-clock";
import { plainTaskLinks } from "../components/TaskSeqLink";
import userEvent from "@testing-library/user-event";
import { agentRequestsHeldForInput, holdUnsolicitedDialogsForViewer, resetUnsolicitedDialogTurn } from "../unsolicited-dialog-turn";
import { resetUserInputActivity } from "../user-input-activity";
import { claimPopup } from "../popup-presence";
import { ARTIFACT_POPUP_RETRY_MS } from "../artifact-popup-gate";
import App from "../App";
import { ATTENTION_BADGES_KEY, writeAttentionBadges } from "../attention-badge-storage";
import { resetBoardUrlForTests } from "../board-url";
import { registerBoardViewCommandHandler, resetBoardViewCommandsForTests } from "../board-views/view-commands";
import { MobileProvider } from "../hooks/useMobile";
import { I18nProvider } from "../i18n";
import type { SecretRequest } from "../../shared/secret-request";

const rpcTransport = vi.hoisted(() => ({ isElectrobun: true }));

vi.mock("../rpc", () => ({
	// These App tests assert the desktop layout; keep the browser menu bar unmounted.
	get isElectrobun() {
		return rpcTransport.isElectrobun;
	},
	getRpcConnectionState: vi.fn(() => "connected"),
	getRoundTripProbe: vi.fn(() => null),
	reconnectRpc: vi.fn(),
	api: {
		request: {
			getSystemMemory: vi.fn().mockResolvedValue(null),
			getAllProjectTasks: vi.fn().mockResolvedValue([]),
			getSystemLoad: vi.fn().mockResolvedValue(null),
			getProjectTerminalState: vi.fn().mockResolvedValue({ running: false, busyCommands: [] }),
			isProjectTerminalRunning: vi.fn().mockResolvedValue(false),
			checkSystemRequirements: vi.fn().mockResolvedValue([]),
			getRosettaWarning: vi.fn().mockResolvedValue(null),
			getLaunchLocationIssue: vi.fn().mockResolvedValue(null),
			getTmuxServerNotice: vi.fn().mockResolvedValue({ versionSkew: null }),
			restartTmuxServer: vi.fn().mockResolvedValue({ ok: true }),
			getTmuxRestartImpact: vi.fn().mockResolvedValue({ taskTerminals: 0, otherSessions: 0, working: [] }),
			checkGhAvailable: vi.fn().mockResolvedValue({ available: true, notInstalled: false }),
			getProjects: vi.fn().mockResolvedValue([]),
			// Opening a project board asks once whether there is anything to import.
			scanImportableConversations: vi.fn().mockResolvedValue({ conversations: [] }),
			markConversationImportOffered: vi.fn().mockResolvedValue({ project: null }),
			getSpaces: vi.fn().mockResolvedValue({ version: 1, spaces: [], order: [] }),
			reorderMixedOrder: vi.fn(() => new Promise(() => {})),
			getLastRoute: vi.fn().mockResolvedValue({ route: null }),
			saveLastRoute: vi.fn().mockResolvedValue(undefined),
			quitApp: vi.fn().mockResolvedValue(undefined),
			requestQuit: vi.fn().mockResolvedValue(undefined),
			consumePendingQuitDialog: vi.fn().mockResolvedValue(false),
			ackQuitDialog: vi.fn().mockResolvedValue(undefined),
			openNewWindow: vi.fn().mockResolvedValue(undefined),
			hideApp: vi.fn().mockResolvedValue(undefined),
			setWindowTitleContext: vi.fn().mockResolvedValue(undefined),
			listTmuxSessions: vi.fn().mockResolvedValue([]),
			getProjectCurrentBranch: vi.fn().mockResolvedValue({ branch: "main", isBaseBranch: true, isDirty: false }),
			pullProjectMain: vi.fn(),
			getPreventSleepState: vi.fn().mockResolvedValue({ enabled: false, available: false, forcedByRemote: false }),
			setPreventSleep: vi.fn(),
			getAgentRateLimits: vi.fn().mockResolvedValue({ generatedAt: 0, snapshots: [] }),
			getProjectClaudeLogin: vi.fn().mockResolvedValue({ configDir: null, identity: null }),
			listAgentAccounts: vi.fn().mockResolvedValue({
				claude: { accounts: [], activeId: null, systemConfigDir: "/home/me/.claude", systemIdentity: null },
				codex: { accounts: [], activeId: null, currentIdentity: null },
			}),
			getAgents: vi.fn().mockResolvedValue([]),
			createTask: vi.fn(),
			renameTask: vi.fn(),
			setTaskLabels: vi.fn(),
			spawnVariants: vi.fn(),
			scheduleTaskLaunch: vi.fn(),
			addAttempts: vi.fn(),
			toggleTaskWatch: vi.fn(),
			getGlobalSettings: vi.fn().mockResolvedValue({
				defaultAgentId: "builtin-claude",
				defaultConfigId: "claude-default",
				taskSortOrder: "oldest-first",
				updateChannel: "stable",
			}),
			// Entering help mode records the one-way discovery flag.
			saveGlobalSettings: vi.fn().mockResolvedValue(undefined),
			moveTask: vi.fn().mockResolvedValue({}),
			openQuickShell: vi.fn().mockResolvedValue({ id: "op-task-1", projectId: "ops-proj" }),
			dismissMergeCompletionPrompt: vi.fn().mockResolvedValue(undefined),
			setTaskManualCompletion: vi.fn().mockResolvedValue(undefined),
			markTaskSharedItemsRead: vi.fn().mockResolvedValue({ id: "updated-task" }),
			listAgentSkills: vi.fn().mockResolvedValue([]),
			respondToAgentCompletionRequest: vi.fn().mockResolvedValue(undefined),
			listPendingCompletionRequests: vi.fn().mockResolvedValue([]),
			listPendingMergeOffers: vi.fn().mockResolvedValue([]),
			respondToAgentCancellationRequest: vi.fn().mockResolvedValue(undefined),
			listPendingCancellationRequests: vi.fn().mockResolvedValue([]),
			respondToAgentResetRequest: vi.fn().mockResolvedValue(undefined),
			listPendingResetRequests: vi.fn().mockResolvedValue([]),
			getUnsavedWork: vi.fn().mockResolvedValue({ insertions: 0, deletions: 0, unpushed: 0, ahead: 0, baseUnreachable: false }),
			getPendingAgentLaunchRequests: vi.fn().mockResolvedValue([]),
			listSecretRequests: vi.fn().mockResolvedValue([]),
			respondToSecretRequest: vi.fn().mockResolvedValue(true),
			respondToAgentLaunchRequest: vi.fn().mockResolvedValue(undefined),
			// The launch dialog reports itself on screen on mount so the bun side
			// restarts its countdown; null means there is no timer to restart.
			markAgentRequestShown: vi.fn().mockResolvedValue({ autoApproveAt: null }),
			checkAgentAvailability: vi.fn().mockResolvedValue([]),
			getRemoteAccessQR: vi.fn().mockResolvedValue({
				qrDataUrl: "data:image/png;base64,test",
				accessUrl: "http://127.0.0.1:1234/?token=test",
				tunnelState: "idle",
				tunnelBinaryInstalled: false,
				tunnelProvider: "cloudflare" as const,
				tunnelFailureReason: null,
				interfaces: [],
				selectedHost: "127.0.0.1",
				staticCodeActive: false,
				signInLink: null,
				serverStatus: { running: true, port: 51473, failure: null },
			}),
			stopTunnel: vi.fn().mockResolvedValue(undefined),
			readArtifactContent: vi.fn().mockResolvedValue({ html: "<p>artifact</p>", assets: [] }),
		},
	},
}));

vi.mock("../analytics", () => ({
	trackPageView: vi.fn(),
	trackEvent: vi.fn(),
	registerAgents: vi.fn(),
	agentNameFromId: vi.fn(() => "unknown"),
}));

vi.mock("../zoom", () => ({
	adjustZoom: vi.fn(),
	applyZoom: vi.fn(),
	ZOOM_STEP: 0.1,
	DEFAULT_ZOOM: 1.0,
	getZoom: vi.fn().mockReturnValue(1.0),
	bootstrapZoom: vi.fn(),
	setMobileDensity: vi.fn(),
	mobileDensityForRoute: vi.fn().mockReturnValue("roomy"),
	ZOOM_CHANGED_EVENT: "zoom-changed",
	MIN_ZOOM: 0.5,
	MAX_ZOOM: 2.0,
}));

vi.mock("../task-sounds", () => ({
	initTaskSoundPlayback: vi.fn(),
	playTaskSound: vi.fn().mockResolvedValue(undefined),
	playTaskSoundFromPush: vi.fn(),
	playTaskCompletionSound: vi.fn(),
	claimTaskCompletionSound: vi.fn(() => ({ clientPlayedSound: false })),
	leaveCompletionSoundBatch: vi.fn(),
	setTaskCompletionSoundEnabled: vi.fn(),
}));

// Mock child screens so they don't trigger their own API calls
vi.mock("../components/Dashboard", () => ({
	default: () => <div data-testid="dashboard-screen" />,
}));
vi.mock("../components/AddProjectModal", () => ({
	default: ({ onClose }: { onClose: () => void }) => (
		<div data-testid="add-project-modal">
			<button onClick={onClose}>Close Add Project</button>
		</div>
	),
}));
vi.mock("../components/GlobalSettings", () => ({
	default: () => <div data-testid="settings-screen" />,
}));
vi.mock("../components/Changelog", () => ({
	default: (_props: { navigate: unknown; goBack: unknown; canGoBack: unknown }) => <div data-testid="changelog-screen" />,
}));
// The screens offer the task dock a real seat, as the workspace pane does, and report whether
// the artifact panel sits in it as a tab.
vi.mock("../components/ProjectView", async () => {
	const { default: TaskDock } = await import("../task-panels/TaskDock");
	const { dockedPanelIds, useTaskDock } = await import("../task-panels/dock-store");
	const { ARTIFACT_PANEL_ID } = await import("../task-panels/artifact-panel");
	function ArtifactDocked({ taskId, children }: { taskId: string; children: (docked: boolean) => React.ReactNode }) {
		return <>{children(dockedPanelIds(useTaskDock(taskId)).includes(ARTIFACT_PANEL_ID))}</>;
	}
	return { default: (props: {
		projectId: string;
		spaceId?: string;
		activeTaskId?: string;
		taskDetailId?: string;
		taskView?: boolean;
		bellCounts?: Map<string, number>;
		bellReasons?: Map<string, string[]>;
		route?: { diff?: unknown };
		dispatch?: (action: { type: string; request?: unknown }) => void;
		navigationGuardRef?: { current: { isDirty: () => boolean; onSave: () => Promise<void> } | null };
	}) => (
		<ArtifactDocked taskId={props.activeTaskId ?? ""}>{(dockArtifact) => (
		<div
			data-testid="project-screen"
			data-project-id={props.projectId}
			data-space-id={props.spaceId ?? ""}
			data-active-task-id={props.activeTaskId ?? ""}
			data-task-detail-id={props.taskDetailId ?? ""}
			data-task-view={props.taskView ? "true" : "false"}
			data-dock-artifact={dockArtifact ? "true" : "false"}
			data-bell-count={String(props.bellCounts?.get("t-overflow") ?? 0)}
			data-bell-reasons={JSON.stringify(props.bellReasons?.get("t-overflow") ?? [])}
		>
			<button data-testid="mock-make-dirty" onClick={() => { if (props.navigationGuardRef) props.navigationGuardRef.current = { isDirty: () => true, onSave: async () => {} }; }} />
			<button data-testid="mock-open-diff" onClick={() => props.dispatch?.({ type: "openTaskDiff", request: { mode: "branch" } })} />
			<button data-testid="mock-close-diff" onClick={() => props.dispatch?.({ type: "closeTaskDiff" })} />
			{props.activeTaskId && <div className="flex"><TaskDock taskId={props.activeTaskId} covered={!!props.route?.diff} canDock /></div>}
		</div>
		)}</ArtifactDocked>
	) };
});
vi.mock("../components/TaskWorkspaceView", async () => {
	const { default: TaskDock } = await import("../task-panels/TaskDock");
	const { dockedPanelIds, useTaskDock } = await import("../task-panels/dock-store");
	const { ARTIFACT_PANEL_ID } = await import("../task-panels/artifact-panel");
	return {
		default: function TaskScreen(props: { taskId: string; immersive?: boolean }) {
			const docked = dockedPanelIds(useTaskDock(props.taskId)).includes(ARTIFACT_PANEL_ID);
			return (
				<div data-testid="task-screen" data-immersive={props.immersive ? "true" : "false"} data-dock-artifact={docked ? "true" : "false"}>
					<div className="flex"><TaskDock taskId={props.taskId} covered={false} canDock={!props.immersive} /></div>
				</div>
			);
		},
	};
});
vi.mock("../components/TaskTerminal", () => ({
	default: () => <div data-testid="task-screen" />,
}));
vi.mock("../components/ProjectSettings", () => ({
	default: () => <div data-testid="project-settings-screen" />,
}));
vi.mock("../components/RequirementsCheck", () => ({
	default: () => <div data-testid="requirements-check" />,
}));
vi.mock("../components/gauges/GaugeDemo", () => ({
	default: () => <div data-testid="gauge-demo-screen" />,
}));
vi.mock("../labs/native-pane/NativePaneLayoutLab", () => ({
	default: () => <div data-testid="native-pane-layout-lab-screen" />,
}));
vi.mock("../components/ProjectTerminal", () => ({
	default: () => <div data-testid="project-terminal-screen" />,
}));
// The screen's own data loading lives in agent-traffic-ui.test.tsx; here only
// its routing matters — including the scope it is handed, since the real screen
// seeds its project filter from this prop and `null` means "all active projects".
vi.mock("../components/agent-traffic/AgentTrafficScreen", () => ({
	default: ({
		projectId,
		focus,
	}: {
		projectId: string | null;
		focus?: { taskId: string; projectId: string } | null;
	}) => (
		<div
			data-testid="agent-traffic-screen"
			data-scope-project-id={projectId ?? ""}
			data-focus-task-id={focus?.taskId ?? ""}
			data-focus-project-id={focus?.projectId ?? ""}
		/>
	),
}));
vi.mock("../components/FilePreviewModal", () => ({
	default: ({ onClose }: { onClose: () => void }) => (
		<div aria-modal="true" data-viewer="file-preview">
			<button type="button" onClick={onClose}>Close file preview</button>
		</div>
	),
}));
vi.mock("../components/TaskImageViewer", () => ({
	default: ({ initialIndex, newIds, onClose }: { initialIndex: number; newIds?: string[]; onClose: () => void }) => (
		<div data-testid="image-viewer" aria-modal="true" data-viewer="image" data-initial-index={initialIndex} data-new-ids={(newIds ?? []).join(",")}>
			<button type="button" onClick={onClose}>Close image viewer</button>
		</div>
	),
}));

import { subscribeTaskTerminalFocus } from "../terminal-focus-request";
import { api } from "../rpc";
import { _resetMixedOrderStore, commitMixedOrder } from "../mixed-order-store";
import { confirm } from "../confirm";
import { offerCompletion, registerCompletionStrip } from "../completion-offers";
import { isBatchRequest, resetAgentBatches } from "../agent-batch-requests";

vi.mock("../completion-offers", async (importOriginal) => ({
	...(await importOriginal<typeof import("../completion-offers")>()),
	offerCompletion: vi.fn().mockResolvedValue(false),
}));

vi.mock("../confirm", () => ({
	confirm: vi.fn().mockResolvedValue(false),
	ConfirmHost: () => <div data-testid="confirm-host" />,
	// The stubbed host is always "mounted" here — the real readiness wait is
	// covered in confirm.test.tsx against the real ConfirmHost.
	whenConfirmHostMounted: vi.fn().mockResolvedValue(true),
}));
import { initTaskSoundPlayback, playTaskSoundFromPush, setTaskCompletionSoundEnabled } from "../task-sounds";
import { adjustZoom, applyZoom, ZOOM_STEP, DEFAULT_ZOOM } from "../zoom";
import { setStreamerMode } from "../streamer-mode";
import { isProjectMaskedForDisplay, useProjectPrivacy } from "../sensitive-projects";
import type { Project } from "../../shared/types";
import { setAgentTrafficEnabledForTests, syncAgentTrafficFromGlobalSettings } from "../agent-traffic-flag";
import { OPEN_AGENT_TRAFFIC_LOG_EVENT, openAgentTrafficLog } from "../agent-traffic-events";
import { RPC_STATUS_EVENT } from "../diagnostics";
import { useTerminalFullWidth } from "../terminal-width";
import { installTaskPanelBuiltins } from "../task-panels/__tests__/install-builtins";
import { LAUNCH_REQUESTED_EVENT, TASK_CLOSED_EVENT, moveTaskToStatus, type LaunchRequestedDetail } from "../utils/moveTaskToStatus";

const mockedAdjustZoom = vi.mocked(adjustZoom);

const mockedApplyZoom = vi.mocked(applyZoom);

async function renderApp() {
	render(
		<I18nProvider>
			<App />
		</I18nProvider>,
	);
	await waitFor(() =>
		expect(
			screen.queryByTestId("dashboard-screen")
			|| screen.queryByTestId("project-screen")
			|| screen.queryByTestId("task-screen")
			|| screen.queryByTestId("settings-screen")
			|| screen.queryByTestId("project-settings-screen")
			|| screen.queryByTestId("project-terminal-screen"),
		).toBeInTheDocument(),
	);
	// A screen testid appears at commit time, which can precede React flushing the
	// passive effects that register App's window `rpc:*` listeners. Draining them
	// here keeps every test that dispatches a synthetic push message deterministic —
	// an event fired into that window is lost outright, not merely late.
	await act(async () => {
		await Promise.resolve();
	});
}

class FakeWebNotification {
	static permission: NotificationPermission = "granted";
	static instances: FakeWebNotification[] = [];
	onclick: (() => void) | null = null;
	close = vi.fn();

	constructor(
		public title: string,
		public options?: NotificationOptions,
	) {
		FakeWebNotification.instances.push(this);
	}
}

const realNavigator = globalThis.navigator;

/**
 * Fake the platform `isMac()` reads. The shortcut chain is platform-exact for
 * the combos the terminal owns (⌘Q/⌘H/⌘N/⌘P/⌘K/⌘[/⌘G), so a test asserting a
 * ⌘ or a Ctrl combo has to state which OS it is on.
 */
function fakePlatform(os: "mac" | "linux") {
	const value =
		os === "mac"
			? { platform: "MacIntel", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" }
			: { platform: "Linux x86_64", userAgent: "Mozilla/5.0 (X11; Linux x86_64)" };
	Object.defineProperty(globalThis, "navigator", { value, writable: true, configurable: true });
}

/** ⌘/g + digit from a task view looks the target's coordinator up first; let that land. */
async function settleDigitJump() {
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

/** The next board read finds an ordinary active task on each of these projects. */
function boardsWithWork(...projectIds: string[]) {
	vi.mocked(api.request.getAllProjectTasks).mockResolvedValueOnce(
		projectIds.map((projectId) => ({
			projectId,
			tasks: [{ id: `w-${projectId}`, seq: 1, projectId, title: "work", status: "in-progress" }],
			todoCount: 0,
		})) as never,
	);
}

describe("App keyboard shortcuts", () => {
	beforeEach(() => {
		// These assert the DESKTOP keymap (⌘Q, ⌘N, zoom, ⌘1–9). happy-dom looks like
		// a browser to `isRemote()`, where those combos are dropped/aliased, so fake
		// the Electrobun webview flag. Safe here because rpc is mocked (above).
		(window as Window & { __electrobunWebviewId?: number }).__electrobunWebviewId = 1;
		rpcTransport.isElectrobun = true;
		// The ⌘ combos below are the macOS keymap — happy-dom is not a Mac.
		fakePlatform("mac");
		vi.clearAllMocks();
		vi.mocked(api.request.checkSystemRequirements).mockResolvedValue([]);
		vi.mocked(api.request.getProjects).mockResolvedValue([]);
		vi.mocked(api.request.getLastRoute).mockResolvedValue({ route: null });
		vi.mocked(api.request.listTmuxSessions).mockResolvedValue([]);
	});

	afterEach(() => {
		Object.defineProperty(globalThis, "navigator", { value: realNavigator, writable: true, configurable: true });
	});

	describe("a board named in the URL", () => {
		const projects = ["p1", "p2"].map((id) => ({ id, name: id, path: `/tmp/${id}`, setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "2025-01-01T00:00:00Z", labels: [] }));
		const lastRoute = (projectId: string) => vi.mocked(api.request.getLastRoute).mockResolvedValue({ route: JSON.stringify({ screen: "project", projectId, activeTaskId: "t1" }) });
		const shown = () => screen.getByTestId("project-screen");

		beforeEach(() => {
			window.history.replaceState(null, "", "/?project=p1&view=demo%3Amain");
			resetBoardUrlForTests();
			vi.mocked(api.request.getProjects).mockResolvedValue(projects as never);
		});
		afterEach(() => {
			vi.restoreAllMocks();
			window.history.replaceState(null, "", "/");
			resetBoardUrlForTests();
		});

		it("wins over the last route on a visit", async () => {
			lastRoute("p2");
			await renderApp();
			expect(shown()).toHaveAttribute("data-project-id", "p1");
		});

		it("comes back to the task open on that board after a reload, but not to another project", async () => {
			vi.spyOn(performance, "getEntriesByType").mockReturnValue([{ type: "reload" }] as never);
			lastRoute("p1");
			await renderApp();
			expect(shown()).toHaveAttribute("data-active-task-id", "t1");
			cleanup();
			resetBoardUrlForTests();
			lastRoute("p2");
			await renderApp();
			expect(shown()).toHaveAttribute("data-project-id", "p1");
		});
	});

	describe("launch-location gate", () => {
		const issue = {
			kind: "disk-image" as const,
			bundlePath: "/Volumes/dev-3.0/dev-3.0.app",
			volumePath: "/Volumes/dev-3.0",
			destination: "/Applications/dev-3.0.app",
			reason: "read-only",
		};

		afterEach(() => {
			vi.mocked(api.request.getLaunchLocationIssue).mockResolvedValue(null);
			(window as Window & { __electrobunWebviewId?: number }).__electrobunWebviewId = 1;
		});

		it("blocks the desktop app when it runs from a read-only installer", async () => {
			vi.mocked(api.request.getLaunchLocationIssue).mockResolvedValue(issue);
			await renderApp();
			expect(await screen.findByTestId("launch-location-gate")).toBeInTheDocument();
		});

		it("never asks, or shows it, in a remote browser", async () => {
			delete (window as unknown as Record<string, unknown>).__electrobunWebviewId;
			vi.mocked(api.request.getLaunchLocationIssue).mockResolvedValue(issue);
			await renderApp();
			expect(api.request.getLaunchLocationIssue).not.toHaveBeenCalled();
			expect(screen.queryByTestId("launch-location-gate")).toBeNull();
		});
	});

	it("opens the native pane layout lab from the debug menu action", async () => {
		await renderApp();
		act(() => {
			window.dispatchEvent(new CustomEvent("rpc:menuAction", { detail: { action: "native-pane-layout-lab" } }));
		});
		expect(await screen.findByTestId("native-pane-layout-lab-screen")).toBeInTheDocument();
	});

	// Quit is gated in the bun `before-quit` handler now (covers menu Quit, dock
	// Quit, and the renderer-initiated Cmd+Q). The bun side pushes
	// `rpc:showQuitDialog` to ask the renderer to confirm. Cmd+Q is caught in the
	// renderer (WKWebView swallows the native accelerator) and forwarded to bun
	// via `requestQuit`, which runs the same gate.
	describe("quit confirmation dialog", () => {
		function requestQuitDialog() {
			act(() => {
				window.dispatchEvent(new CustomEvent("rpc:showQuitDialog"));
			});
		}

		it("opens the quit dialog when bun requests it; Escape closes it and stops the countdown", async () => {
			vi.mocked(api.request.quitApp).mockResolvedValue(undefined);
			await renderApp();
			requestQuitDialog();
			expect(screen.getByText("Sessions keep running")).toBeInTheDocument();
			// The ack stops the host from quitting on its own after a bounded wait.
			expect(api.request.ackQuitDialog).toHaveBeenCalledTimes(1);
			await userEvent.keyboard("{Escape}");
			expect(screen.queryByText("Sessions keep running")).not.toBeInTheDocument();
			vi.useFakeTimers();
			try {
				act(() => vi.advanceTimersByTime(15_000));
				expect(api.request.quitApp).not.toHaveBeenCalled();
			} finally {
				vi.useRealTimers();
			}
		});

		it("shows the dialog on mount when a quit is pending (reopened window)", async () => {
			vi.mocked(api.request.consumePendingQuitDialog).mockResolvedValueOnce(true);
			await renderApp();
			expect(await screen.findByText("Sessions keep running")).toBeInTheDocument();
		});

		it("does not show the dialog on mount when no quit is pending", async () => {
			vi.mocked(api.request.consumePendingQuitDialog).mockResolvedValueOnce(false);
			await renderApp();
			expect(screen.queryByText("Sessions keep running")).not.toBeInTheDocument();
		});

		// Cmd+Q is caught in the renderer (no native accelerator reliance); on macOS
		// Ctrl+Q is XON for the terminal, off macOS it is the quit.
		it("Cmd+Q forwards to bun via requestQuit, Ctrl+Q only off macOS", async () => {
			vi.mocked(api.request.requestQuit).mockResolvedValue(undefined);
			await renderApp();
			await userEvent.keyboard("{Control>}q{/Control}");
			expect(api.request.requestQuit).not.toHaveBeenCalled();
			await userEvent.keyboard("{Meta>}q{/Meta}");
			expect(api.request.requestQuit).toHaveBeenCalledTimes(1);
			fakePlatform("linux");
			await userEvent.keyboard("{Control>}q{/Control}");
			expect(api.request.requestQuit).toHaveBeenCalledTimes(2);
		});

		it("Quit button confirms via quitApp (dontShowAgain=false by default)", async () => {
			vi.mocked(api.request.quitApp).mockResolvedValue(undefined);
			await renderApp();
			requestQuitDialog();
			await userEvent.click(screen.getByRole("button", { name: "Quit" }));
			expect(api.request.quitApp).toHaveBeenCalledWith({ dontShowAgain: false });
		});

		it("counts down and quits on its own after 10 seconds", async () => {
			vi.mocked(api.request.quitApp).mockResolvedValue(undefined);
			await renderApp();
			vi.useFakeTimers();
			try {
				requestQuitDialog();
				expect(screen.getByText("Quitting in 10s")).toBeInTheDocument();
				act(() => vi.advanceTimersByTime(4_000));
				expect(screen.getByText("Quitting in 6s")).toBeInTheDocument();
				expect(api.request.quitApp).not.toHaveBeenCalled();
				act(() => vi.advanceTimersByTime(6_000));
				expect(api.request.quitApp).toHaveBeenCalledWith({ dontShowAgain: false });
			} finally {
				vi.useRealTimers();
			}
		});

		it("the first click drops the countdown — only an abandoned dialog quits itself; 'don't show again' reaches quitApp", async () => {
			vi.mocked(api.request.quitApp).mockResolvedValue(undefined);
			await renderApp();
			requestQuitDialog();
			await userEvent.click(screen.getByRole("checkbox"));
			expect(screen.queryByText(/Quitting in/)).not.toBeInTheDocument();
			vi.useFakeTimers();
			try {
				act(() => vi.advanceTimersByTime(15_000));
				expect(api.request.quitApp).not.toHaveBeenCalled();
			} finally {
				vi.useRealTimers();
			}
			await userEvent.click(screen.getByRole("button", { name: "Quit" }));
			expect(api.request.quitApp).toHaveBeenCalledWith({ dontShowAgain: true });
		});

		it("a keystroke drops the countdown too", async () => {
			vi.mocked(api.request.quitApp).mockResolvedValue(undefined);
			await renderApp();
			requestQuitDialog();
			await userEvent.keyboard("{Tab}");
			expect(screen.queryByText(/Quitting in/)).not.toBeInTheDocument();
			vi.useFakeTimers();
			try {
				act(() => vi.advanceTimersByTime(15_000));
				expect(api.request.quitApp).not.toHaveBeenCalled();
			} finally {
				vi.useRealTimers();
			}
		});

	});

	describe("hide (Cmd+H / Ctrl+H)", () => {
		it("Cmd+H calls hideApp; Ctrl+H is backspace on macOS and a hide elsewhere", async () => {
			await renderApp();
			await userEvent.keyboard("{Control>}h{/Control}");
			expect(api.request.hideApp).not.toHaveBeenCalled();
			await userEvent.keyboard("{Meta>}h{/Meta}");
			expect(api.request.hideApp).toHaveBeenCalledTimes(1);
			fakePlatform("linux");
			await userEvent.keyboard("{Control>}h{/Control}");
			expect(api.request.hideApp).toHaveBeenCalledTimes(2);
		});
	});

	// Regression guard for the ⌃O bug (PR #1193) and its siblings: the chain runs
	// in capture phase and calls preventDefault + stopPropagation, so any combo it
	// claims never reaches the focused terminal. On macOS these belong to the shell.
	describe("Ctrl+<key> stays with the terminal on macOS", () => {
		const stolen: Array<{ combo: string; init: KeyboardEventInit }> = [
			{ combo: "Ctrl+Q (XON)", init: { key: "q", code: "KeyQ" } },
			{ combo: "Ctrl+H (backspace)", init: { key: "h", code: "KeyH" } },
			{ combo: "Ctrl+N (next history)", init: { key: "n", code: "KeyN" } },
			{ combo: "Ctrl+P (previous history)", init: { key: "p", code: "KeyP" } },
			{ combo: "Ctrl+K (kill to end of line)", init: { key: "k", code: "KeyK" } },
			{ combo: "Ctrl+G (abort input)", init: { key: "g", code: "KeyG" } },
			{ combo: "Ctrl+[ (escape)", init: { key: "[", code: "BracketLeft" } },
			{ combo: "Ctrl+O (open file)", init: { key: "o", code: "KeyO" } },
		];

		it("leaves every terminal Ctrl combo alone on macOS, and still claims them off macOS", async () => {
			await renderApp();
			for (const { combo, init } of stolen) {
				const event = new KeyboardEvent("keydown", { ...init, ctrlKey: true, bubbles: true, cancelable: true });
				act(() => window.dispatchEvent(event));
				expect(event.defaultPrevented, combo).toBe(false);
				expect(api.request.requestQuit, combo).not.toHaveBeenCalled();
				expect(api.request.hideApp, combo).not.toHaveBeenCalled();
				expect(screen.getByTestId("dashboard-screen"), combo).toBeInTheDocument();
				expect(screen.queryByTestId("add-project-modal"), combo).not.toBeInTheDocument();
				expect(screen.queryByText("New Task"), combo).not.toBeInTheDocument();
			}

			fakePlatform("linux");
			const event = new KeyboardEvent("keydown", { key: "p", code: "KeyP", ctrlKey: true, bubbles: true, cancelable: true });
			act(() => window.dispatchEvent(event));
			expect(event.defaultPrevented).toBe(true);
		});
	});

	describe("settings save base", () => {
		const stored = {
			defaultAgentId: "builtin-claude",
			defaultConfigId: "claude-auto-opus55-medium",
			taskSortOrder: "oldest-first" as const,
			updateChannel: "stable" as const,
			theme: "light" as const,
			tipsDisabled: true,
		};

		it("never saves the pre-load placeholder when the startup settings load is lost", async () => {
			// The mount-time read never answers; the next read does.
			vi.mocked(api.request.getGlobalSettings)
				.mockImplementationOnce(() => new Promise(() => {}))
				.mockResolvedValueOnce(stored);
			await renderApp();

			act(() => {
				window.dispatchEvent(new CustomEvent("menu:enter-help-mode"));
			});

			await waitFor(() => expect(api.request.saveGlobalSettings).toHaveBeenCalled());
			const saved = vi.mocked(api.request.saveGlobalSettings).mock.calls.map((c) => c[0]);
			expect(saved.some((s) => s.defaultConfigId === "claude-auto")).toBe(false);
			expect(saved[saved.length - 1]).toEqual({ ...stored, helpModeDiscovered: true });
		});
	});

	describe("terminal line length", () => {
		it("follows a settings push from another window", async () => {
			const preference = renderHook(() => useTerminalFullWidth());
			await renderApp();
			const push = (terminalFullWidth?: boolean) => act(() => {
				window.dispatchEvent(new CustomEvent("rpc:globalSettingsUpdated", {
					detail: { defaultAgentId: "builtin-claude", defaultConfigId: "claude-default", taskSortOrder: "oldest-first", updateChannel: "stable", terminalFullWidth },
				}));
			});

			push(true);
			expect(preference.result.current).toBe(true);
			push();
			expect(preference.result.current).toBe(false);
		});
	});

	describe("settings (Cmd+, / Ctrl+,)", () => {
		it("Cmd+, (Ctrl+, off macOS) navigates to the settings screen, and Escape goes back to dashboard", async () => {
			await renderApp();
			await userEvent.keyboard("{Meta>},{/Meta}");
			expect(screen.getByTestId("settings-screen")).toBeInTheDocument();
			await userEvent.keyboard("{Escape}");
			expect(screen.getByTestId("dashboard-screen")).toBeInTheDocument();
			// The app modifier is platform-exact: Ctrl combos are the LINUX keymap.
			// On macOS ⌃, belongs to the terminal.
			fakePlatform("linux");
			await userEvent.keyboard("{Control>},{/Control}");
			expect(screen.getByTestId("settings-screen")).toBeInTheDocument();
		});
	});

	describe("board view chord (v 1..9 / v v)", () => {
		afterEach(() => resetBoardViewCommandsForTests());

		it("is inert off a board and while typing in a field; v then a digit picks the Nth view, v then v the previous one", async () => {
			await renderApp();
			await userEvent.keyboard("v2");
			const handler = vi.fn(() => true);
			registerBoardViewCommandHandler(handler);
			const input = document.createElement("input");
			document.body.appendChild(input);
			input.focus();
			await userEvent.keyboard("v2");
			input.remove();
			expect(handler).not.toHaveBeenCalled();

			await userEvent.keyboard("v2");
			expect(handler).toHaveBeenLastCalledWith({ kind: "nth", n: 2 }, false);
			await userEvent.keyboard("vv");
			expect(handler).toHaveBeenLastCalledWith({ kind: "previous" }, false);
			expect(handler).toHaveBeenCalledTimes(2);
		});
	});

	describe("history navigation aliases", () => {
		it("uses Ctrl+- / Ctrl+Shift+- and keeps the command-bracket aliases for back and forward", async () => {
			await renderApp();
			await userEvent.keyboard("{Meta>},{/Meta}");
			expect(screen.getByTestId("settings-screen")).toBeInTheDocument();

			await userEvent.keyboard("{Control>}-{/Control}");
			expect(screen.getByTestId("dashboard-screen")).toBeInTheDocument();
			expect(mockedAdjustZoom).not.toHaveBeenCalled();

			await userEvent.keyboard("{Control>}{Shift>}-{/Shift}{/Control}");
			expect(screen.getByTestId("settings-screen")).toBeInTheDocument();

			const back = new KeyboardEvent("keydown", {
				code: "BracketLeft",
				key: "[",
				metaKey: true,
				bubbles: true,
				cancelable: true,
			});
			act(() => window.dispatchEvent(back));
			expect(back.defaultPrevented).toBe(true);
			expect(screen.getByTestId("dashboard-screen")).toBeInTheDocument();

			const forward = new KeyboardEvent("keydown", {
				code: "BracketRight",
				key: "]",
				metaKey: true,
				bubbles: true,
				cancelable: true,
			});
			act(() => window.dispatchEvent(forward));
			expect(forward.defaultPrevented).toBe(true);
			expect(screen.getByTestId("settings-screen")).toBeInTheDocument();
		});
	});

	describe("live variant cycling", () => {
		const project = {
			id: "p1",
			name: "Alpha",
			path: "/a",
			setupScript: "",
			devScript: "",
			cleanupScript: "",
			defaultBaseBranch: "main",
			createdAt: "",
		};

		function task(id: string, variantIndex: number, status: "in-progress" | "completed" = "in-progress") {
			return {
				id,
				seq: variantIndex,
				projectId: "p1",
				title: `Variant ${variantIndex}`,
				description: "",
				status,
				baseBranch: "main",
				worktreePath: `/tmp/${id}`,
				branchName: `dev3/${id}`,
				groupId: "group-1",
				variantIndex,
				agentId: null,
				configId: null,
				createdAt: "",
				updatedAt: "",
			};
		}

		it("cycles live variants from the active task and wraps around", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue([project]);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1", activeTaskId: "v1" }),
			});

			await renderApp();
			act(() => {
				window.dispatchEvent(new CustomEvent("rpc:taskUpdated", { detail: { task: task("v1", 1) } }));
				window.dispatchEvent(new CustomEvent("rpc:taskUpdated", { detail: { task: task("v2", 2) } }));
				window.dispatchEvent(new CustomEvent("rpc:taskUpdated", { detail: { task: task("v3", 3, "completed") } }));
			});

			const next = new KeyboardEvent("keydown", {
				code: "BracketRight",
				key: "}",
				metaKey: true,
				shiftKey: true,
				bubbles: true,
				cancelable: true,
			});
			act(() => window.dispatchEvent(next));
			expect(next.defaultPrevented).toBe(true);
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-active-task-id", "v2");

			const wrapped = new KeyboardEvent("keydown", {
				code: "BracketRight",
				key: "}",
				metaKey: true,
				shiftKey: true,
				bubbles: true,
				cancelable: true,
			});
			act(() => window.dispatchEvent(wrapped));
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-active-task-id", "v1");
		});
	});

	describe("number keys follow spaces", () => {
		const base = { path: "/x", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" };
		const projects = [
			{ ...base, id: "ops", name: "Operations", kind: "virtual" as const, builtin: true },
			{ ...base, id: "p1", name: "Alpha" },
			{ ...base, id: "p2", name: "Beta" },
			{ ...base, id: "p3", name: "Gamma" },
			{ ...base, id: "p4", name: "Delta" },
		];
		// Mixed order: Alpha, the space (slot of Beta), Delta.
		// Off, the dashboard lists the space first: Beta, Gamma, then Home: Alpha, Delta.
		const alphaDigit = (follow: boolean) => (follow ? "1" : "3");
		const spacesFile = {
			version: 1,
			spaces: [{ id: "sp_a", name: "Client", parentId: null, projectIds: ["p2", "p3"], createdAt: 1 }],
			order: ["sp_a"],
		};

		async function renderWith(follow: boolean, spaces: object = spacesFile) {
			vi.mocked(api.request.getProjects).mockResolvedValue(projects);
			vi.mocked(api.request.getSpaces).mockResolvedValue(spaces as never);
			vi.mocked(api.request.getGlobalSettings).mockResolvedValue({
				defaultAgentId: "builtin-claude",
				defaultConfigId: "claude-default",
				taskSortOrder: "oldest-first",
				updateChannel: "stable",
				...(follow ? { digitsFollowSpaces: true } : {}),
			} as never);
			await renderApp();
			// Settings and spaces load after the first screen; let them land.
			await act(async () => {
				await new Promise((resolve) => setTimeout(resolve, 0));
			});
		}

		function press(init: KeyboardEventInit) {
			act(() => {
				window.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
			});
		}

		const project = () => screen.getByTestId("project-screen");

		afterEach(() => {
			_resetMixedOrderStore();
			localStorage.removeItem("dev3-space-last-project-sp_a");
			vi.mocked(api.request.getSpaces).mockResolvedValue({ version: 1, spaces: [], order: [] });
			vi.mocked(api.request.getGlobalSettings).mockResolvedValue({
				defaultAgentId: "builtin-claude",
				defaultConfigId: "claude-default",
				taskSortOrder: "oldest-first",
				updateChannel: "stable",
			} as never);
		});

		it("⌘2 / g 2 open the space board on its first member, ⌘3 the standalone project, ⌘0 Operations, g 1 skips it, ⇧⌘2 opens the task view", async () => {
			await renderWith(true);
			press({ key: "2", code: "Digit2", metaKey: true });
			expect(project()).toHaveAttribute("data-project-id", "p2");
			expect(project()).toHaveAttribute("data-space-id", "sp_a");

			press({ key: "3", code: "Digit3", metaKey: true });
			expect(project()).toHaveAttribute("data-project-id", "p4");
			expect(project()).toHaveAttribute("data-space-id", "");

			press({ key: "0", code: "Digit0", metaKey: true });
			expect(project()).toHaveAttribute("data-project-id", "ops");

			press({ key: "g", code: "KeyG" });
			press({ key: "2", code: "Digit2" });
			expect(project()).toHaveAttribute("data-project-id", "p2");
			expect(project()).toHaveAttribute("data-space-id", "sp_a");

			press({ key: "g", code: "KeyG" });
			press({ key: "1", code: "Digit1" });
			expect(project()).toHaveAttribute("data-project-id", "p1");

			press({ key: "@", code: "Digit2", metaKey: true, shiftKey: true });
			expect(project()).toHaveAttribute("data-project-id", "p2");
			expect(project()).toHaveAttribute("data-space-id", "sp_a");
			expect(project()).toHaveAttribute("data-task-view", "true");
		});

		it("⌘2 anchors on the member last used on that board while it is still a member, else on the first member", async () => {
			localStorage.setItem("dev3-space-last-project-sp_a", "p4");
			await renderWith(true);
			press({ key: "2", code: "Digit2", metaKey: true });
			expect(project()).toHaveAttribute("data-project-id", "p2");

			press({ key: "3", code: "Digit3", metaKey: true });
			localStorage.setItem("dev3-space-last-project-sp_a", "p3");
			press({ key: "2", code: "Digit2", metaKey: true });
			expect(project()).toHaveAttribute("data-project-id", "p3");
			expect(project()).toHaveAttribute("data-space-id", "sp_a");
		});

		it.each([true, false])("⌘1 from a space board's split view lands on the project alone (follow=%s)", async (follow) => {
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p2", spaceId: "sp_a", taskView: true }),
			});
			await renderWith(follow);
			expect(project()).toHaveAttribute("data-space-id", "sp_a");
			boardsWithWork("p1");
			const digit = alphaDigit(follow);
			press({ key: digit, code: `Digit${digit}`, metaKey: true });
			await settleDigitJump();
			expect(project()).toHaveAttribute("data-project-id", "p1");
			expect(project()).toHaveAttribute("data-space-id", "");
			expect(project()).toHaveAttribute("data-task-view", "true");
		});

		// A switch discarded through the unsaved-changes dialog must still be a switch.
		it("⌘1 from a space board's split view lands on the project alone after Discard on a dirty form", async () => {
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p2", spaceId: "sp_a", taskView: true }),
			});
			await renderWith(false);
			await userEvent.click(screen.getByTestId("mock-make-dirty"));
			press({ key: "3", code: "Digit3", metaKey: true });
			await settleDigitJump();
			expect(project()).toHaveAttribute("data-space-id", "sp_a");
			await userEvent.click(await screen.findByRole("button", { name: "Discard" }));
			expect(project()).toHaveAttribute("data-project-id", "p1");
			expect(project()).toHaveAttribute("data-space-id", "");
		});

		it("g then t, left to time out, keeps the board's space", async () => {
			vi.useFakeTimers({ shouldAdvanceTime: true });
			try {
				vi.mocked(api.request.getLastRoute).mockResolvedValue({
					route: JSON.stringify({ screen: "project", projectId: "p2", spaceId: "sp_a" }),
				});
				await renderWith(false);
				press({ key: "g", code: "KeyG" });
				press({ key: "t", code: "KeyT" });
				await act(async () => {
					await vi.advanceTimersByTimeAsync(1200);
				});
				expect(project()).toHaveAttribute("data-project-id", "p2");
				expect(project()).toHaveAttribute("data-space-id", "sp_a");
				expect(project()).toHaveAttribute("data-task-view", "true");
			} finally {
				vi.useRealTimers();
			}
		});

		it("g then p, left to time out, keeps the board's space", async () => {
			vi.useFakeTimers({ shouldAdvanceTime: true });
			try {
				vi.mocked(api.request.getLastRoute).mockResolvedValue({
					route: JSON.stringify({ screen: "project", projectId: "p2", spaceId: "sp_a", taskView: true }),
				});
				await renderWith(false);
				press({ key: "g", code: "KeyG" });
				press({ key: "p", code: "KeyP" });
				await act(async () => {
					await vi.advanceTimersByTimeAsync(1200);
				});
				expect(project()).toHaveAttribute("data-space-id", "sp_a");
				expect(project()).toHaveAttribute("data-task-view", "false");
			} finally {
				vi.useRealTimers();
			}
		});

		it("⌘ + the digit, or g then the digit, of the board on screen keeps the selected task", async () => {
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1", activeTaskId: "t1", taskView: true }),
			});
			await renderWith(false);
			press({ key: "3", code: "Digit3", metaKey: true });
			await settleDigitJump();
			expect(project()).toHaveAttribute("data-project-id", "p1");
			expect(project()).toHaveAttribute("data-active-task-id", "t1");
			press({ key: "g", code: "KeyG" });
			press({ key: "3", code: "Digit3" });
			await settleDigitJump();
			expect(project()).toHaveAttribute("data-project-id", "p1");
			expect(project()).toHaveAttribute("data-active-task-id", "t1");
		});

		it("⌘2 on its space board, anchored on a non-first member, keeps the selected task", async () => {
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p3", spaceId: "sp_a", activeTaskId: "t1", taskView: true }),
			});
			await renderWith(true);
			press({ key: "2", code: "Digit2", metaKey: true });
			await settleDigitJump();
			expect(project()).toHaveAttribute("data-project-id", "p3");
			expect(project()).toHaveAttribute("data-active-task-id", "t1");
		});

		it("⌘ + the digit of another board switches to it and clears the selected task", async () => {
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1", activeTaskId: "t1", taskView: true }),
			});
			await renderWith(true);
			press({ key: "2", code: "Digit2", metaKey: true });
			await settleDigitJump();
			expect(project()).toHaveAttribute("data-project-id", "p2");
			expect(project()).toHaveAttribute("data-space-id", "sp_a");
			expect(project()).toHaveAttribute("data-active-task-id", "");
		});

		it("g then the digit of another board switches to it and clears the selected task", async () => {
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1", activeTaskId: "t1", taskView: true }),
			});
			await renderWith(true);
			press({ key: "g", code: "KeyG" });
			press({ key: "3", code: "Digit3" });
			await settleDigitJump();
			expect(project()).toHaveAttribute("data-project-id", "p4");
			expect(project()).toHaveAttribute("data-active-task-id", "");
		});

		describe("from a task view, the digit opens the target's coordinator", () => {
			const coordinator = (id: string, projectId: string, over: Record<string, unknown> = {}) => ({
				id, seq: Number(id.replace(/\D/g, "")), projectId, title: id, status: "in-progress", taskType: "coordinator", worktreePath: `/w/${id}`, ...over,
			});
			function mockBoards(boards: Record<string, unknown[]>) {
				vi.mocked(api.request.getAllProjectTasks).mockResolvedValue(
					Object.entries(boards).map(([projectId, tasks]) => ({ projectId, tasks, todoCount: 0 })) as never,
				);
			}
			afterEach(() => {
				vi.mocked(api.request.getAllProjectTasks).mockResolvedValue([]);
				localStorage.removeItem("dev3-task-open-mode");
			});
			// With follow off the dashboard order makes Gamma (p3) digit 2.
			const fromTask = () =>
				vi.mocked(api.request.getLastRoute).mockResolvedValue({
					route: JSON.stringify({ screen: "project", projectId: "p1", activeTaskId: "t1", taskView: true }),
				});

			it("⌘2 lands on the live coordinator, not a hibernated or finished one", async () => {
				fromTask();
				mockBoards({ p3: [coordinator("c1", "p3", { hibernated: true }), coordinator("c2", "p3"), coordinator("c3", "p3", { status: "completed" })] });
				await renderWith(false);
				press({ key: "2", code: "Digit2", metaKey: true });
				await settleDigitJump();
				expect(project()).toHaveAttribute("data-project-id", "p3");
				expect(project()).toHaveAttribute("data-active-task-id", "c2");
			});

			it("a pinned key opens the coordinator of the project pinned to it", async () => {
				fromTask();
				mockBoards({ p3: [coordinator("c2", "p3")], p4: [coordinator("c4", "p4")] });
				await renderWith(false, { ...spacesFile, digitSlots: ["p4"] });
				press({ key: "1", code: "Digit1", metaKey: true });
				await settleDigitJump();
				expect(project()).toHaveAttribute("data-project-id", "p4");
				expect(project()).toHaveAttribute("data-active-task-id", "c4");
			});

			it("g then 2 does the same", async () => {
				fromTask();
				mockBoards({ p3: [coordinator("c2", "p3")] });
				await renderWith(false);
				press({ key: "g", code: "KeyG" });
				press({ key: "2", code: "Digit2" });
				await settleDigitJump();
				expect(project()).toHaveAttribute("data-active-task-id", "c2");
			});

			it("a space digit finds the coordinator on any member and keeps the space", async () => {
				fromTask();
				mockBoards({ p3: [coordinator("c5", "p3")] });
				await renderWith(true);
				press({ key: "2", code: "Digit2", metaKey: true });
				await settleDigitJump();
				expect(project()).toHaveAttribute("data-project-id", "p3");
				expect(project()).toHaveAttribute("data-space-id", "sp_a");
				expect(project()).toHaveAttribute("data-active-task-id", "c5");
			});

			it("a space digit keeps the task view when only a non-anchor member has work", async () => {
				fromTask();
				mockBoards({ p3: [coordinator("w3", "p3", { taskType: undefined })] });
				await renderWith(true);
				press({ key: "2", code: "Digit2", metaKey: true });
				await settleDigitJump();
				expect(project()).toHaveAttribute("data-project-id", "p2");
				expect(project()).toHaveAttribute("data-space-id", "sp_a");
				expect(project()).toHaveAttribute("data-task-view", "true");
			});

			it("a target with only hidden or hibernated tasks lands on its board", async () => {
				fromTask();
				mockBoards({ p3: [coordinator("w1", "p3", { taskType: undefined, hidden: true }), coordinator("w2", "p3", { taskType: undefined, hibernated: true })] });
				await renderWith(false);
				press({ key: "2", code: "Digit2", metaKey: true });
				await settleDigitJump();
				expect(project()).toHaveAttribute("data-project-id", "p3");
				expect(project()).not.toHaveAttribute("data-task-view", "true");
			});

			it("from a board the digit still opens the board, not the coordinator", async () => {
				mockBoards({ p3: [coordinator("c2", "p3")] });
				await renderWith(false);
				press({ key: "2", code: "Digit2", metaKey: true });
				await settleDigitJump();
				expect(project()).toHaveAttribute("data-project-id", "p3");
				expect(project()).toHaveAttribute("data-active-task-id", "");
			});

			it("⇧⌘2 from a task still opens the board", async () => {
				fromTask();
				mockBoards({ p3: [coordinator("c2", "p3")] });
				await renderWith(false);
				press({ key: "@", code: "Digit2", metaKey: true, shiftKey: true });
				await settleDigitJump();
				expect(project()).toHaveAttribute("data-project-id", "p3");
				expect(project()).toHaveAttribute("data-active-task-id", "");
				expect(project()).toHaveAttribute("data-task-view", "false");
			});

			it("on the target's own coordinator, full-page, the digit still leads to its board", async () => {
				localStorage.setItem("dev3-task-open-mode", "fullscreen");
				vi.mocked(api.request.getLastRoute).mockResolvedValue({
					route: JSON.stringify({ screen: "task", projectId: "p3", taskId: "c2" }),
				});
				mockBoards({ p3: [coordinator("c2", "p3")] });
				await renderWith(false);
				press({ key: "2", code: "Digit2", metaKey: true });
				await settleDigitJump();
				expect(project()).toHaveAttribute("data-project-id", "p3");
				expect(project()).toHaveAttribute("data-active-task-id", "");
				expect(project()).toHaveAttribute("data-task-view", "false");
			});

			it("drops a lookup that lands after the user navigated elsewhere", async () => {
				fromTask();
				let resolve: (value: unknown) => void = () => {};
				await renderWith(false);
				vi.mocked(api.request.getAllProjectTasks).mockReturnValueOnce(new Promise((r) => { resolve = r; }) as never);
				press({ key: "2", code: "Digit2", metaKey: true });
				press({ key: "g", code: "KeyG" });
				press({ key: "d", code: "KeyD" });
				expect(screen.getByTestId("dashboard-screen")).toBeInTheDocument();
				await act(async () => {
					resolve([{ projectId: "p3", tasks: [coordinator("c2", "p3")], todoCount: 0 }]);
				});
				await settleDigitJump();
				expect(screen.getByTestId("dashboard-screen")).toBeInTheDocument();
				expect(screen.queryByTestId("project-screen")).toBeNull();
			});
		});

it("digits follow the order just chosen, before the host has stored it", async () => {
			await renderWith(true);
			act(() => commitMixedOrder(["sp_a", "p1", "p4"]));
			press({ key: "1", code: "Digit1", metaKey: true });
			expect(project()).toHaveAttribute("data-space-id", "sp_a");
		});

		it("with the setting off, g then 1 skips Operations and ⌘N walks the dashboard's rows, the space's members first, never a space", async () => {
			await renderWith(false);
			press({ key: "g", code: "KeyG" });
			press({ key: "1", code: "Digit1" });
			expect(project()).toHaveAttribute("data-project-id", "p2");
			const opened = ["1", "2", "3", "4"].map((digit) => {
				press({ key: digit, code: `Digit${digit}`, metaKey: true });
				return [project().getAttribute("data-project-id"), project().getAttribute("data-space-id")];
			});
			expect(opened).toEqual([["p2", ""], ["p3", ""], ["p1", ""], ["p4", ""]]);
		});
	});

	describe("terminal immersive fullscreen", () => {
		const projects = [
			{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
			{ id: "p2", name: "Beta", path: "/b", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
		];

		afterEach(() => {
			localStorage.removeItem("dev3-task-open-mode");
		});

		it("F11 toggles immersive mode for a split task and restores the exact route", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue(projects);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1", activeTaskId: "t1" }),
			});

			await renderApp();
			expect(screen.queryByTestId("terminal-immersive-chrome")).not.toBeInTheDocument();

			await userEvent.keyboard("{F11}");
			expect(screen.getByTestId("terminal-immersive-chrome")).toBeInTheDocument();
			expect(screen.getByTestId("task-screen")).toHaveAttribute("data-immersive", "true");
			act(() => {
				window.dispatchEvent(new KeyboardEvent("keydown", { key: "F11", repeat: true, bubbles: true }));
			});
			expect(screen.getByTestId("terminal-immersive-chrome")).toBeInTheDocument();

			await userEvent.click(screen.getByRole("button", { name: "Exit full screen" }));
			expect(screen.queryByTestId("terminal-immersive-chrome")).not.toBeInTheDocument();
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-active-task-id", "t1");
		});

		// Agents block on these answers, so immersive must not hide the hosts that ask:
		// with no ConfirmHost mounted, confirm() declines on the user's behalf.
		it("keeps confirmations and agent requests answerable in immersive mode", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue(projects);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "task", projectId: "p1", taskId: "t1" }),
			});

			await renderApp();
			await userEvent.keyboard("{F11}");
			expect(screen.getByTestId("terminal-immersive-chrome")).toBeInTheDocument();
			expect(screen.getByTestId("confirm-host")).toBeInTheDocument();

			await act(async () => {
				window.dispatchEvent(new CustomEvent("rpc:agentLaunchRequested", {
					detail: {
						requestId: "launch-immersive",
						taskId: "t1",
						projectId: "p1",
						taskTitle: "Peer task",
						targetStatus: "in-progress",
						scratch: false,
						requesterSeq: 42,
						requesterTitle: "Asking task",
						subject: { seqLabel: "7", projectName: "Alpha", overview: "Waiting to start." },
					},
				}));
			});
			expect(screen.getByRole("dialog", { name: /Peer task|Start/i })).toBeInTheDocument();
			expect(screen.getByTestId("terminal-immersive-chrome")).toBeInTheDocument();
		});

		it("Cmd/Ctrl+Shift+F toggles immersive mode on a task terminal", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue([
				{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
			]);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "task", projectId: "p1", taskId: "t1" }),
			});

			await renderApp();
			await waitFor(() => expect(screen.getByTestId("task-screen")).toBeInTheDocument());
			await userEvent.keyboard("{Meta>}{Shift>}f{/Shift}{/Meta}");
			expect(screen.getByTestId("terminal-immersive-chrome")).toBeInTheDocument();
			expect(screen.getByTestId("task-screen")).toHaveAttribute("data-immersive", "true");

			fakePlatform("linux");
			await userEvent.keyboard("{Control>}{Shift>}f{/Shift}{/Control}");
			expect(screen.queryByTestId("terminal-immersive-chrome")).not.toBeInTheDocument();
		});

		it("is a no-op on a harness task, which has no terminal (review 2565)", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue([
				{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
			]);
			vi.mocked(api.request.getAllProjectTasks).mockResolvedValue([
				{ id: "t1", seq: 1, projectId: "p1", title: "H", status: "in-progress", agentId: "builtin-dev3" } as never,
			]);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "task", projectId: "p1", taskId: "t1" }),
			});

			await renderApp();
			await waitFor(() => expect(api.request.getAllProjectTasks).toHaveBeenCalled());
			await act(async () => {});
			await userEvent.keyboard("{F11}");
			await userEvent.keyboard("{Meta>}{Shift>}f{/Shift}{/Meta}");
			expect(screen.queryByTestId("terminal-immersive-chrome")).not.toBeInTheDocument();
			// `mockResolvedValue` outlives `clearAllMocks`: later tests reuse task t1 as a terminal task.
			vi.mocked(api.request.getAllProjectTasks).mockResolvedValue([]);
		});

		it("is a no-op on Kanban routes", async () => {
			await renderApp();
			await userEvent.keyboard("{F11}");
			expect(screen.queryByTestId("terminal-immersive-chrome")).not.toBeInTheDocument();
		});

		it("is a no-op on Settings routes", async () => {
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "settings" }),
			});
			await renderApp();
			await userEvent.keyboard("{F11}");
			await userEvent.keyboard("{Meta>}{Shift>}f{/Shift}{/Meta}");
			expect(screen.getByTestId("settings-screen")).toBeInTheDocument();
			expect(screen.queryByTestId("terminal-immersive-chrome")).not.toBeInTheDocument();
		});

		it("ignores a legacy openTaskFromNotification push — OS notifications never navigate", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue(projects);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1", activeTaskId: "t1" }),
			});

			await renderApp();
			await userEvent.keyboard("{F11}");
			act(() => {
				window.dispatchEvent(new CustomEvent("rpc:openTaskFromNotification", {
					detail: { taskId: "t2", projectId: "p2" },
				}));
			});

			// Any navigation would have exited immersive fullscreen first.
			expect(screen.getByTestId("terminal-immersive-chrome")).toBeInTheDocument();
			await userEvent.keyboard("{F11}");
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-project-id", "p1");
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-active-task-id", "t1");
		});

		it("exits before a clickable in-app task toast navigates", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue(projects);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1", activeTaskId: "t1" }),
			});

			await renderApp();
			await userEvent.keyboard("{F11}");
			act(() => {
				window.dispatchEvent(new CustomEvent("rpc:cliToast", {
					detail: { taskId: "t2", projectId: "p2", message: "Task update", level: "info" },
				}));
			});

			expect(screen.queryByText("Task update")).not.toBeInTheDocument();
			await userEvent.keyboard("{F11}");
			await userEvent.click(await screen.findByRole("button", { name: "Task update" }));
			await waitFor(() => {
				expect(screen.getByTestId("project-screen")).toHaveAttribute("data-project-id", "p2");
				expect(screen.getByTestId("project-screen")).toHaveAttribute("data-active-task-id", "t2");
			});
			expect(screen.queryByTestId("terminal-immersive-chrome")).not.toBeInTheDocument();
		});
	});

	describe("remote web notifications", () => {
		afterEach(() => {
			delete (window as unknown as { Notification?: unknown }).Notification;
		});

		it("only focuses the page when a Chrome notification is clicked", async () => {
			rpcTransport.isElectrobun = false;
			Object.defineProperty(window, "isSecureContext", { value: true, configurable: true });
			FakeWebNotification.permission = "granted";
			FakeWebNotification.instances = [];
			(window as unknown as { Notification: unknown }).Notification = FakeWebNotification;
			vi.mocked(api.request.getProjects).mockResolvedValue([
				{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
			]);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1" }),
			});

			await renderApp();
			act(() => {
				window.dispatchEvent(new CustomEvent("rpc:webNotification", {
					detail: {
						taskId: "t-web",
						projectId: "p1",
						title: "#7 Task update",
						body: "Agent finished",
						level: "info",
					},
				}));
			});

			expect(FakeWebNotification.instances).toHaveLength(1);
			expect(FakeWebNotification.instances[0].options?.tag).toBeUndefined();
			const focus = vi.spyOn(window, "focus").mockImplementation(() => {});
			act(() => FakeWebNotification.instances[0].onclick?.());

			expect(focus).toHaveBeenCalledTimes(1);
			expect(screen.getByTestId("project-screen")).not.toHaveAttribute("data-active-task-id", "t-web");
			focus.mockRestore();
		});

		// Regression for #1042 reversal: a watched status-change notification must
		// fire on a wide desktop browser too, not only on narrow/mobile viewports.
		it("fires a notification on a wide viewport (no status-change suppression)", async () => {
			rpcTransport.isElectrobun = false;
			Object.defineProperty(window, "isSecureContext", { value: true, configurable: true });
			Object.defineProperty(window, "innerWidth", { value: 1280, configurable: true });
			FakeWebNotification.permission = "granted";
			FakeWebNotification.instances = [];
			(window as unknown as { Notification: unknown }).Notification = FakeWebNotification;
			vi.mocked(api.request.getProjects).mockResolvedValue([
				{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
			]);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1" }),
			});

			await renderApp();
			act(() => {
				window.dispatchEvent(new CustomEvent("rpc:webNotification", {
					detail: {
						taskId: "t-status",
						projectId: "p1",
						title: "#8 Watched task",
						body: "In Progress → Review By User",
						level: "info",
					},
				}));
			});

			expect(FakeWebNotification.instances).toHaveLength(1);
			expect(FakeWebNotification.instances[0].options?.body).toBe("In Progress → Review By User");
		});
	});

	// Streamer mode refuses every route into a project the user flagged sensitive,
	// and evicts them if the mode goes on while they are already inside it.
	describe("sensitive project is locked in streamer mode", () => {
		const projects = [
			{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
			{ id: "p2", name: "Secret", path: "/b", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "", sensitive: true },
		];

		afterEach(() => {
			setStreamerMode(false);
			delete document.documentElement.dataset.streamer;
		});

		it("refuses Cmd+2 into the sensitive project and keeps the current board", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue(projects);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1" }),
			});

			await renderApp();
			// Must be flushed before the keystroke: the Cmd+1..9 guard reads the flag
			// through React state, so an unflushed toggle lets the jump into the
			// sensitive project through, and the eviction effect then removes the whole
			// project screen — which is why this failed as a missing testid.
			await act(async () => {
				setStreamerMode(true);
			});

			await userEvent.keyboard("{Meta>}2{/Meta}");

			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-project-id", "p1");
		});

		it("allows the same jump once streamer mode is off", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue(projects);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1" }),
			});

			await renderApp();

			await userEvent.keyboard("{Meta>}2{/Meta}");

			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-project-id", "p2");
		});

		it("evicts the user to the dashboard when streamer mode goes on inside it", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue(projects);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p2" }),
			});

			await renderApp();
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-project-id", "p2");

			await act(async () => {
				setStreamerMode(true);
			});

			expect(screen.queryByTestId("project-screen")).not.toBeInTheDocument();
		});
	});

	describe("switch project (Cmd+1..9)", () => {
		const twoProjects = [
			{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
			{ id: "p2", name: "Beta", path: "/b", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
		];

	/**
	 * Run `body` with the agent-traffic beta on, from two projects and a board route.
	 * App feeds the module mirror from the loaded settings on mount, so the flag has
	 * to be true in the settings the mock returns as well as in the mirror.
	 */
	async function withTrafficBeta(body: () => Promise<void>) {
		setAgentTrafficEnabledForTests(true);
		try {
			vi.mocked(api.request.getGlobalSettings).mockResolvedValue({
				defaultAgentId: "builtin-claude",
				defaultConfigId: "claude-default",
				taskSortOrder: "oldest-first",
				updateChannel: "stable",
				experimentalAgentTraffic: true,
			});
			vi.mocked(api.request.getProjects).mockResolvedValue(twoProjects);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1" }),
			});
			await body();
		} finally {
			setAgentTrafficEnabledForTests(false);
		}
	}

		// Task-view preservation is gated on the `dev3-task-open-mode` setting.
		// Remove it between tests so the default ("split") applies unless a test opts in.
		afterEach(() => {
			localStorage.removeItem("dev3-task-open-mode");
		});

		it("preserves task view: Cmd+2 from a task switches project and keeps task-view layout with no task selected", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue(twoProjects);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1", activeTaskId: "t1" }),
			});

			await renderApp();
			const before = screen.getByTestId("project-screen");
			expect(before).toHaveAttribute("data-project-id", "p1");
			expect(before).toHaveAttribute("data-active-task-id", "t1");

			boardsWithWork("p2");
			await userEvent.keyboard("{Meta>}2{/Meta}");
			await settleDigitJump();

			const after = screen.getByTestId("project-screen");
			expect(after).toHaveAttribute("data-project-id", "p2");
			expect(after).toHaveAttribute("data-task-view", "true");
			expect(after).toHaveAttribute("data-active-task-id", "");
		});

		it("preserves task view from the full-page task screen too", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue(twoProjects);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "task", projectId: "p1", taskId: "t1" }),
			});

			await renderApp();
			expect(screen.getByTestId("task-screen")).toBeInTheDocument();

			boardsWithWork("p2");
			await userEvent.keyboard("{Meta>}2{/Meta}");
			await settleDigitJump();

			const after = screen.getByTestId("project-screen");
			expect(after).toHaveAttribute("data-project-id", "p2");
			expect(after).toHaveAttribute("data-task-view", "true");
		});

		it.each([
			["Active Tasks", { screen: "project", projectId: "p1", activeTaskId: "t1" }],
			["a full-page task", { screen: "task", projectId: "p1", taskId: "t1" }],
		])("from %s, Cmd+2 onto a project with no active task lands on its board", async (_from, route) => {
			vi.mocked(api.request.getProjects).mockResolvedValue(twoProjects);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({ route: JSON.stringify(route) });
			await renderApp();

			boardsWithWork("p1");
			await userEvent.keyboard("{Meta>}2{/Meta}");
			await settleDigitJump();

			const after = screen.getByTestId("project-screen");
			expect(after).toHaveAttribute("data-project-id", "p2");
			expect(after).not.toHaveAttribute("data-task-view", "true");
			expect(after).toHaveAttribute("data-active-task-id", "");
		});

		it("keeps the view when the board read fails", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue(twoProjects);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1", activeTaskId: "t1" }),
			});
			await renderApp();

			vi.mocked(api.request.getAllProjectTasks).mockRejectedValueOnce(new Error("boom"));
			await userEvent.keyboard("{Meta>}2{/Meta}");
			await settleDigitJump();

			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-task-view", "true");
		});

		it("fullscreen mode: Cmd+1 on the full-page task of that project goes to its Kanban board", async () => {
			localStorage.setItem("dev3-task-open-mode", "fullscreen");
			vi.mocked(api.request.getProjects).mockResolvedValue(twoProjects);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "task", projectId: "p1", taskId: "t1" }),
			});

			await renderApp();
			expect(screen.getByTestId("task-screen")).toBeInTheDocument();

			await userEvent.keyboard("{Meta>}1{/Meta}");
			await settleDigitJump();

			const after = screen.getByTestId("project-screen");
			expect(after).toHaveAttribute("data-project-id", "p1");
			expect(after).toHaveAttribute("data-task-view", "false");
		});

		it("keeps board view: Cmd+2 from the Kanban board switches project without task view", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue(twoProjects);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1" }),
			});

			await renderApp();
			const before = screen.getByTestId("project-screen");
			expect(before).toHaveAttribute("data-project-id", "p1");
			expect(before).toHaveAttribute("data-task-view", "false");

			await userEvent.keyboard("{Meta>}2{/Meta}");

			const after = screen.getByTestId("project-screen");
			expect(after).toHaveAttribute("data-project-id", "p2");
			expect(after).toHaveAttribute("data-task-view", "false");
			expect(after).toHaveAttribute("data-active-task-id", "");
		});

		it("fullscreen open-mode: Cmd+2 from a task jumps to the board, not an empty split", async () => {
			localStorage.setItem("dev3-task-open-mode", "fullscreen");
			vi.mocked(api.request.getProjects).mockResolvedValue(twoProjects);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1", activeTaskId: "t1" }),
			});

			await renderApp();
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-active-task-id", "t1");

			await userEvent.keyboard("{Meta>}2{/Meta}");
			await settleDigitJump();

			const after = screen.getByTestId("project-screen");
			expect(after).toHaveAttribute("data-project-id", "p2");
			expect(after).toHaveAttribute("data-task-view", "false");
			expect(after).toHaveAttribute("data-active-task-id", "");
		});

		it("fullscreen open-mode: Cmd+2 from the full-page task screen jumps to the board", async () => {
			localStorage.setItem("dev3-task-open-mode", "fullscreen");
			vi.mocked(api.request.getProjects).mockResolvedValue(twoProjects);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "task", projectId: "p1", taskId: "t1" }),
			});

			await renderApp();
			expect(screen.getByTestId("task-screen")).toBeInTheDocument();

			await userEvent.keyboard("{Meta>}2{/Meta}");
			await settleDigitJump();

			const after = screen.getByTestId("project-screen");
			expect(after).toHaveAttribute("data-project-id", "p2");
			expect(after).toHaveAttribute("data-task-view", "false");
		});

		// Agent traffic used to be an overlay that covered the whole screen and
		// survived every navigation, so Cmd+2 switched project *behind* it and read
		// as a dead key. As a route it simply gets replaced.
		it("leaves the agent traffic screen when it switches project", async () => {
			await withTrafficBeta(async () => {
				await renderApp();
				await userEvent.keyboard("{Shift>}{Meta>}m{/Meta}{/Shift}");
				expect(await screen.findByTestId("agent-traffic-screen")).toBeInTheDocument();
				// The app header comes with the screen — the overlay had none. (The
				// label is on both the <header> and its <nav>, hence the query.)
				expect(document.querySelector('header[aria-label="Application header"]')).not.toBeNull();

				await userEvent.keyboard("{Meta>}2{/Meta}");

				expect(screen.getByTestId("project-screen")).toHaveAttribute("data-project-id", "p2");
				expect(screen.queryByTestId("agent-traffic-screen")).toBeNull();
			});
		});

		it("steps back to where it was opened from, by shortcut and by Escape", async () => {
			await withTrafficBeta(async () => {
				await renderApp();
				await userEvent.keyboard("{Shift>}{Meta>}m{/Meta}{/Shift}");
				expect(await screen.findByTestId("agent-traffic-screen")).toBeInTheDocument();
				// The same key that opened it leaves it — what the overlay's toggle did.
				await userEvent.keyboard("{Shift>}{Meta>}m{/Meta}{/Shift}");
				expect(screen.getByTestId("project-screen")).toHaveAttribute("data-project-id", "p1");
				expect(screen.queryByTestId("agent-traffic-screen")).toBeNull();

				await userEvent.keyboard("{Shift>}{Meta>}m{/Meta}{/Shift}");
				expect(await screen.findByTestId("agent-traffic-screen")).toBeInTheDocument();
				await userEvent.keyboard("{Escape}");
				expect(screen.getByTestId("project-screen")).toHaveAttribute("data-project-id", "p1");
			});
		});

		it("navigates when any entry point fires the open event", async () => {
			await withTrafficBeta(async () => {
				await renderApp();
				await act(async () => {
					window.dispatchEvent(new CustomEvent(OPEN_AGENT_TRAFFIC_LOG_EVENT));
				});
				expect(await screen.findByTestId("agent-traffic-screen")).toBeInTheDocument();
			});
		});

		// A deliberate entry keeps seeding the board in view — only a notification
		// click overrides that, and it does so by asking for all projects.
		it("seeds the board in view for a deliberate entry, and all projects when asked", async () => {
			await withTrafficBeta(async () => {
				await renderApp();
				await userEvent.keyboard("{Shift>}{Meta>}m{/Meta}{/Shift}");
				expect(await screen.findByTestId("agent-traffic-screen")).toHaveAttribute(
					"data-scope-project-id",
					"p1",
				);

				await userEvent.keyboard("{Escape}");
				await act(async () => {
					openAgentTrafficLog("all-projects");
				});
				expect(await screen.findByTestId("agent-traffic-screen")).toHaveAttribute("data-scope-project-id", "");
			});
		});
	});

	// Quick shell (⇧⌘`) spawns a scratch op in the built-in Operations board and
	// jumps to it. Regression: it used to hardcode the full-page task route, which
	// (a) ignored the user's open-mode preference and (b) dropped them onto a
	// chrome-less terminal (the target project's tasks were never loaded). It must
	// honor `dev3-task-open-mode` like every other task-open path.
	describe("quick shell (⇧⌘`) navigation", () => {
		afterEach(() => {
			localStorage.removeItem("dev3-task-open-mode");
		});

		function triggerQuickShell() {
			act(() => {
				window.dispatchEvent(new CustomEvent("menu:open-quick-shell"));
			});
		}

		it("split open-mode: opens the scratch op beside its board (activeTaskId), not a bare fullscreen terminal", async () => {
			vi.mocked(api.request.openQuickShell).mockResolvedValue({ id: "op-task-1", projectId: "ops-proj" } as never);
			await renderApp();

			triggerQuickShell();

			const view = await screen.findByTestId("project-screen");
			expect(view).toHaveAttribute("data-project-id", "ops-proj");
			expect(view).toHaveAttribute("data-active-task-id", "op-task-1");
		});

		it("fullscreen open-mode: opens the scratch op in the full-page task view", async () => {
			localStorage.setItem("dev3-task-open-mode", "fullscreen");
			vi.mocked(api.request.openQuickShell).mockResolvedValue({ id: "op-task-1", projectId: "ops-proj" } as never);
			await renderApp();

			triggerQuickShell();

			expect(await screen.findByTestId("task-screen")).toBeInTheDocument();
		});
	});

	// `dev3 show-image` while the user is elsewhere raises a clickable toast.
	// Regression: clicking it opened the lightbox but stayed on the current
	// screen, so the user never knew which task produced the image. The toast
	// must navigate to the owning task (honoring open-mode) before opening it.
	describe("CLI shared-image toast navigation", () => {
		const oneProject = [
			{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
		];
		const sharedImage = {
			id: "img1",
			isUnread: true,
			storedPath: "/a/shared-images/img1.png",
			originalPath: "/tmp/img1.png",
			name: "img1.png",
			mime: "image/png",
			bytes: 123,
			createdAt: 0,
		};

		function dispatchShowImage() {
			act(() => {
				window.dispatchEvent(
					new CustomEvent("rpc:cliShowImage", {
						detail: {
							taskId: "t-img",
							projectId: "p1",
							images: [sharedImage],
							newCount: 1,
							taskSeq: 42,
							taskTitle: "Some task",
							projectName: "Alpha",
						},
					}),
				);
			});
		}

		afterEach(() => {
			localStorage.removeItem("dev3-task-open-mode");
		});

		it("split open-mode: clicking the toast navigates to the owning task and opens the viewer", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue(oneProject);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1" }),
			});

			await renderApp();
			// On the board, no task focused.
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-active-task-id", "");

			dispatchShowImage();
			await userEvent.click(await screen.findByRole("button", { name: "#42 · Alpha · Some task — Agent shared an image" }));

			const view = screen.getByTestId("project-screen");
			expect(view).toHaveAttribute("data-project-id", "p1");
			expect(view).toHaveAttribute("data-active-task-id", "t-img");
			expect(screen.getByTestId("image-viewer")).toBeInTheDocument();
			expect(api.request.markTaskSharedItemsRead).toHaveBeenCalledWith({
				projectId: "p1",
				taskId: "t-img",
				kind: "images",
				itemIds: ["img1"],
			});
		});

		// A batch of three lands the user on the FIRST new image, not the last, and
		// hands the viewer the frozen unread ids — opening marks them read, so
		// nothing downstream can still see which ones were new.
		it("opens on the first unread image of a batch and passes the frozen new ids", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue(oneProject);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1", activeTaskId: "t-img" }),
			});

			await renderApp();
			const images = [
				{ ...sharedImage, id: "old", isUnread: false },
				{ ...sharedImage, id: "n1" },
				{ ...sharedImage, id: "n2" },
				{ ...sharedImage, id: "n3" },
			];
			act(() => {
				window.dispatchEvent(new CustomEvent("dev3:openImageViewer", {
					detail: { taskId: "t-img", projectId: "p1", images },
				}));
			});

			const viewer = await screen.findByTestId("image-viewer");
			expect(viewer).toHaveAttribute("data-initial-index", "1");
			expect(viewer).toHaveAttribute("data-new-ids", "n1,n2,n3");
		});

		it("falls back to the newest image when nothing is unread", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue(oneProject);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1", activeTaskId: "t-img" }),
			});

			await renderApp();
			act(() => {
				window.dispatchEvent(new CustomEvent("dev3:openImageViewer", {
					detail: {
						taskId: "t-img",
						projectId: "p1",
						images: [{ ...sharedImage, id: "a", isUnread: false }, { ...sharedImage, id: "b", isUnread: false }],
					},
				}));
			});

			const viewer = await screen.findByTestId("image-viewer");
			expect(viewer).toHaveAttribute("data-initial-index", "1");
			expect(viewer).toHaveAttribute("data-new-ids", "");
		});

		it("fullscreen open-mode: clicking the toast opens the full-page task view", async () => {
			localStorage.setItem("dev3-task-open-mode", "fullscreen");
			vi.mocked(api.request.getProjects).mockResolvedValue(oneProject);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1" }),
			});

			await renderApp();
			dispatchShowImage();
			await userEvent.click(await screen.findByRole("button", { name: "#42 · Alpha · Some task — Agent shared an image" }));

			expect(await screen.findByTestId("task-screen")).toBeInTheDocument();
			expect(screen.getByTestId("image-viewer")).toBeInTheDocument();
		});
	});

	describe("file preview focus", () => {
		const oneProject = [
			{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
		];
		const openPreview = (taskId?: string, returnFocus?: "opener") => act(() => {
			window.dispatchEvent(new CustomEvent("dev3:openFilePreview", { detail: { path: "/a/x.ts", taskId, returnFocus } }));
		});

		beforeEach(() => {
			vi.mocked(api.request.getProjects).mockResolvedValue(oneProject);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1", activeTaskId: "t-img" }),
			});
		});

		it("hands the keyboard back to the task terminal on close even when focus was on body", async () => {
			await renderApp();
			const onFocusRequest = vi.fn();
			const unsubscribe = subscribeTaskTerminalFocus("t-img", onFocusRequest);
			openPreview("t-img");
			await userEvent.click(await screen.findByRole("button", { name: "Close file preview" }));
			await waitFor(() => expect(onFocusRequest).toHaveBeenCalledWith({ currentPane: true }));
			unsubscribe();
		});

		it("leaves the keyboard with the opener when it asked for focus back", async () => {
			await renderApp();
			const onFocusRequest = vi.fn();
			const unsubscribe = subscribeTaskTerminalFocus("t-img", onFocusRequest);
			openPreview("t-img", "opener");
			await userEvent.click(await screen.findByRole("button", { name: "Close file preview" }));
			await waitFor(() => expect(screen.queryByRole("button", { name: "Close file preview" })).not.toBeInTheDocument());
			await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
			unsubscribe();
			expect(onFocusRequest).not.toHaveBeenCalled();
		});

		it("requests no terminal focus when the preview was opened over a modal", async () => {
			await renderApp();
			const onFocusRequest = vi.fn();
			const unsubscribe = subscribeTaskTerminalFocus("t-img", onFocusRequest);
			const modal = document.createElement("div");
			modal.setAttribute("aria-modal", "true");
			document.body.appendChild(modal);
			try {
				openPreview("t-img");
				await userEvent.click(await screen.findByRole("button", { name: "Close file preview" }));
				await waitFor(() => expect(screen.queryByRole("button", { name: "Close file preview" })).not.toBeInTheDocument());
				await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
				expect(onFocusRequest).not.toHaveBeenCalled();
			} finally {
				modal.remove();
				unsubscribe();
			}
		});

		it("hands the keyboard back when the modal under the preview is gone by the time it closes", async () => {
			await renderApp();
			const onFocusRequest = vi.fn();
			const unsubscribe = subscribeTaskTerminalFocus("t-img", onFocusRequest);
			const underOpen = document.createElement("div");
			underOpen.setAttribute("aria-modal", "true");
			document.body.appendChild(underOpen);
			try {
				openPreview("t-img");
				await screen.findByRole("button", { name: "Close file preview" });
				underOpen.remove();
				await userEvent.click(screen.getByRole("button", { name: "Close file preview" }));
				await waitFor(() => expect(onFocusRequest).toHaveBeenCalledWith({ currentPane: true }));
			} finally {
				underOpen.remove();
				unsubscribe();
			}
		});

		it("waits for the image viewer: closing the preview asks for nothing until the viewer closes too", async () => {
			await renderApp();
			const onFocusRequest = vi.fn();
			const unsubscribe = subscribeTaskTerminalFocus("t-img", onFocusRequest);
			openPreview("t-img");
			act(() => {
				window.dispatchEvent(new CustomEvent("dev3:openImageViewer", {
					detail: { taskId: "t-img", projectId: "p1", images: [{ id: "a", isUnread: false, storedPath: "/a/a.png", originalPath: "/tmp/a.png", name: "a.png", mime: "image/png", bytes: 1, createdAt: 0 }] },
				}));
			});
			await userEvent.click(await screen.findByRole("button", { name: "Close file preview" }));
			await waitFor(() => expect(screen.queryByRole("button", { name: "Close file preview" })).not.toBeInTheDocument());
			await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
			expect(onFocusRequest).not.toHaveBeenCalled();
			await userEvent.click(await screen.findByRole("button", { name: "Close image viewer" }));
			await waitFor(() => expect(onFocusRequest).toHaveBeenCalledWith({ currentPane: true }));
			unsubscribe();
		});

		it("hands the keyboard back when one preview replaces another", async () => {
			await renderApp();
			const onFocusRequest = vi.fn();
			const unsubscribe = subscribeTaskTerminalFocus("t-img", onFocusRequest);
			openPreview("t-img");
			await screen.findByRole("button", { name: "Close file preview" });
			openPreview("t-img");
			await userEvent.click(await screen.findByRole("button", { name: "Close file preview" }));
			await waitFor(() => expect(onFocusRequest).toHaveBeenCalledWith({ currentPane: true }));
			unsubscribe();
		});

		it("requests no terminal focus when the preview has no task", async () => {
			await renderApp();
			const onFocusRequest = vi.fn();
			const unsubscribe = subscribeTaskTerminalFocus("t-img", onFocusRequest);
			openPreview();
			await userEvent.click(await screen.findByRole("button", { name: "Close file preview" }));
			await waitFor(() => expect(screen.queryByRole("button", { name: "Close file preview" })).not.toBeInTheDocument());
			await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
			unsubscribe();
			expect(onFocusRequest).not.toHaveBeenCalled();
		});
	});

	describe("image viewer focus", () => {
		const oneProject = [
			{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
		];
		const image = { id: "a", isUnread: false, storedPath: "/a/a.png", originalPath: "/tmp/a.png", name: "a.png", mime: "image/png", bytes: 1, createdAt: 0 };
		const openViewer = () => act(() => {
			window.dispatchEvent(new CustomEvent("dev3:openImageViewer", {
				detail: { taskId: "t-img", projectId: "p1", images: [image] },
			}));
		});
		const closeViewer = async () => {
			await userEvent.click(await screen.findByRole("button", { name: "Close image viewer" }));
			await waitFor(() => expect(screen.queryByTestId("image-viewer")).not.toBeInTheDocument());
			await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
		};

		beforeEach(() => {
			vi.mocked(api.request.getProjects).mockResolvedValue(oneProject);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1", activeTaskId: "t-img" }),
			});
		});

		it("hands the keyboard back to the task terminal on close", async () => {
			await renderApp();
			const onFocusRequest = vi.fn();
			const unsubscribe = subscribeTaskTerminalFocus("t-img", onFocusRequest);
			openViewer();
			await closeViewer();
			unsubscribe();
			expect(onFocusRequest).toHaveBeenCalledWith({ currentPane: true });
		});

		it("hands the keyboard back when the modal under the viewer is gone by the time it closes", async () => {
			await renderApp();
			const onFocusRequest = vi.fn();
			const unsubscribe = subscribeTaskTerminalFocus("t-img", onFocusRequest);
			const underOpen = document.createElement("div");
			underOpen.setAttribute("aria-modal", "true");
			document.body.appendChild(underOpen);
			try {
				openViewer();
				await screen.findByTestId("image-viewer");
				underOpen.remove();
				await closeViewer();
				expect(onFocusRequest).toHaveBeenCalledWith({ currentPane: true });
			} finally {
				underOpen.remove();
				unsubscribe();
			}
		});

		it("requests no terminal focus when the viewer was opened over a modal", async () => {
			await renderApp();
			const onFocusRequest = vi.fn();
			const unsubscribe = subscribeTaskTerminalFocus("t-img", onFocusRequest);
			const modal = document.createElement("div");
			modal.setAttribute("aria-modal", "true");
			document.body.appendChild(modal);
			try {
				openViewer();
				await closeViewer();
				expect(onFocusRequest).not.toHaveBeenCalled();
			} finally {
				modal.remove();
				unsubscribe();
			}
		});
	});

	describe("unsolicited dialogs and the full-screen image viewer", () => {
		const oneProject = [
			{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
		];
		const image = { id: "a", isUnread: true, storedPath: "/a/a.png", originalPath: "/tmp/a.png", name: "a.png", mime: "image/png", bytes: 1, createdAt: 0 };
		const launchDialog = () => screen.queryByRole("dialog", { name: /Peer task|Start/i });

		beforeEach(() => {
			vi.mocked(api.request.getProjects).mockResolvedValue(oneProject);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1", activeTaskId: "t-img" }),
			});
		});

		async function requestLaunch() {
			await act(async () => {
				window.dispatchEvent(new CustomEvent("rpc:agentLaunchRequested", {
					detail: {
						requestId: "launch-under-viewer",
						taskId: "t9",
						projectId: "p1",
						taskTitle: "Peer task",
						targetStatus: "in-progress",
						scratch: false,
						requesterSeq: 42,
						requesterTitle: "Asking task",
						subject: { seqLabel: "7", projectName: "Alpha", overview: "Waiting to start." },
					},
				}));
			});
		}

		// The launch modal draws below the viewers; the viewers' own hold is covered in viewer-holds-unsolicited-dialogs.test.tsx.
		it("takes a launch request off screen while a viewer covers it, holds its auto-approval, and shows it again on close", async () => {
			await renderApp();
			await requestLaunch();
			expect(launchDialog()).toBeInTheDocument();
			expect(api.request.markAgentRequestShown).toHaveBeenCalledTimes(1);

			let release!: () => void;
			act(() => { release = holdUnsolicitedDialogsForViewer(); });
			expect(launchDialog()).toBeNull();
			expect(agentRequestsHeldForInput()).toEqual(["launch-under-viewer"]);

			act(() => release());
			await waitFor(() => expect(launchDialog()).toBeInTheDocument());
			// Shown again: the host re-arms its full countdown, in front of the user this time.
			expect(api.request.markAgentRequestShown).toHaveBeenCalledTimes(2);
		});

		it("does not drop an agent's shared image over a dialog on screen: its toast comes once the dialog is answered", async () => {
			startAutoClock();
			await renderApp();
			await requestLaunch();
			expect(launchDialog()).toBeInTheDocument();

			act(() => {
				window.dispatchEvent(new CustomEvent("rpc:cliShowImage", {
					detail: { taskId: "t-img", projectId: "p1", images: [image], newCount: 1, taskSeq: 42, taskTitle: "Some task", projectName: "Alpha" },
				}));
			});
			expect(screen.queryByTestId("image-viewer")).toBeNull();
			const sharedToast = { name: "#42 · Alpha · Some task — Agent shared an image" };
			expect(screen.queryByRole("button", sharedToast)).toBeNull();
			expect(launchDialog()).toBeInTheDocument();

			await userEvent.click(within(launchDialog()!).getByRole("button", { name: /decline/i }));
			await waitFor(() => expect(launchDialog()).toBeNull());
			expect(await screen.findByRole("button", sharedToast)).toBeInTheDocument();
		});
	});

	describe("CLI shared-artifact updates", () => {
		// The viewer is the task dock's built-in artifact panel.
		beforeEach(installTaskPanelBuiltins);
		const oneProject = [
			{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
		];
		const artifact = (id: string) => ({
			id,
			isUnread: true,
			kind: "html",
			title: `Artifact ${id}`,
			name: `${id}.html`,
			storedPath: `/a/shared-artifacts/${id}/${id}.html`,
			bytes: 1,
			createdAt: 0,
		});

		// The viewer is always mounted by App, never by a screen; the screen only
		// offers a docking slot for the default panel presentation. A task that is
		// not on screen has no slot, so it falls back to the popup —
		// decisions/2026/09/07/artifact-panel-default-popup-opt-in.md.
		it("hosts the artifact viewer itself, over whichever screen is open", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue(oneProject);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1" }),
			});

			await renderApp();
			act(() => {
				window.dispatchEvent(new CustomEvent("dev3:openArtifactViewer", {
					detail: { taskId: "t-archived", projectId: "p1", artifacts: [artifact("a")], index: 0 },
				}));
			});

			const card = await screen.findByTestId("artifact-viewer");
			expect(card).toHaveAttribute("data-fullscreen", "false");
			expect(card.parentElement).toHaveClass("fixed", "inset-0");
			expect(screen.getByTestId("artifact-viewer-fullscreen")).toBeInTheDocument();
			expect(screen.getByTestId("project-screen")).toBeInTheDocument();
		});

		it("replaces an open viewer with the latest artifact even when the window loses focus", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue(oneProject);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1", activeTaskId: "t-artifact" }),
			});

			await renderApp();
			act(() => {
				window.dispatchEvent(new CustomEvent("dev3:openArtifactViewer", {
					detail: { taskId: "t-artifact", projectId: "p1", artifacts: [artifact("a"), artifact("b")], index: 1 },
				}));
			});
			await waitFor(() => expect(screen.getByText("Artifact b")).toBeInTheDocument());
			expect(api.request.markTaskSharedItemsRead).toHaveBeenCalledWith({
				projectId: "p1",
				taskId: "t-artifact",
				kind: "artifacts",
				itemIds: ["a", "b"],
			});

			const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
			try {
				act(() => {
					window.dispatchEvent(new CustomEvent("rpc:cliShowArtifact", {
						detail: {
							taskId: "t-artifact",
							projectId: "p1",
							artifacts: [artifact("a"), artifact("b"), artifact("c")],
							newCount: 1,
						},
					}));
				});

				await waitFor(() => {
					expect(screen.getByText("Artifact c")).toBeInTheDocument();
					expect(screen.getByText("3 / 3")).toBeInTheDocument();
				});
			} finally {
				hasFocus.mockRestore();
			}
		});

		describe("published in the dev3 Agent task on screen", () => {
			async function publishOnTask(dev3Agent = true) {
				vi.mocked(api.request.getProjects).mockResolvedValue(oneProject);
				vi.mocked(api.request.getLastRoute).mockResolvedValue({
					route: JSON.stringify({ screen: "project", projectId: "p1", activeTaskId: "t-artifact" }),
				});
				vi.spyOn(document, "hasFocus").mockReturnValue(true);
				await renderApp();
				return () => act(() => {
					window.dispatchEvent(new CustomEvent("rpc:cliShowArtifact", {
						detail: { taskId: "t-artifact", projectId: "p1", artifacts: [artifact("a")], newCount: 1, taskSeq: 7, taskTitle: "Report", projectName: "Alpha", dev3Agent },
					}));
				});
			}
			afterEach(() => resetUserInputActivity());

			it("opens as a popup at once when the user is quiet", async () => {
				const publish = await publishOnTask();
				publish();
				expect(await screen.findByTestId("artifact-viewer")).toHaveAttribute("data-presentation", "popup");
			});

			it("waits unread while the user types or has a popup open, then opens by itself", async () => {
				resetUnsolicitedDialogTurn(60_000);
				const publish = await publishOnTask();
				fireEvent.keyDown(document.body, { key: "a", code: "KeyA" });
				fireEvent.keyUp(document.body, { key: "a", code: "KeyA" });
				publish();
				expect(screen.queryByTestId("artifact-viewer")).toBeNull();
				expect(api.request.markTaskSharedItemsRead).not.toHaveBeenCalled();

				const closePopup = claimPopup();
				resetUnsolicitedDialogTurn(0);
				await new Promise((resolve) => setTimeout(resolve, ARTIFACT_POPUP_RETRY_MS + 50));
				expect(screen.queryByTestId("artifact-viewer")).toBeNull();

				closePopup();
				expect(await screen.findByTestId("artifact-viewer")).toHaveAttribute("data-presentation", "popup");
			});

			it("becomes a toast when the user leaves the task before it could open", async () => {
				resetUnsolicitedDialogTurn(60_000);
				const publish = await publishOnTask();
				fireEvent.keyDown(document.body, { key: "a", code: "KeyA" });
				publish();
				act(() => {
					window.dispatchEvent(new CustomEvent("rpc:openDeepLink", { detail: { kind: "task", taskId: "t-other", projectId: "p1" } }));
				});
				expect(await screen.findByRole("button", { name: /#7 · Alpha · Report/ })).toBeInTheDocument();
				expect(screen.queryByTestId("artifact-viewer")).toBeNull();
			});

			it("does not wait in a terminal agent's task: the panel opens beside the terminal as before", async () => {
				resetUnsolicitedDialogTurn(60_000);
				const publish = await publishOnTask(false);
				fireEvent.keyDown(document.body, { key: "a", code: "KeyA" });
				publish();
				await waitFor(() => expect(screen.getByTestId("project-screen")).toHaveAttribute("data-dock-artifact", "true"));
			});
		});

		// Default presentation: the open task's pane is offered the docking slot.
		it("offers the docking slot to the open task's screen when no preference is stored", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue(oneProject);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1", activeTaskId: "t-artifact" }),
			});

			await renderApp();
			act(() => {
				window.dispatchEvent(new CustomEvent("dev3:openArtifactViewer", {
					detail: { taskId: "t-artifact", projectId: "p1", artifacts: [artifact("a")], index: 0 },
				}));
			});

			await waitFor(() => expect(screen.getByTestId("project-screen")).toHaveAttribute("data-dock-artifact", "true"));
		});

		// An artifact belonging to a task that is not the one on screen has no pane
		// of its own, so the slot stays closed and the popup is the only host.
		it("keeps the slot closed for an artifact of another task", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue(oneProject);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1", activeTaskId: "t-artifact" }),
			});

			await renderApp();
			act(() => {
				window.dispatchEvent(new CustomEvent("dev3:openArtifactViewer", {
					detail: { taskId: "t-other", projectId: "p1", artifacts: [artifact("a")], index: 0 },
				}));
			});

			const card = await screen.findByTestId("artifact-viewer");
			// A popup, never hidden: a viewer that never had a pane has no task screen
			// to wait for, so hiding it would swallow the artifact outright.
			expect(card).toHaveAttribute("data-presentation", "popup");
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-dock-artifact", "false");
		});

		it("keeps the slot closed when the popup preference is stored", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue(oneProject);
			vi.mocked(api.request.getGlobalSettings).mockResolvedValue({
				defaultAgentId: "builtin-claude",
				defaultConfigId: "claude-default",
				taskSortOrder: "oldest-first",
				updateChannel: "stable",
				openArtifactsInPopup: true,
			});
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1", activeTaskId: "t-artifact" }),
			});

			await renderApp();
			act(() => {
				window.dispatchEvent(new CustomEvent("dev3:openArtifactViewer", {
					detail: { taskId: "t-artifact", projectId: "p1", artifacts: [artifact("a")], index: 0 },
				}));
			});

			const card = await screen.findByTestId("artifact-viewer");
			expect(card).toHaveAttribute("data-presentation", "popup");
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-dock-artifact", "false");
		});

		// The bug this guards: leaving the task used to clear the docking slot, and the
		// same viewer re-hosted itself as a centred popup over whatever board came
		// next — decisions/2026/09/07/docked-artifact-waits-offscreen.md.
		it("hides a docked viewer when the route leaves its task, and brings it back", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue(oneProject);
			// Explicit: an earlier test in this file leaves the popup preference on.
			vi.mocked(api.request.getGlobalSettings).mockResolvedValue({
				defaultAgentId: "builtin-claude",
				defaultConfigId: "claude-default",
				taskSortOrder: "oldest-first",
				updateChannel: "stable",
			});
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1", activeTaskId: "t-artifact" }),
			});

			await renderApp();
			act(() => {
				window.dispatchEvent(new CustomEvent("dev3:openArtifactViewer", {
					detail: { taskId: "t-artifact", projectId: "p1", artifacts: [artifact("a")], index: 0 },
				}));
			});
			await waitFor(() => expect(screen.getByTestId("project-screen")).toHaveAttribute("data-dock-artifact", "true"));

			act(() => {
				window.dispatchEvent(new CustomEvent("rpc:openDeepLink", {
					detail: { kind: "task", taskId: "t-other", projectId: "p1" },
				}));
			});

			const card = await screen.findByTestId("artifact-viewer");
			await waitFor(() => expect(card).toHaveAttribute("data-presentation", "offscreen"));
			expect(screen.getByTestId("artifact-viewer-offscreen")).toBeInTheDocument();
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-dock-artifact", "false");

			// Still mounted, so coming back re-hosts the very same viewer.
			act(() => {
				window.dispatchEvent(new CustomEvent("rpc:openDeepLink", {
					detail: { kind: "task", taskId: "t-artifact", projectId: "p1" },
				}));
			});
			await waitFor(() => expect(screen.getByTestId("project-screen")).toHaveAttribute("data-dock-artifact", "true"));
			expect(screen.getByTestId("artifact-viewer")).not.toHaveAttribute("data-presentation", "offscreen");
			expect(screen.queryByTestId("artifact-viewer-offscreen")).not.toBeInTheDocument();
		});

		// The popup is what the user asked for, and a paneless surface has nothing to
		// go back to — neither hides when the route moves on.
		it("keeps a popup-preference viewer on screen after leaving the task", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue(oneProject);
			vi.mocked(api.request.getGlobalSettings).mockResolvedValue({
				defaultAgentId: "builtin-claude",
				defaultConfigId: "claude-default",
				taskSortOrder: "oldest-first",
				updateChannel: "stable",
				openArtifactsInPopup: true,
			});
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1", activeTaskId: "t-artifact" }),
			});

			await renderApp();
			act(() => {
				window.dispatchEvent(new CustomEvent("dev3:openArtifactViewer", {
					detail: { taskId: "t-artifact", projectId: "p1", artifacts: [artifact("a")], index: 0 },
				}));
			});
			await screen.findByTestId("artifact-viewer");

			act(() => {
				window.dispatchEvent(new CustomEvent("rpc:openDeepLink", {
					detail: { kind: "task", taskId: "t-other", projectId: "p1" },
				}));
			});

			await waitFor(() => expect(screen.getByTestId("project-screen")).toHaveAttribute("data-active-task-id", "t-other"));
			expect(screen.getByTestId("artifact-viewer")).toHaveAttribute("data-presentation", "popup");
		});

		it("keeps a paneless viewer on screen after leaving the task", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue(oneProject);
			// Explicit: an earlier test in this file leaves the popup preference on.
			vi.mocked(api.request.getGlobalSettings).mockResolvedValue({
				defaultAgentId: "builtin-claude",
				defaultConfigId: "claude-default",
				taskSortOrder: "oldest-first",
				updateChannel: "stable",
			});
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1", activeTaskId: "t-artifact" }),
			});

			await renderApp();
			act(() => {
				window.dispatchEvent(new CustomEvent("dev3:openArtifactViewer", {
					detail: { taskId: "t-artifact", projectId: "p1", artifacts: [artifact("a")], index: 0, paneless: true },
				}));
			});
			await screen.findByTestId("artifact-viewer");
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-dock-artifact", "false");

			act(() => {
				window.dispatchEvent(new CustomEvent("rpc:openDeepLink", {
					detail: { kind: "task", taskId: "t-other", projectId: "p1" },
				}));
			});

			await waitFor(() => expect(screen.getByTestId("project-screen")).toHaveAttribute("data-active-task-id", "t-other"));
			expect(screen.getByTestId("artifact-viewer")).toHaveAttribute("data-presentation", "popup");
		});

		// The inline diff replaces the pane that holds the dock, so the docked viewer
		// lost its slot and re-hosted itself as a popup over the diff the user just
		// asked for. The diff is the task's screen too: the panel waits offscreen.
		describe("while the inline diff is open", () => {
			const panelSettings = {
				defaultAgentId: "builtin-claude",
				defaultConfigId: "claude-default",
				taskSortOrder: "oldest-first" as const,
				updateChannel: "stable" as const,
			};

			async function renderOnTask() {
				vi.mocked(api.request.getProjects).mockResolvedValue(oneProject);
				vi.mocked(api.request.getGlobalSettings).mockResolvedValue(panelSettings);
				vi.mocked(api.request.getLastRoute).mockResolvedValue({
					route: JSON.stringify({ screen: "project", projectId: "p1", activeTaskId: "t-artifact" }),
				});
				await renderApp();
			}

			function openArtifact(taskId = "t-artifact") {
				act(() => {
					window.dispatchEvent(new CustomEvent("dev3:openArtifactViewer", {
						detail: { taskId, projectId: "p1", artifacts: [artifact("a")], index: 0 },
					}));
				});
			}

			it("hides the docked viewer behind the diff, and re-docks it when the diff closes", async () => {
				await renderOnTask();
				openArtifact();
				await waitFor(() => expect(screen.getByTestId("project-screen")).toHaveAttribute("data-dock-artifact", "true"));

				await userEvent.click(screen.getByTestId("mock-open-diff"));

				await waitFor(() => expect(screen.getByTestId("artifact-viewer")).toHaveAttribute("data-presentation", "offscreen"));
				expect(screen.getByTestId("artifact-viewer-offscreen")).toBeInTheDocument();
				expect(document.documentElement.dataset.artifactViewer).toBeUndefined();

				await userEvent.click(screen.getByTestId("mock-close-diff"));

				await waitFor(() => expect(screen.getByTestId("artifact-viewer")).not.toHaveAttribute("data-presentation", "offscreen"));
				expect(screen.getByTestId("project-screen")).toHaveAttribute("data-dock-artifact", "true");
				expect(screen.getByText("Artifact a")).toBeInTheDocument();
			});

			it("shows an artifact opened from the diff as a popup instead of hiding it", async () => {
				await renderOnTask();
				await userEvent.click(screen.getByTestId("mock-open-diff"));

				openArtifact();

				const card = await screen.findByTestId("artifact-viewer");
				expect(card).toHaveAttribute("data-presentation", "popup");
				expect(screen.getByTestId("project-screen")).toHaveAttribute("data-dock-artifact", "false");
			});

			it("raises the toast for a new artifact instead of covering the diff", async () => {
				await renderOnTask();
				await userEvent.click(screen.getByTestId("mock-open-diff"));

				act(() => {
					window.dispatchEvent(new CustomEvent("rpc:cliShowArtifact", {
						detail: { taskId: "t-artifact", projectId: "p1", artifacts: [artifact("a")], newCount: 1, taskSeq: 7, taskTitle: "Report", projectName: "Alpha" },
					}));
				});

				const toastButton = await screen.findByRole("button", { name: /#7 · Alpha · Report/ });
				expect(screen.queryByTestId("artifact-viewer")).not.toBeInTheDocument();
				// Nobody has seen it yet, so the artifact must stay unread until the click.
				expect(api.request.markTaskSharedItemsRead).not.toHaveBeenCalled();

				// The toast leaves the diff for the task screen, where the panel docks.
				await userEvent.click(toastButton);
				expect(api.request.markTaskSharedItemsRead).toHaveBeenCalledWith(expect.objectContaining({ taskId: "t-artifact", kind: "artifacts" }));
				await waitFor(() => expect(screen.getByTestId("project-screen")).toHaveAttribute("data-dock-artifact", "true"));
				expect(screen.getByTestId("artifact-viewer")).not.toHaveAttribute("data-presentation", "offscreen");
			});
		});
	});

	describe("agent-to-agent message toast", () => {
		const twoProjects = [
			{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
			{ id: "p2", name: "Secret", path: "/b", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "", sensitive: true },
		];

		afterEach(() => {
			setStreamerMode(false);
			delete document.documentElement.dataset.streamer;
			setAgentTrafficEnabledForTests(false);
			delete (api.request as { getTasks?: unknown }).getTasks;
		});

		const CARD = "#7 Coordinator → #42 Receiver — check the payload";

		/** Flip the beta on the way production does: through the settings mirror. */
		function enableTrafficBeta() {
			act(() => {
				syncAgentTrafficFromGlobalSettings({ experimentalAgentTraffic: true });
			});
		}

		/** The whole-card button: its name says it opens the sender. */
		function toastButton() {
			return screen.findByRole("button", { name: `Open sender task #7 Coordinator: ${CARD}` });
		}

		function trafficAction() {
			return screen.findByRole("button", { name: "Agent traffic" });
		}

		/** Answer the click-time lookup of a toast's end, per project. */
		function mockBoards(boards: Record<string, Array<{ id: string; status: string }>>) {
			(api.request as { getTasks?: unknown }).getTasks = vi.fn(({ projectId }: { projectId: string }) =>
				Promise.resolve(boards[projectId] ?? []),
			);
		}

		async function renderWithBoard() {
			vi.mocked(api.request.getProjects).mockResolvedValue(twoProjects);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1" }),
			});
			await renderApp();
		}

		function dispatchAgentMessage(detail: Record<string, unknown> = {}) {
			act(() => {
				window.dispatchEvent(new CustomEvent("rpc:agentMessage", {
					detail: {
						taskId: "t-receiver",
						projectId: "p1",
						toSeq: 42,
						toTitle: "Receiver",
						fromSeq: 7,
						fromTitle: "Coordinator",
						fromTaskId: "t-sender",
						preview: "check the payload",
						...detail,
					},
				}));
			});
		}

		/** The opted-out user: the beta ships on, so "off" is a stored false. */
		function disableTrafficBeta() {
			act(() => {
				syncAgentTrafficFromGlobalSettings({ experimentalAgentTraffic: false });
			});
		}

		it("stacks a burst behind the newest message and names each covered pair", async () => {
			await renderWithBoard();
			dispatchAgentMessage({ preview: "first" });
			dispatchAgentMessage({ preview: "second", fromSeq: 9, fromTaskId: "t-other", fromVariantIndex: 2 });
			dispatchAgentMessage({ preview: "third" });

			expect(await screen.findByText("third")).toBeInTheDocument();
			expect(document.querySelector("[data-toast-burst-count]")).toHaveTextContent("+2 earlier");
			expect(screen.getByRole("alert")).toHaveTextContent("Earlier: #9-2 → #42 ×1, #7 → #42 ×1.");
			expect(screen.getByRole("button", { name: "Dismiss 3 messages" })).toBeInTheDocument();
		});

		// The reported bug: the card opened agent traffic, and a toast raised over an
		// artifact turned every stray click into a trip there. The card now opens the
		// sender; traffic is only its own labelled action.
		it("the card opens the sender, exactly once, and never traffic with the beta on", async () => {
			mockBoards({ p1: [{ id: "t-sender", status: "in-progress" }, { id: "t-receiver", status: "in-progress" }] });
			await renderWithBoard();
			enableTrafficBeta();
			dispatchAgentMessage();
			const trafficOpens = vi.fn();
			window.addEventListener(OPEN_AGENT_TRAFFIC_LOG_EVENT, trafficOpens);

			await userEvent.click(await toastButton());

			await waitFor(() => {
				expect(screen.getByTestId("project-screen")).toHaveAttribute("data-active-task-id", "t-sender");
			});
			window.removeEventListener(OPEN_AGENT_TRAFFIC_LOG_EVENT, trafficOpens);
			expect(trafficOpens).not.toHaveBeenCalled();
			expect(screen.queryByTestId("agent-traffic-screen")).toBeNull();
			expect(api.request.getTasks).toHaveBeenCalledTimes(1);
			expect(api.request.getTasks).toHaveBeenCalledWith({ projectId: "p1" });
			expect(screen.queryByRole("button", { name: `Open sender task #7 Coordinator: ${CARD}` })).toBeNull();
		});

		it("the traffic action opens the traffic screen as a route that Back leaves", async () => {
			await renderWithBoard();
			enableTrafficBeta();
			dispatchAgentMessage();

			await userEvent.click(await trafficAction());

			expect(await screen.findByTestId("agent-traffic-screen")).toBeInTheDocument();
			// It is a route, not an overlay: the app header and Back come with it.
			expect(document.querySelector('header[aria-label="Application header"]')).not.toBeNull();
			// The fallback must NOT fire as well — that would navigate behind the screen.
			expect(screen.queryByTestId("project-screen")).toBeNull();

			// Back returns to where the click came from, in one press.
			await userEvent.click(screen.getByRole("button", { name: /^Back/ }));
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-project-id", "p1");
			expect(screen.queryByTestId("agent-traffic-screen")).toBeNull();
		});

		// The reported bug: standing on one board, a toast about traffic on ANOTHER
		// board opened the screen scoped to the board in view, so the message that
		// raised the toast was filtered out of its own destination. A notification
		// click always lands on all active projects (no seeded project id).
		// And the click is about ONE task, so the receiver arrives as the screen's
		// subject and opens selected — no hunting for the card the toast named.
		it("opens at all active projects when the traffic belongs to another board, with the receiver as subject", async () => {
			await renderWithBoard();
			enableTrafficBeta();
			dispatchAgentMessage({ projectId: "p2", fromProjectId: "p2", taskId: "t-receiver" });

			await userEvent.click(await trafficAction());

			const view = await screen.findByTestId("agent-traffic-screen");
			expect(view).toHaveAttribute("data-scope-project-id", "");
			expect(view).toHaveAttribute("data-focus-task-id", "t-receiver");
			expect(view).toHaveAttribute("data-focus-project-id", "p2");
		});

		// A deliberate entry has no subject: the shortcut must not arrive carrying
		// whichever task a toast happened to name earlier.
		it("carries no subject when the screen is opened by the shortcut", async () => {
			await renderWithBoard();
			enableTrafficBeta();

			await userEvent.keyboard("{Shift>}{Meta>}m{/Meta}{/Shift}");

			expect(await screen.findByTestId("agent-traffic-screen")).toHaveAttribute("data-focus-task-id", "");
		});

		// The row is fixed when the toast is raised: a beta switched on later adds no
		// traffic action, and the card still opens the sender its label names.
		it("names both sides, and keeps the sender as the card's destination when the beta is switched on mid-toast", async () => {
			await renderWithBoard();
			disableTrafficBeta();
			dispatchAgentMessage();
			expect(screen.getByRole("button", { name: "Open sender task #7 Coordinator" })).toBeInTheDocument();
			expect(screen.getByRole("button", { name: "Open recipient task #42 Receiver" })).toBeInTheDocument();
			enableTrafficBeta();

			await userEvent.click(await toastButton());

			await waitFor(() => {
				expect(screen.getByTestId("project-screen")).toHaveAttribute("data-active-task-id", "t-sender");
			});
			expect(screen.queryByTestId("agent-traffic-screen")).toBeNull();
			expect(screen.queryByRole("button", { name: "Agent traffic" })).toBeNull();
		});

		// Switched OFF mid-toast, there is no traffic screen left to open: the traffic
		// action falls back to the receiver, where the text landed.
		it("the traffic action falls back to the receiver when the beta is switched off mid-toast", async () => {
			await renderWithBoard();
			enableTrafficBeta();
			dispatchAgentMessage();
			const action = await trafficAction();
			disableTrafficBeta();

			await userEvent.click(action);

			await waitFor(() => {
				expect(screen.getByTestId("project-screen")).toHaveAttribute("data-active-task-id", "t-receiver");
			});
			expect(screen.queryByTestId("agent-traffic-screen")).toBeNull();
		});

		it("each sender/recipient action and header link opens that task, never the traffic screen", async () => {
			mockBoards({ p1: [{ id: "t-sender", status: "in-progress" }, { id: "t-receiver", status: "in-progress" }] });
			await renderWithBoard();
			enableTrafficBeta();
			const trafficOpens = vi.fn();
			window.addEventListener(OPEN_AGENT_TRAFFIC_LOG_EVENT, trafficOpens);
			try {
				for (const [name, expected] of [
					["Sender #7", "t-sender"],
					["Recipient #42", "t-receiver"],
					["Open sender task #7 Coordinator", "t-sender"],
					["Open recipient task #42 Receiver", "t-receiver"],
				] as const) {
					dispatchAgentMessage();
					await toastButton();

					await userEvent.click(screen.getByRole("button", { name }));

					await waitFor(() => {
						expect(screen.getByTestId("project-screen")).toHaveAttribute("data-active-task-id", expected);
					});
					// The click did not also fall through to the card's own destination — not
					// even on the way: a traffic hop followed by the task would end up here too.
					expect(trafficOpens, name).not.toHaveBeenCalled();
					expect(screen.queryByTestId("agent-traffic-screen")).toBeNull();
					// Acting is answering: the toast goes.
					expect(screen.queryByRole("button", { name: `Open sender task #7 Coordinator: ${CARD}` })).toBeNull();
				}
			} finally {
				window.removeEventListener(OPEN_AGENT_TRAFFIC_LOG_EVENT, trafficOpens);
			}
		});

		it("draws both task names in the header as underlined links that keep the number", async () => {
			await renderWithBoard();
			enableTrafficBeta();
			dispatchAgentMessage({ fromTitle: "A very long sender title that will not fit in one line of a toast" });
			await screen.findByRole("button", { name: /^Open sender task #7 A very long.*: #7 A very long/ });

			const header = document.querySelector("[data-toast-context]") as HTMLElement;
			const links = Array.from(header.querySelectorAll("button"));
			expect(links).toHaveLength(2);
			for (const link of links) expect(link.className).toContain("underline");
			// The number is its own untruncated span; only the title takes the ellipsis.
			expect(links[0]!.firstElementChild).toHaveTextContent("#7");
			expect(links[0]!.firstElementChild!.className).not.toContain("truncate");
			expect(links[0]!.children[1]!.className).toContain("truncate");
		});

		// Same rule when both ends sit on the board in view: the destination does not
		// depend on where the message came from, only on how the screen was opened.
		it("the traffic action opens the traffic screen at all active projects with the receiver as subject for same-board traffic too", async () => {
			await renderWithBoard();
			enableTrafficBeta();
			dispatchAgentMessage();
			await toastButton();

			await userEvent.click(screen.getByRole("button", { name: "Agent traffic" }));

			const view = await screen.findByTestId("agent-traffic-screen");
			expect(view).toHaveAttribute("data-scope-project-id", "");
			expect(view).toHaveAttribute("data-focus-task-id", "t-receiver");
		});

		// Cross-project: the sender opens on ITS board, and both ends say which board.
		it("opens a sender on another board there, naming both projects", async () => {
			mockBoards({ p3: [{ id: "t-sender", status: "in-progress" }] });
			vi.mocked(api.request.getProjects).mockResolvedValue([
				...twoProjects,
				{ id: "p3", name: "Billing", path: "/c", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
			]);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({ route: JSON.stringify({ screen: "project", projectId: "p1" }) });
			await renderApp();
			enableTrafficBeta();
			dispatchAgentMessage({ fromProjectId: "p3" });

			const header = await waitFor(() => document.querySelector("[data-toast-context]") as HTMLElement);
			expect(header).toHaveTextContent("· Billing");
			expect(header).toHaveTextContent("· Alpha");

			await userEvent.click(screen.getByRole("button", { name: "Sender #7" }));

			await waitFor(() => {
				expect(screen.getByTestId("project-screen")).toHaveAttribute("data-project-id", "p3");
			});
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-active-task-id", "t-sender");
		});

		// A variant group shares one seq; `#7-2` names the exact attempt.
		it("names variant attempts with their index", async () => {
			await renderWithBoard();
			enableTrafficBeta();
			dispatchAgentMessage({ fromVariantIndex: 2, toVariantIndex: 1 });
			await screen.findByRole("button", { name: /^Open sender task #7-2 Coordinator: #7-2 Coordinator → #42-1 Receiver/ });

			expect(screen.getByRole("button", { name: "Sender #7-2" })).toBeInTheDocument();
			expect(screen.getByRole("button", { name: "Recipient #42-1" })).toBeInTheDocument();
		});

		// A sender deleted while its toast was up: the card says so and goes nowhere
		// else — not the recipient, not traffic.
		it("the card says a deleted sender is gone instead of opening anything else", async () => {
			mockBoards({ p1: [{ id: "t-receiver", status: "in-progress" }] });
			await renderWithBoard();
			enableTrafficBeta();
			dispatchAgentMessage();
			const trafficOpens = vi.fn();
			window.addEventListener(OPEN_AGENT_TRAFFIC_LOG_EVENT, trafficOpens);

			await userEvent.click(await toastButton());

			expect(await screen.findByText("Task #7 no longer exists")).toBeInTheDocument();
			window.removeEventListener(OPEN_AGENT_TRAFFIC_LOG_EVENT, trafficOpens);
			expect(trafficOpens).not.toHaveBeenCalled();
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-active-task-id", "");
		});

		it("says a deleted task is gone instead of opening an empty screen", async () => {
			mockBoards({ p1: [{ id: "t-receiver", status: "in-progress" }] });
			await renderWithBoard();
			enableTrafficBeta();
			dispatchAgentMessage();
			await toastButton();

			await userEvent.click(screen.getByRole("button", { name: "Sender #7" }));

			expect(await screen.findByText("Task #7 no longer exists")).toBeInTheDocument();
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-active-task-id", "");
		});

		it("opens a finished task as its board card, without resuming it", async () => {
			mockBoards({ p1: [{ id: "t-sender", status: "completed" }] });
			await renderWithBoard();
			enableTrafficBeta();
			dispatchAgentMessage();
			await toastButton();

			await userEvent.click(screen.getByRole("button", { name: "Sender #7" }));

			await waitFor(() => {
				expect(screen.getByTestId("project-screen")).toHaveAttribute("data-task-detail-id", "t-sender");
			});
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-active-task-id", "");
		});

		// A record queued before the sender id existed: no link to a task we cannot
		// name, and the card is inert rather than guessing — not the recipient (which
		// the host would resolve from a task id), not traffic.
		it("keeps the sender as plain text and the card inert when the payload has no sender id", async () => {
			await renderWithBoard();
			enableTrafficBeta();
			dispatchAgentMessage({ fromTaskId: undefined });
			await trafficAction();

			expect(screen.queryByRole("button", { name: /Open sender task/ })).toBeNull();
			expect(document.querySelector("[data-toast-context]")).toHaveTextContent("#7 Coordinator");
			const toastRoot = document.querySelector("[data-toast-id]") as HTMLElement;
			expect(within(toastRoot).queryByRole("button", { name: /check the payload/ })).toBeNull();
			const trafficOpens = vi.fn();
			window.addEventListener(OPEN_AGENT_TRAFFIC_LOG_EVENT, trafficOpens);

			await userEvent.click(within(toastRoot).getByText("check the payload"));

			window.removeEventListener(OPEN_AGENT_TRAFFIC_LOG_EVENT, trafficOpens);
			expect(trafficOpens).not.toHaveBeenCalled();
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-active-task-id", "");
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-task-detail-id", "");
			expect(document.querySelector("[data-toast-id]")).not.toBeNull();
		});

		it("dismisses without navigating anywhere", async () => {
			await renderWithBoard();
			enableTrafficBeta();
			dispatchAgentMessage();
			await toastButton();

			const toastRoot = (await toastButton()).closest("[data-toast-id]") as HTMLElement;
			await userEvent.click(within(toastRoot).getByRole("button", { name: "Dismiss" }));

			expect(screen.queryByRole("button", { name: `Open sender task #7 Coordinator: ${CARD}` })).toBeNull();
			expect(screen.queryByTestId("agent-traffic-screen")).toBeNull();
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-active-task-id", "");
		});

		it("reaches every destination by keyboard in reading order", async () => {
			await renderWithBoard();
			enableTrafficBeta();
			dispatchAgentMessage();
			const card = await toastButton();

			const toastRoot = card.closest("[data-toast-id]") as HTMLElement;
			const order = Array.from(toastRoot.querySelectorAll("button")).map((b) => b.getAttribute("aria-label"));
			expect(order).toEqual([
				"Open sender task #7 Coordinator",
				"Open recipient task #42 Receiver",
				"Sender #7",
				null,
				"Recipient #42",
				`Open sender task #7 Coordinator: ${CARD}`,
				"Dismiss",
			]);
			expect(Array.from(toastRoot.querySelectorAll("[data-toast-actions] button")).map((b) => b.textContent)).toEqual([
				"#7",
				"Agent traffic",
				"#42",
			]);
			for (const button of toastRoot.querySelectorAll("button")) expect(button).not.toHaveAttribute("tabindex", "-1");

			screen.getByRole("button", { name: "Recipient #42" }).focus();
			await userEvent.keyboard("{Enter}");
			await waitFor(() => {
				expect(screen.getByTestId("project-screen")).toHaveAttribute("data-active-task-id", "t-receiver");
			});
		});

		// The shortcut toggles the screen; a toast has nothing to toggle back to, so
		// it stays put. Navigating again would push a second identical route and make
		// the next Back press do nothing visible.
		it("stays put, and adds no history entry, when the click lands on the screen itself", async () => {
			await renderWithBoard();
			enableTrafficBeta();
			dispatchAgentMessage();
			await userEvent.keyboard("{Shift>}{Meta>}m{/Meta}{/Shift}");
			expect(await screen.findByTestId("agent-traffic-screen")).toBeInTheDocument();

			await userEvent.click(await trafficAction());

			expect(screen.getAllByTestId("agent-traffic-screen")).toHaveLength(1);

			// One Back leaves the screen. A duplicated entry would land on it again.
			await userEvent.click(screen.getByRole("button", { name: /^Back/ }));
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-project-id", "p1");
			expect(screen.queryByTestId("agent-traffic-screen")).toBeNull();
		});

		// Keyboard parity: the toast's hit area is a real button, and Enter on it
		// must reach the same destination a pointer click does.
		it("opens the sender from the keyboard too", async () => {
			await renderWithBoard();
			enableTrafficBeta();
			dispatchAgentMessage();

			(await toastButton()).focus();
			await userEvent.keyboard("{Enter}");

			await waitFor(() => {
				expect(screen.getByTestId("project-screen")).toHaveAttribute("data-active-task-id", "t-sender");
			});
			expect(screen.queryByTestId("agent-traffic-screen")).toBeNull();
		});

		// An ordinary `dev3 notify` toast is not traffic — the beta must not steal
		// its click away from the task it points at.
		it("leaves an unrelated CLI toast pointing at its task", async () => {
			await renderWithBoard();
			enableTrafficBeta();
			act(() => {
				window.dispatchEvent(new CustomEvent("rpc:cliToast", {
					detail: { taskId: "t-receiver", projectId: "p1", message: "build finished", level: "success" },
				}));
			});

			await userEvent.click(await screen.findByRole("button", { name: /build finished/ }));

			await waitFor(() => {
				expect(screen.getByTestId("project-screen")).toHaveAttribute("data-active-task-id", "t-receiver");
			});
			expect(screen.queryByTestId("agent-traffic-screen")).toBeNull();
		});

		it("renders a keyed CLI toast with its params", async () => {
			await renderWithBoard();
			act(() => {
				window.dispatchEvent(new CustomEvent("rpc:cliToast", {
					detail: {
						taskId: "t-receiver", projectId: "p1", message: "fallback", level: "error",
						messageKey: "kanban.cleanupFailedDeleted", messageParams: { code: 3 },
					},
				}));
			});

			expect(await screen.findByText("Cleanup script failed (exit 3). Leftovers may remain.")).toBeInTheDocument();
		});

		it("shows the reason of a keyed CLI toast that carries a param", async () => {
			await renderWithBoard();
			act(() => {
				window.dispatchEvent(new CustomEvent("rpc:cliToast", {
					detail: {
						taskId: "t-receiver", projectId: "p1", message: "fallback", level: "error",
						messageKey: "kanban.cleanupTimedOut", messageParams: { minutes: 10 },
					},
				}));
			});

			expect(await screen.findByText(/ran past 10 min and was stopped/)).toBeInTheDocument();
		});

		it("says the task is gone when a CLI toast's task no longer exists", async () => {
			mockBoards({ p1: [] });
			await renderWithBoard();
			act(() => {
				window.dispatchEvent(new CustomEvent("rpc:cliToast", {
					detail: { taskId: "t-deleted", projectId: "p1", message: "Cleanup failed", level: "error", taskSeq: 9 },
				}));
			});

			await userEvent.click(await screen.findByRole("button", { name: /Cleanup failed/ }));

			expect(await screen.findByText("Task #9 no longer exists")).toBeInTheDocument();
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-active-task-id", "");
		});

		it("says so without a number when the CLI toast carries none", async () => {
			mockBoards({ p1: [] });
			await renderWithBoard();
			act(() => {
				window.dispatchEvent(new CustomEvent("rpc:cliToast", {
					detail: { taskId: "t-deleted", projectId: "p1", message: "Build finished", level: "info" },
				}));
			});

			await userEvent.click(await screen.findByRole("button", { name: /Build finished/ }));

			expect(await screen.findByText("This task no longer exists")).toBeInTheDocument();
		});

		/** A preparation-failed toast about a task on the other board (p2) while p1 is open. */
		function failPreparationOffBoard() {
			act(() => {
				window.dispatchEvent(new CustomEvent("rpc:taskPreparationFailed", {
					detail: { taskId: "t-far", projectId: "p2", taskTitle: "Far task", error: "boom" },
				}));
			});
			return screen.findByRole("button", { name: /Couldn't prepare "Far task"/ });
		}

		it("says an off-board toast's task is gone when it was deleted before the click", async () => {
			mockBoards({ p2: [] });
			await renderWithBoard();
			await userEvent.click(await failPreparationOffBoard());

			expect(await screen.findByText("This task no longer exists")).toBeInTheDocument();
			expect(api.request.getTasks).toHaveBeenCalledWith({ projectId: "p2" });
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-active-task-id", "");
		});

		it("opens an off-board toast's finished task as its card, not as a live task", async () => {
			mockBoards({ p2: [{ id: "t-far", status: "completed" }] });
			await renderWithBoard();
			await userEvent.click(await failPreparationOffBoard());

			await waitFor(() => {
				expect(screen.getByTestId("project-screen")).toHaveAttribute("data-task-detail-id", "t-far");
			});
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-active-task-id", "");
		});

		it("opens a CLI toast's task as its board card while it is still tearing down", async () => {
			mockBoards({ p1: [{ id: "t-closing", status: "review-by-user", runtimeState: { runtime: "tearing-down" } } as never] });
			await renderWithBoard();
			act(() => {
				window.dispatchEvent(new CustomEvent("rpc:cliToast", {
					detail: { taskId: "t-closing", projectId: "p1", message: "Cleanup failed", level: "error", taskSeq: 9 },
				}));
			});

			await userEvent.click(await screen.findByRole("button", { name: /Cleanup failed/ }));

			await waitFor(() => {
				expect(screen.getByTestId("project-screen")).toHaveAttribute("data-task-detail-id", "t-closing");
			});
		});

		it("opens a CLI toast that names the card as its card, though the task still looks active", async () => {
			mockBoards({ p1: [{ id: "t-reset", status: "in-progress", runtimeState: { runtime: "idle" } } as never] });
			await renderWithBoard();
			act(() => {
				window.dispatchEvent(new CustomEvent("rpc:cliToast", {
					detail: { taskId: "t-reset", projectId: "p1", message: "Cleanup failed", level: "error", taskSeq: 9, openAsCard: true },
				}));
			});

			await userEvent.click(await screen.findByRole("button", { name: /Cleanup failed/ }));

			await waitFor(() => {
				expect(screen.getByTestId("project-screen")).toHaveAttribute("data-task-detail-id", "t-reset");
			});
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-active-task-id", "");
		});

		it("opens a completed task's CLI toast as its board card", async () => {
			mockBoards({ p1: [{ id: "t-done", status: "completed" }] });
			await renderWithBoard();
			act(() => {
				window.dispatchEvent(new CustomEvent("rpc:cliToast", {
					detail: { taskId: "t-done", projectId: "p1", message: "Cleanup failed", level: "error", taskSeq: 9 },
				}));
			});

			await userEvent.click(await screen.findByRole("button", { name: /Cleanup failed/ }));

			await waitFor(() => {
				expect(screen.getByTestId("project-screen")).toHaveAttribute("data-task-detail-id", "t-done");
			});
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-active-task-id", "");
		});

		// The traffic screen already shows the message in full; a toast on top of it
		// previews what is right there and covers its own destination. Suppression is
		// about THIS message on ITS screen: an ordinary `dev3 notify` still gets through.
		it("raises no toast for the message while this window is on the traffic screen, but leaves an unrelated CLI toast visible", async () => {
			await renderWithBoard();
			enableTrafficBeta();
			await userEvent.keyboard("{Shift>}{Meta>}m{/Meta}{/Shift}");
			expect(await screen.findByTestId("agent-traffic-screen")).toBeInTheDocument();

			dispatchAgentMessage();

			expect(screen.queryByRole("button", { name: /check the payload/ })).not.toBeInTheDocument();

			act(() => {
				window.dispatchEvent(new CustomEvent("rpc:cliToast", {
					detail: { taskId: "t-receiver", projectId: "p1", message: "build finished", level: "success" },
				}));
			});

			expect(await screen.findByRole("button", { name: /build finished/ })).toBeInTheDocument();
		});

		it("drops the toast when the SENDER's project is sensitive on camera", async () => {
			await renderWithBoard();
			setStreamerMode(true);
			dispatchAgentMessage({ fromProjectId: "p2" });

			expect(screen.queryByText(/Coordinator/)).not.toBeInTheDocument();
		});
	});

	describe("task closed without an approval dialog", () => {
		const projects = [
			{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
			{ id: "p2", name: "Secret", path: "/b", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "", sensitive: true },
		];
		const coordinator = { kind: "task", taskId: "t-coord", projectId: "p1", seq: 7, title: "Coordinator" };
		// Arrivals are batched until they go quiet for 1.5s.
		const AFTER_BATCH = { timeout: 4000 };

		afterEach(() => {
			setStreamerMode(false);
			delete (api.request as { getTasks?: unknown }).getTasks;
		});

		async function renderWithBoard() {
			vi.mocked(api.request.getProjects).mockResolvedValue(projects);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1" }),
			});
			await renderApp();
		}

		function dispatchClosed(detail: Record<string, unknown> = {}) {
			act(() => {
				window.dispatchEvent(new CustomEvent("rpc:agentClosedTask", {
					detail: { taskId: "t-42", projectId: "p1", seq: 42, title: "Ship it", status: "completed", by: coordinator, ...detail },
				}));
			});
		}

		it("names the task and the coordinator that completed it, and the coordinator action opens it", async () => {
			startAutoClock();
			(api.request as { getTasks?: unknown }).getTasks = vi.fn(() =>
				Promise.resolve([{ id: "t-coord", status: "in-progress" }, { id: "t-42", status: "completed" }]),
			);
			await renderWithBoard();
			dispatchClosed();

			const card = await screen.findByRole("button", { name: "Open task #42 Ship it: #42 · Alpha · Ship it — Completed by #7 Coordinator" }, AFTER_BATCH);
			expect(card).toBeInTheDocument();

			await userEvent.click(screen.getByRole("button", { name: "Open #7 Coordinator, which closed it" }));
			await waitFor(() => {
				expect(screen.getByTestId("project-screen")).toHaveAttribute("data-active-task-id", "t-coord");
			});
		});

		it("says when the task's own agent completed it", async () => {
			startAutoClock();
			await renderWithBoard();
			dispatchClosed({ by: { kind: "self" } });

			expect(await screen.findByText("Its agent completed it on its own", undefined, AFTER_BATCH)).toBeInTheDocument();
		});

		it("folds a bulk completion into one toast instead of one per task", async () => {
			startAutoClock();
			await renderWithBoard();
			for (const [id, seq, title] of [["t-41", 41, "One"], ["t-42", 42, "Two"], ["t-43", 43, "Three"], ["t-44", 44, "Four"]] as const) {
				dispatchClosed({ taskId: id, seq, title });
			}

			expect(await screen.findByText("4 tasks completed by #7 Coordinator: #41 One, #42 Two, #43 Three and 1 more", undefined, AFTER_BATCH)).toBeInTheDocument();
			expect(screen.getAllByText(/completed by #7/)).toHaveLength(1);
		});

		it("drops the toast when the closed task's project is sensitive on camera", async () => {
			startAutoClock();
			await renderWithBoard();
			setStreamerMode(true);
			dispatchClosed({ projectId: "p2" });
			dispatchClosed({ taskId: "t-43", seq: 43, title: "Visible" });

			expect(await screen.findByText("Completed by #7 Coordinator", undefined, AFTER_BATCH)).toBeInTheDocument();
			expect(screen.queryByText(/Ship it/)).not.toBeInTheDocument();
		});
	});

	describe("toast overflow attention routing", () => {
		const oneProject = [
			{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
		];

		function dispatchToast(message: string) {
			act(() => {
				window.dispatchEvent(new CustomEvent("rpc:cliToast", {
					detail: { taskId: "t-overflow", projectId: "p1", message, level: "info" },
				}));
			});
		}

		it("routes task identity from renderer to forced attention on eviction", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue(oneProject);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1" }),
			});

			await renderApp();
			for (let index = 1; index <= 6; index += 1) dispatchToast(`Overflow ${index}`);

			await waitFor(() => expect(screen.getByTestId("project-screen")).toHaveAttribute("data-bell-count", "1"));
			expect(screen.queryByText("Overflow 1")).not.toBeInTheDocument();
			expect(screen.getByText("Overflow 6")).toBeInTheDocument();
		});

		it("applies a custom duration to a CLI toast", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue(oneProject);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1" }),
			});

			await renderApp();
			vi.useFakeTimers();
			try {
				act(() => {
					window.dispatchEvent(new CustomEvent("rpc:cliToast", {
						detail: { taskId: null, projectId: null, message: "Brief toast", level: "info", durationMs: 2_000 },
					}));
				});

				expect(screen.getByText("Brief toast")).toBeInTheDocument();
				act(() => vi.advanceTimersByTime(1_999));
				expect(screen.getByText("Brief toast")).toBeInTheDocument();
				act(() => vi.advanceTimersByTime(1));
				expect(screen.queryByText("Brief toast")).not.toBeInTheDocument();
			} finally {
				vi.useRealTimers();
			}
		});

		it("does not double-count image or artifact attention when their toasts overflow", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue(oneProject);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1" }),
			});

			await renderApp();
			act(() => {
				window.dispatchEvent(new CustomEvent("rpc:cliShowImage", {
					detail: {
						taskId: "t-overflow",
						projectId: "p1",
						images: [{ id: "img-1", storedPath: "/tmp/image.png", originalPath: "/tmp/image.png", name: "image.png", mime: "image/png", bytes: 1, createdAt: 0 }],
						newCount: 1,
					},
				}));
				window.dispatchEvent(new CustomEvent("rpc:cliShowArtifact", {
					detail: {
						taskId: "t-overflow",
						projectId: "p1",
						artifacts: [{ id: "artifact-1", storedPath: "/tmp/artifact.html", name: "artifact.html", mime: "text/html", bytes: 1, createdAt: 0 }],
						newCount: 1,
					},
				}));
			});
			for (let index = 1; index <= 5; index += 1) dispatchToast(`Overflow ${index}`);

			await waitFor(() => expect(screen.getByTestId("project-screen")).toHaveAttribute("data-bell-count", "2"));
		});

		it("lowers the badge when `dev3 attention --clear` arrives", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue(oneProject);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1" }),
			});

			await renderApp();
			act(() => {
				window.dispatchEvent(new CustomEvent("rpc:cliAttention", {
					detail: { taskId: "t-overflow", projectId: "p1", reason: "blocked" },
				}));
				window.dispatchEvent(new CustomEvent("rpc:cliAttention", {
					detail: { taskId: "t-overflow", projectId: "p1", reason: "still blocked" },
				}));
			});
			await waitFor(() => expect(screen.getByTestId("project-screen")).toHaveAttribute("data-bell-count", "2"));

			act(() => {
				window.dispatchEvent(new CustomEvent("rpc:cliAttention", {
					detail: { taskId: "t-overflow", projectId: "p1", reason: "", clear: true },
				}));
			});

			await waitFor(() => expect(screen.getByTestId("project-screen")).toHaveAttribute("data-bell-count", "0"));
		});

		it("takes back only the bell whose cause went away, leaving the task's other bells ringing", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue(oneProject);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1" }),
			});

			await renderApp();
			act(() => {
				window.dispatchEvent(new CustomEvent("rpc:cliAttention", { detail: { taskId: "t-overflow", projectId: "p1", reason: "The agent asks: Which database?" } }));
				window.dispatchEvent(new CustomEvent("rpc:cliAttention", { detail: { taskId: "t-overflow", projectId: "p1", reason: "CI failed" } }));
			});
			await waitFor(() => expect(screen.getByTestId("project-screen")).toHaveAttribute("data-bell-count", "2"));

			act(() => {
				// A question that never rang here, then the one that did.
				window.dispatchEvent(new CustomEvent("rpc:cliAttention", { detail: { taskId: "t-overflow", reason: "The agent asks: Which port?", withdraw: true } }));
				window.dispatchEvent(new CustomEvent("rpc:cliAttention", { detail: { taskId: "t-overflow", reason: "The agent asks: Which database?", withdraw: true } }));
			});
			await waitFor(() => expect(screen.getByTestId("project-screen")).toHaveAttribute("data-bell-count", "1"));
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-bell-reasons", JSON.stringify(["CI failed"]));
		});

		it("takes an early questions badge back when its card never got to wait", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue(oneProject);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({ route: JSON.stringify({ screen: "project", projectId: "p1" }) });
			await renderApp();
			act(() => {
				window.dispatchEvent(new CustomEvent("rpc:cliAttention", { detail: { taskId: "t-overflow", projectId: "p1", reason: "CI failed" } }));
				window.dispatchEvent(new CustomEvent("rpc:cliAttention", { detail: { taskId: "t-overflow", projectId: "p1", reason: "", kind: "questions", beforeMoveOf: null } }));
			});
			await waitFor(() => expect(screen.getByTestId("project-screen")).toHaveAttribute("data-bell-count", "2"));
			act(() => {
				window.dispatchEvent(new CustomEvent("rpc:cliAttention", { detail: { taskId: "t-overflow", reason: "", kind: "questions", withdraw: true } }));
			});
			await waitFor(() => expect(screen.getByTestId("project-screen")).toHaveAttribute("data-bell-count", "1"));
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-bell-reasons", JSON.stringify(["CI failed"]));
		});

		it("words a questions badge itself instead of showing the empty reason", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue(oneProject);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1" }),
			});

			await renderApp();
			act(() => {
				window.dispatchEvent(new CustomEvent("rpc:cliAttention", {
					detail: { taskId: "t-overflow", projectId: "p1", reason: "", kind: "questions" },
				}));
			});

			await waitFor(() => expect(screen.getByTestId("project-screen")).toHaveAttribute("data-bell-count", "1"));
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-bell-reasons", JSON.stringify(["Waiting for your answer"]));
		});
	});

	describe("route restore on launch", () => {
		const oneProject = [
			{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
		];

		it("restores the saved project route on launch", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue(oneProject);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1" }),
			});

			await renderApp();

			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-project-id", "p1");
			expect(screen.queryByTestId("dashboard-screen")).not.toBeInTheDocument();
		});

		it("falls back to the dashboard when the saved project no longer exists", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue([]); // p1 was completed/removed
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "task", projectId: "p1", taskId: "t1" }),
			});

			await renderApp();

			expect(screen.getByTestId("dashboard-screen")).toBeInTheDocument();
			expect(screen.queryByTestId("task-screen")).not.toBeInTheDocument();
		});

		it("restores a non-project screen (settings)", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue(oneProject);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "settings" }),
			});

			await renderApp();

			expect(screen.getByTestId("settings-screen")).toBeInTheDocument();
		});

		it("persists the current route to disk on navigation", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue(oneProject);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({ route: null });

			await renderApp();
			// The save is debounced; drive its timer instead of waiting it out.
			vi.useFakeTimers();
			try {
				act(() => {
					window.dispatchEvent(new KeyboardEvent("keydown", { key: ",", code: "Comma", metaKey: true, bubbles: true, cancelable: true }));
				});
				expect(screen.getByTestId("settings-screen")).toBeInTheDocument();
				act(() => vi.advanceTimersByTime(400));
			} finally {
				vi.useRealTimers();
			}
			expect(api.request.saveLastRoute).toHaveBeenCalledWith({
				route: JSON.stringify({ screen: "settings" }),
			});
		});
	});

	describe("switch project to opposite view (Cmd+Shift+1..9)", () => {
		const twoProjects = [
			{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
			{ id: "p2", name: "Beta", path: "/b", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
		];

		afterEach(() => {
			localStorage.removeItem("dev3-task-open-mode");
		});

		it("from the board: Cmd+Shift+2 switches project and opens task view", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue(twoProjects);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1" }),
			});

			await renderApp();
			const before = screen.getByTestId("project-screen");
			expect(before).toHaveAttribute("data-project-id", "p1");
			expect(before).toHaveAttribute("data-task-view", "false");

			await userEvent.keyboard("{Meta>}{Shift>}2{/Shift}{/Meta}");

			const after = screen.getByTestId("project-screen");
			expect(after).toHaveAttribute("data-project-id", "p2");
			expect(after).toHaveAttribute("data-task-view", "true");
			expect(after).toHaveAttribute("data-active-task-id", "");
		});

		it("from a task: Cmd+Shift+2 switches project and drops to the board", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue(twoProjects);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1", activeTaskId: "t1" }),
			});

			await renderApp();
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-active-task-id", "t1");

			await userEvent.keyboard("{Meta>}{Shift>}2{/Shift}{/Meta}");

			const after = screen.getByTestId("project-screen");
			expect(after).toHaveAttribute("data-project-id", "p2");
			expect(after).toHaveAttribute("data-task-view", "false");
			expect(after).toHaveAttribute("data-active-task-id", "");
		});

		it("from the full-page task screen: Cmd+Shift+2 drops to the board", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue(twoProjects);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "task", projectId: "p1", taskId: "t1" }),
			});

			await renderApp();
			expect(screen.getByTestId("task-screen")).toBeInTheDocument();

			await userEvent.keyboard("{Meta>}{Shift>}2{/Shift}{/Meta}");

			const after = screen.getByTestId("project-screen");
			expect(after).toHaveAttribute("data-project-id", "p2");
			expect(after).toHaveAttribute("data-task-view", "false");
		});

		it("ignores open-mode: from the board in fullscreen mode it still opens task view", async () => {
			localStorage.setItem("dev3-task-open-mode", "fullscreen");
			vi.mocked(api.request.getProjects).mockResolvedValue(twoProjects);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1" }),
			});

			await renderApp();
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-task-view", "false");

			await userEvent.keyboard("{Meta>}{Shift>}2{/Shift}{/Meta}");

			const after = screen.getByTestId("project-screen");
			expect(after).toHaveAttribute("data-project-id", "p2");
			expect(after).toHaveAttribute("data-task-view", "true");
		});
	});

	describe("Add Project modal", () => {
		// #1337: without a settings load at boot the mirror kept its default and
		// the chime played on every UI-driven completion despite the setting.
		it("initializes task sound playback, mirrors the stored completion-sound setting on mount, and plays pushed sounds", async () => {
			vi.mocked(api.request.getGlobalSettings).mockResolvedValue({
				defaultAgentId: "builtin-claude",
				defaultConfigId: "claude-default",
				taskSortOrder: "oldest-first",
				updateChannel: "stable",
				playSoundOnTaskComplete: false,
			});

			await renderApp();

			expect(initTaskSoundPlayback).toHaveBeenCalled();
			await waitFor(() => expect(setTaskCompletionSoundEnabled).toHaveBeenCalledWith(false));
			await act(async () => {
				window.dispatchEvent(new CustomEvent("rpc:taskSound", { detail: { status: "completed", taskId: "task-9" } }));
			});
			expect(playTaskSoundFromPush).toHaveBeenCalledWith("completed");
		});

		it("opens when rpc:openAddProjectModal fires, and closes when the modal requests close", async () => {
			await renderApp();
			await act(async () => {
				window.dispatchEvent(new CustomEvent("rpc:openAddProjectModal"));
			});
			expect(screen.getByTestId("dashboard-screen")).toBeInTheDocument();
			expect(await screen.findByTestId("add-project-modal")).toBeInTheDocument();
			await userEvent.click(await screen.findByText("Close Add Project"));
			expect(screen.queryByTestId("add-project-modal")).not.toBeInTheDocument();
		});

		it("Cmd+P returns to dashboard and opens Add Project from the full task screen", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue([
				{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
			]);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "task", projectId: "p1", taskId: "t1" }),
			});

			await renderApp();
			expect(screen.getByTestId("task-screen")).toBeInTheDocument();

			await userEvent.keyboard("{Meta>}p{/Meta}");

			expect(await screen.findByTestId("dashboard-screen")).toBeInTheDocument();
			expect(await screen.findByTestId("add-project-modal")).toBeInTheDocument();
		});

		it("rpc:openAddProjectModal returns to dashboard and opens Add Project from the full task screen", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue([
				{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
			]);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "task", projectId: "p1", taskId: "t1" }),
			});

			await renderApp();
			expect(screen.getByTestId("task-screen")).toBeInTheDocument();

			await act(async () => {
				window.dispatchEvent(new CustomEvent("rpc:openAddProjectModal"));
			});

			expect(await screen.findByTestId("dashboard-screen")).toBeInTheDocument();
			expect(await screen.findByTestId("add-project-modal")).toBeInTheDocument();
		});

	});

	describe("New Window (Cmd+Shift+N)", () => {
		it("Cmd+Shift+N (Ctrl+Shift+N off macOS) opens a new window, never the New Task modal", async () => {
			vi.mocked(api.request.openNewWindow).mockResolvedValue(undefined);
			await renderApp();
			await userEvent.keyboard("{Meta>}{Shift>}n{/Shift}{/Meta}");
			expect(api.request.openNewWindow).toHaveBeenCalledTimes(1);
			expect(screen.queryByText("New Task")).not.toBeInTheDocument();
			// Ctrl combos are the Linux keymap — the app modifier is platform-exact.
			fakePlatform("linux");
			await userEvent.keyboard("{Control>}{Shift>}n{/Shift}{/Control}");
			expect(api.request.openNewWindow).toHaveBeenCalledTimes(2);
		});
	});

	describe("New Task modal", () => {
		it("opens from the full task screen with Cmd+N", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue([
				{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
			]);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "task", projectId: "p1", taskId: "t1" }),
			});

			await renderApp();
			expect(screen.getByTestId("task-screen")).toBeInTheDocument();

			await userEvent.keyboard("{Meta>}n{/Meta}");

			expect(await screen.findByText("New Task")).toBeInTheDocument();
		});

		it("Cmd+N from a task shows the Scratch button (same dialog as Kanban)", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue([
				{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
			]);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "task", projectId: "p1", taskId: "t1" }),
			});

			await renderApp();
			expect(screen.getByTestId("task-screen")).toBeInTheDocument();

			await userEvent.keyboard("{Meta>}n{/Meta}");

			expect(await screen.findByText("New Task")).toBeInTheDocument();
			// Scratch + Save & Start are the markers that onCreateAndRun was passed
			expect(await screen.findByText("Scratch Task")).toBeInTheDocument();
			expect(await screen.findByText("Save & Start")).toBeInTheDocument();
		});

		it("opens from the full task screen when rpc:openCreateTaskModal fires", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue([
				{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
			]);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "task", projectId: "p1", taskId: "t1" }),
			});

			await renderApp();
			expect(screen.getByTestId("task-screen")).toBeInTheDocument();

			await act(async () => {
				window.dispatchEvent(new CustomEvent("rpc:openCreateTaskModal"));
			});

			expect(await screen.findByText("New Task")).toBeInTheDocument();
		});
	});

	// The launch dialog that New Task opens is owned by App, and App used to load
	// the presets exactly once per session. Connecting a provider from inside that
	// dialog seeds new presets, and they stayed invisible until an app restart
	// (Seq 1884): the offers vanished and nothing replaced them.
	describe("New Task → launch dialog follows preset changes", () => {
		const baseClaude = {
			id: "builtin-claude",
			name: "Claude",
			baseCommand: "claude",
			isDefault: true,
			configurations: [{ id: "claude-default", name: "Default (Sonnet 5)", model: "claude-sonnet-5" }],
			defaultConfigId: "claude-default",
		};
		const seededClaude = {
			...baseClaude,
			configurations: [
				...baseClaude.configurations,
				// The shape `seedPresetForTier` writes when a provider is connected:
				// its own group label is what the Model field offers.
				{
					id: "best-value",
					name: "Best value",
					groupLabel: "Best value",
					model: "claude-sonnet-5",
					modelRoles: { main: "ds-v41-flash" },
					seededTier: "practical" as const,
				},
			],
		};

		async function openLaunchDialogFromScratch() {
			vi.mocked(api.request.getProjects).mockResolvedValue([
				{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
			]);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "task", projectId: "p1", taskId: "t1" }),
			});
			vi.mocked(api.request.createTask).mockResolvedValue({
				id: "t-scratch",
				seq: 7,
				projectId: "p1",
				title: "Scratch — 12:00",
				description: "Scratch — 12:00",
				status: "todo",
				baseBranch: "main",
				worktreePath: null,
				branchName: null,
				groupId: null,
				variantIndex: null,
				agentId: null,
				configId: null,
				createdAt: "2026-01-01T00:00:00Z",
				updatedAt: "2026-01-01T00:00:00Z",
			});

			await renderApp();
			await userEvent.keyboard("{Meta>}n{/Meta}");
			await userEvent.click(await screen.findByText("Scratch Task"));
			// The launch dialog's Model field — proof onCreateAndRun landed.
			await waitFor(() => expect(document.getElementById("variant-0-model")).toBeTruthy());
			return document.getElementById("variant-0-model") as HTMLButtonElement;
		}

		async function modelOptionLabels(modelButton: HTMLButtonElement): Promise<string[]> {
			await userEvent.click(modelButton);
			const overlays = document.querySelectorAll(".glass-float.border");
			const dropdown = overlays[overlays.length - 1];
			const labels = Array.from(dropdown?.querySelectorAll("button") ?? []).map((b) => b.textContent?.trim() ?? "");
			await userEvent.click(modelButton);
			return labels;
		}

		it("offers a preset seeded after the dialog opened", async () => {
			vi.mocked(api.request.getAgents).mockResolvedValue([baseClaude]);
			const modelButton = await openLaunchDialogFromScratch();

			expect((await modelOptionLabels(modelButton)).join("|")).not.toContain("Best value");

			// What `saveAgents` fans out when Connect a provider seeds the presets.
			await act(async () => {
				window.dispatchEvent(new CustomEvent("rpc:agentsUpdated", { detail: [seededClaude] }));
			});

			expect((await modelOptionLabels(modelButton)).join("|")).toContain("Best value");
		});

		it("renders a favorite pointing at a preset that arrived on the push", async () => {
			vi.mocked(api.request.getAgents).mockResolvedValue([baseClaude]);
			vi.mocked(api.request.getGlobalSettings).mockResolvedValue({
				defaultAgentId: "builtin-claude",
				defaultConfigId: "claude-default",
				taskSortOrder: "oldest-first",
				updateChannel: "stable",
				favorites: [{ agentId: "builtin-claude", configId: "best-value", uses: 1, lastUsedAt: 1 }],
			});
			await openLaunchDialogFromScratch();

			const favTrigger = document.getElementById("variant-0-favorites") as HTMLButtonElement;
			await userEvent.click(favTrigger);
			// Unresolvable against the pre-push list, so the chip is dropped.
			expect(document.body.textContent).not.toContain("Best value");
			await userEvent.click(favTrigger);

			await act(async () => {
				window.dispatchEvent(new CustomEvent("rpc:agentsUpdated", { detail: [seededClaude] }));
			});

			await userEvent.click(favTrigger);
			await waitFor(() => expect(document.body.textContent).toContain("Best value"));
		});
	});

	describe("dev3:// deep links", () => {
		const dlProjects = [
			{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
			{ id: "p2", name: "Beta", path: "/b", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
		];

		it("navigates to a task from an openDeepLink event", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue(dlProjects);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1", activeTaskId: "t1" }),
			});

			await renderApp();
			act(() => {
				window.dispatchEvent(new CustomEvent("rpc:openDeepLink", {
					detail: { kind: "task", taskId: "t2", projectId: "p2" },
				}));
			});

			await waitFor(() => {
				expect(screen.getByTestId("project-screen")).toHaveAttribute("data-project-id", "p2");
				expect(screen.getByTestId("project-screen")).toHaveAttribute("data-active-task-id", "t2");
			});
		});

		it("opens a task that is not running as its board card (#2347)", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue(dlProjects);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1", activeTaskId: "t1" }),
			});

			await renderApp();
			act(() => {
				window.dispatchEvent(new CustomEvent("rpc:openDeepLink", {
					detail: { kind: "task", taskId: "t2", projectId: "p2", archived: true },
				}));
			});

			await waitFor(() => {
				expect(screen.getByTestId("project-screen")).toHaveAttribute("data-project-id", "p2");
				expect(screen.getByTestId("project-screen")).toHaveAttribute("data-task-detail-id", "t2");
				expect(screen.getByTestId("project-screen")).toHaveAttribute("data-active-task-id", "");
			});
		});

		it("opens a project board from an openDeepLink event", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue(dlProjects);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1" }),
			});

			await renderApp();
			act(() => {
				window.dispatchEvent(new CustomEvent("rpc:openDeepLink", {
					detail: { kind: "project", projectId: "p2" },
				}));
			});

			await waitFor(() => {
				expect(screen.getByTestId("project-screen")).toHaveAttribute("data-project-id", "p2");
			});
		});

		it("opens the Create Task modal prefilled from a new-task deep link", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue(dlProjects);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1" }),
			});

			await renderApp();
			await act(async () => {
				window.dispatchEvent(new CustomEvent("rpc:openDeepLink", {
					detail: { kind: "new-task", projectId: "p2", text: "Prefilled body" },
				}));
			});

			expect(await screen.findByText("New Task")).toBeInTheDocument();
			const textarea = await screen.findByPlaceholderText(/describe what needs/i) as HTMLTextAreaElement;
			expect(textarea.value).toBe("Prefilled body");
		});
	});

	describe("Escape from project view", () => {
		it("Escape from project screen goes back to dashboard", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue([
				{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
			]);
			await renderApp();
			await userEvent.keyboard("{Meta>}1{/Meta}");
			expect(screen.getByTestId("project-screen")).toBeInTheDocument();
			// The key listener for the new route registers in a passive effect.
			await act(async () => {
				await Promise.resolve();
			});
			await userEvent.keyboard("{Escape}");
			expect(screen.getByTestId("dashboard-screen")).toBeInTheDocument();
		});

		it("Escape with help mode active only exits help mode — no navigation", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue([
				{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
			]);
			await renderApp();
			await userEvent.keyboard("{Meta>}1{/Meta}");
			expect(screen.getByTestId("project-screen")).toBeInTheDocument();

			// happy-dom has no layout, so real zones report zero-size rects and the
			// overlay would exit instantly. Inject one zone with a mocked rect.
			const zone = document.createElement("div");
			zone.setAttribute("data-help-id", "header.utilities");
			zone.getBoundingClientRect = () =>
				({ top: 10, left: 500, width: 200, height: 30, right: 700, bottom: 40, x: 500, y: 10, toJSON: () => ({}) }) as DOMRect;
			document.body.appendChild(zone);
			try {
				act(() => {
					window.dispatchEvent(new CustomEvent("menu:enter-help-mode"));
				});
				expect(screen.getByTestId("help-overlay")).toBeInTheDocument();

				await userEvent.keyboard("{Escape}");
				// Help mode closed…
				expect(screen.queryByTestId("help-overlay")).not.toBeInTheDocument();
				// …but the screen must NOT have navigated back to the dashboard.
				expect(screen.getByTestId("project-screen")).toBeInTheDocument();
			} finally {
				zone.remove();
			}
		});

		it("Escape inside a task view does not navigate, and stays unconsumed for the terminal", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue([
				{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
			]);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1", activeTaskId: "t1" }),
			});
			await renderApp();
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-active-task-id", "t1");

			// Focus deliberately outside any [data-terminal] node: the old guard only
			// skipped navigation while the terminal held focus, which is exactly how
			// an interrupt turned into "back to the board".
			(document.body as HTMLElement).focus();

			// Registered after the app's own window listener, so it observes whether
			// the app consumed the key. Unconsumed is what lets the shell have it.
			let prevented: boolean | null = null;
			const observe = (e: KeyboardEvent) => { prevented = e.defaultPrevented; };
			window.addEventListener("keydown", observe);
			try {
				await userEvent.keyboard("{Escape}");
			} finally {
				window.removeEventListener("keydown", observe);
			}

			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-active-task-id", "t1");
			expect(prevented).toBe(false);
		});

		it("Escape in the split task view (taskView, no active task) does not navigate either", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue([
				{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
			]);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1", taskView: true }),
			});
			await renderApp();
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-task-view", "true");

			await userEvent.keyboard("{Escape}");

			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-task-view", "true");
		});
	});

	describe("project switching (Cmd+1..9)", () => {
		it("Cmd+1 and Cmd+2 open those projects, Cmd+9 past the end does nothing", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue([
				{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
				{ id: "p2", name: "Beta", path: "/b", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
			]);
			await renderApp();
			await userEvent.keyboard("{Meta>}9{/Meta}");
			// Fewer than 9 projects: stays on the dashboard.
			expect(screen.getByTestId("dashboard-screen")).toBeInTheDocument();
			await userEvent.keyboard("{Meta>}1{/Meta}");
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-project-id", "p1");
			await userEvent.keyboard("{Meta>}2{/Meta}");
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-project-id", "p2");
		});

		it("skips deleted projects in the index", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue([
				{ id: "p1", name: "Deleted", path: "/d", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "", deleted: true },
				{ id: "p2", name: "Active", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
			]);
			await renderApp();
			// Cmd+1 should navigate to Active (the only non-deleted project)
			await userEvent.keyboard("{Meta>}1{/Meta}");
			expect(screen.getByTestId("project-screen")).toBeInTheDocument();
		});

		it("Cmd+0 jumps to the built-in Operations board", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue([
				{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
				{ id: "ops", name: "Operations", path: "/home/u/.dev3.0/ops/operations", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "", kind: "virtual", builtin: true },
			]);
			await renderApp();
			await userEvent.keyboard("{Meta>}0{/Meta}");
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-project-id", "ops");
		});

		it("Cmd+0 and Cmd+` do nothing on a dashboard with no built-in Operations board", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue([
				{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
			]);
			await renderApp();
			await userEvent.keyboard("{Meta>}0{/Meta}");
			// No built-in board → stays on the dashboard (zoom-reset relocated to ⇧⌘0).
			expect(screen.getByTestId("dashboard-screen")).toBeInTheDocument();
			await userEvent.keyboard("{Meta>}`{/Meta}");
			expect(screen.getByTestId("dashboard-screen")).toBeInTheDocument();
		});
	});

	describe("project terminal toggle (Cmd+`)", () => {
		it("Cmd+` from project screen opens project terminal, and toggles back", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue([
				{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
			]);
			await renderApp();
			await userEvent.keyboard("{Meta>}1{/Meta}");
			expect(screen.getByTestId("project-screen")).toBeInTheDocument();
			await userEvent.keyboard("{Meta>}`{/Meta}");
			expect(screen.getByTestId("project-terminal-screen")).toBeInTheDocument();
			await userEvent.keyboard("{Meta>}`{/Meta}");
			expect(screen.getByTestId("project-screen")).toBeInTheDocument();
		});
	});

	describe("zoom (Cmd/Ctrl + = - 0)", () => {
		it("zooms with Cmd on macOS and Ctrl elsewhere, and resets only with Shift+0", async () => {
			await renderApp();
			await userEvent.keyboard("{Meta>}={/Meta}");
			expect(mockedAdjustZoom).toHaveBeenLastCalledWith(ZOOM_STEP);
			await userEvent.keyboard("{Meta>}-{/Meta}");
			expect(mockedAdjustZoom).toHaveBeenLastCalledWith(-ZOOM_STEP);
			// Reset-zoom relocated from ⌘0 (now Jump to Operations) to ⇧⌘0.
			await userEvent.keyboard("{Meta>}0{/Meta}");
			expect(mockedApplyZoom).not.toHaveBeenCalled();
			await userEvent.keyboard("{Meta>}{Shift>}0{/Shift}{/Meta}");
			expect(mockedApplyZoom).toHaveBeenLastCalledWith(DEFAULT_ZOOM);

			// Ctrl combos are the Linux keymap — the app modifier is platform-exact.
			fakePlatform("linux");
			mockedAdjustZoom.mockClear();
			mockedApplyZoom.mockClear();
			await userEvent.keyboard("{Control>}={/Control}");
			expect(mockedAdjustZoom).toHaveBeenLastCalledWith(ZOOM_STEP);
			await userEvent.keyboard("{Control>}{Alt>}-{/Alt}{/Control}");
			expect(mockedAdjustZoom).toHaveBeenLastCalledWith(-ZOOM_STEP);
			await userEvent.keyboard("{Control>}{Shift>}0{/Shift}{/Control}");
			expect(mockedApplyZoom).toHaveBeenLastCalledWith(DEFAULT_ZOOM);
		});
	});

	describe("QR modal consumed state", () => {
		it("shows a success state after copying the QR URL", async () => {
			await renderApp();
			let resolveWrite!: () => void;
			const writeText = vi.fn().mockImplementation(() => new Promise<void>((resolve) => { resolveWrite = resolve; }));
			Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
			const qrData = {
				qrDataUrl: "data:image/png;base64,test",
				accessUrl: "http://192.168.0.1:1234/?token=test",
				tunnelState: "idle",
				tunnelBinaryInstalled: false,
				tunnelProvider: "cloudflare" as const,
				tunnelFailureReason: null,
			};

			window.dispatchEvent(new CustomEvent("rpc:showRemoteAccessQR", { detail: qrData }));
			await waitFor(() => expect(screen.getByRole("button", { name: "Copy URL" })).toBeInTheDocument());

			await userEvent.click(screen.getByRole("button", { name: "Copy URL" }));
			await waitFor(() => expect(screen.getByRole("button", { name: "Copying URL…" })).toBeInTheDocument());
			expect(screen.getByRole("button", { name: "Copying URL…" })).toBeDisabled();

			resolveWrite();
			await waitFor(() => expect(screen.getByRole("button", { name: "URL copied" })).toBeInTheDocument());
			expect(writeText).toHaveBeenCalledWith(qrData.accessUrl);
		});

		it("keeps the active tunnel indicator after the QR modal closes, and hides the interface picker while connected", async () => {
			await renderApp();
			const remoteButton = screen.getByLabelText("Open on your phone — scan QR code for remote access");
			const qrData = {
				qrDataUrl: "data:image/png;base64,test",
				accessUrl: "https://public.trycloudflare.com/?token=test",
				tunnelState: "connected",
				tunnelBinaryInstalled: true,
				tunnelProvider: "cloudflare" as const,
				tunnelFailureReason: null,
				interfaces: [
					{ name: "en0", address: "192.168.0.1", internal: false },
					{ name: "loopback", address: "127.0.0.1", internal: true },
				],
				selectedHost: "192.168.0.1",
				staticCodeActive: false,
				signInLink: null,
				serverStatus: { running: true, port: 51473, failure: null },
			};

			window.dispatchEvent(new CustomEvent("rpc:showRemoteAccessQR", { detail: qrData }));
			await waitFor(() => {
				expect(remoteButton.className).toContain("remote-access-active");
				expect(remoteButton.className).toContain("text-accent");
			});
			await waitFor(() => expect(screen.getByText("Copy URL")).toBeInTheDocument());
			expect(screen.queryByText("Reachable at")).not.toBeInTheDocument();

			await userEvent.click(screen.getByText("Close"));
			await waitFor(() => expect(screen.queryByText("Copy URL")).not.toBeInTheDocument());
			expect(remoteButton.className).toContain("remote-access-active");
		});

		it("does not activate the indicator for a local-only QR session", async () => {
			await renderApp();
			const remoteButton = screen.getByLabelText("Open on your phone — scan QR code for remote access");

			window.dispatchEvent(new CustomEvent("rpc:showRemoteAccessQR", {
				detail: {
					qrDataUrl: "data:image/png;base64,test",
					accessUrl: "http://192.168.0.1:1234/?token=test",
					tunnelState: "idle",
					tunnelBinaryInstalled: true,
					tunnelProvider: "cloudflare" as const,
					tunnelFailureReason: null,
				},
			}));
			await waitFor(() => expect(screen.getByText("Copy URL")).toBeInTheDocument());
			expect(remoteButton.className).not.toContain("remote-access-active");
		});

		it("activates while the tunnel is starting and deactivates after a failed start", async () => {
			await renderApp();
			const remoteButton = screen.getByLabelText("Open on your phone — scan QR code for remote access");

			window.dispatchEvent(new CustomEvent("rpc:showRemoteAccessQR", {
				detail: {
					qrDataUrl: "data:image/png;base64,test",
					accessUrl: "https://public.trycloudflare.com/?token=test",
					tunnelState: "starting",
					tunnelBinaryInstalled: true,
					tunnelProvider: "cloudflare" as const,
					tunnelFailureReason: null,
				},
			}));
			await waitFor(() => expect(remoteButton.className).toContain("remote-access-active"));

			window.dispatchEvent(new CustomEvent("rpc:showRemoteAccessQR", {
				detail: {
					qrDataUrl: "data:image/png;base64,test",
					accessUrl: "https://public.trycloudflare.com/?token=test",
					tunnelState: "failed",
					tunnelBinaryInstalled: true,
					tunnelProvider: "cloudflare" as const,
					tunnelFailureReason: null,
				},
			}));
			await waitFor(() => expect(remoteButton.className).not.toContain("remote-access-active"));
		});

		it("is a real dialog: labelled, focus pulled in, Escape closes it", async () => {
			await renderApp();
			window.dispatchEvent(new CustomEvent("rpc:showRemoteAccessQR", {
				detail: {
					qrDataUrl: "data:image/png;base64,test",
					accessUrl: "http://192.168.0.1:1234/?token=test",
					tunnelState: "idle",
					tunnelBinaryInstalled: false,
					tunnelProvider: "cloudflare" as const,
					tunnelFailureReason: null,
				},
			}));

			const dialog = await screen.findByRole("dialog");
			expect(dialog).toHaveAttribute("aria-modal", "true");
			expect(dialog).toHaveAccessibleName("Remote Access");
			await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));

			await userEvent.keyboard("{Escape}");
			await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
		});

		// A permanent access code is a second, always-open door into the box. Before
		// this it was visible only from `dev3 remote status` on the host. The link is
		// copied, never rendered: this modal is the one people screenshot to share the
		// QR, and the link holds the permanent code.
		it("names an active access code, warns while the public tunnel is up, and copies the sign-in link without ever putting it on screen", async () => {
			await renderApp();
			const link = "https://foo.trycloudflare.com/?token=one-time#code=sesame-open-up";
			const writeText = vi.fn().mockResolvedValue(undefined);
			Object.assign(navigator, { clipboard: { writeText } });

			window.dispatchEvent(new CustomEvent("rpc:showRemoteAccessQR", {
				detail: {
					qrDataUrl: "data:image/png;base64,tunnel",
					accessUrl: "https://foo.trycloudflare.com/?token=one-time",
					tunnelState: "connected",
					tunnelBinaryInstalled: true,
					tunnelProvider: "cloudflare" as const,
					tunnelFailureReason: null,
					staticCodeActive: true,
					signInLink: link,
				},
			}));

			expect(await screen.findByTestId("remote-static-code-active")).toBeInTheDocument();
			expect(screen.getByTestId("remote-static-code-tunnel-warning")).toBeInTheDocument();
			// The code itself never reaches the renderer — only the fact that one is set.
			const button = screen.getByTestId("remote-copy-sign-in-link");
			expect(document.body.textContent).not.toContain("sesame");

			await userEvent.click(button);
			expect(writeText).toHaveBeenCalledWith(link);
			expect(await screen.findByText("Sign-in link copied")).toBeInTheDocument();
		});

		it("offers no sign-in link and says nothing about an access code when none is configured", async () => {
			await renderApp();

			window.dispatchEvent(new CustomEvent("rpc:showRemoteAccessQR", {
				detail: {
					qrDataUrl: "data:image/png;base64,local",
					accessUrl: "http://192.168.0.1:1234/?token=t",
					tunnelState: "idle",
					tunnelBinaryInstalled: true,
					tunnelProvider: "cloudflare" as const,
					tunnelFailureReason: null,
					staticCodeActive: false,
					signInLink: null,
					serverStatus: { running: true, port: 51473, failure: null },
				},
			}));

			await screen.findByRole("dialog");
			expect(screen.queryByTestId("remote-copy-sign-in-link")).not.toBeInTheDocument();
			expect(screen.queryByTestId("remote-static-code-active")).not.toBeInTheDocument();
		});

		// With nothing listening the port is 0, so a QR minted anyway encodes
		// http://host:0/ — a code that looks scannable and goes nowhere.
		it("shows the failure instead of a QR when the server never bound its port", async () => {
			await renderApp();

			window.dispatchEvent(new CustomEvent("rpc:showRemoteAccessQR", {
				detail: {
					qrDataUrl: "",
					accessUrl: "",
					tunnelState: "idle",
					tunnelBinaryInstalled: true,
					tunnelProvider: "cloudflare" as const,
					tunnelFailureReason: null,
					staticCodeActive: false,
					signInLink: null,
					serverStatus: {
						running: false,
						port: 0,
						failure: { port: 45999, reason: "port-in-use" as const, message: "Is port 45999 in use?" },
					},
				},
			}));

			await screen.findByRole("dialog");
			expect(screen.getByTestId("remote-access-down")).toHaveTextContent("45999");
			expect(screen.queryByAltText("QR Code")).not.toBeInTheDocument();
			expect(screen.getByTestId("remote-access-down-settings-link")).toBeInTheDocument();
		});

		it("stops the tunnel and clears the toggle from the Stop button", async () => {
			await renderApp();
			vi.mocked(api.request.getRemoteAccessQR).mockResolvedValue({
				qrDataUrl: "data:image/png;base64,local",
				accessUrl: "http://192.168.0.1:1234/?token=local",
				tunnelState: "idle",
				tunnelBinaryInstalled: true,
				tunnelProvider: "cloudflare" as const,
				tunnelFailureReason: null,
				interfaces: [],
				selectedHost: "192.168.0.1",
				staticCodeActive: false,
				signInLink: null,
				serverStatus: { running: true, port: 51473, failure: null },
			});

			window.dispatchEvent(new CustomEvent("rpc:showRemoteAccessQR", {
				detail: {
					qrDataUrl: "data:image/png;base64,tunnel",
					accessUrl: "https://foo.trycloudflare.com/?token=t",
					tunnelState: "connected",
					tunnelBinaryInstalled: true,
					tunnelProvider: "cloudflare" as const,
					tunnelFailureReason: null,
				},
			}));

			const stop = await screen.findByTestId("remote-stop-tunnel");
			expect(screen.getByText("Public tunnel active")).toBeInTheDocument();

			await userEvent.click(stop);

			await waitFor(() => expect(api.request.stopTunnel).toHaveBeenCalled());
			await waitFor(() => {
				expect(screen.queryByTestId("remote-stop-tunnel")).not.toBeInTheDocument();
			});
			expect(screen.getByLabelText("Accessible from anywhere (Cloudflare Tunnel)", { selector: "input" })).not.toBeChecked();
			expect(api.request.getRemoteAccessQR).toHaveBeenCalledWith({ tunnel: false });
		});

		it("unchecking the toggle while its own start request is in flight stops the tunnel", async () => {
			await renderApp();
			window.dispatchEvent(new CustomEvent("rpc:showRemoteAccessQR", {
				detail: {
					qrDataUrl: "data:image/png;base64,local",
					accessUrl: "http://192.168.0.1:1234/?token=local",
					tunnelState: "idle",
					tunnelBinaryInstalled: true,
					tunnelProvider: "cloudflare" as const,
					tunnelFailureReason: null,
				},
			}));
			// The start never answers within the test: the modal still holds the "idle" response.
			// Once only — a lasting never-resolving mock would leak into later tests.
			vi.mocked(api.request.getRemoteAccessQR).mockReturnValueOnce(new Promise(() => {}));

			const toggle = await screen.findByLabelText("Accessible from anywhere (Cloudflare Tunnel)", { selector: "input" });
			await userEvent.click(toggle);
			expect(toggle).toBeChecked();
			await userEvent.click(toggle);

			await waitFor(() => expect(api.request.stopTunnel).toHaveBeenCalled());
			expect(toggle).not.toBeChecked();
		});

		it("unchecking the toggle stops a tunnel that is still starting (or being retried)", async () => {
			await renderApp();
			window.dispatchEvent(new CustomEvent("rpc:showRemoteAccessQR", {
				detail: {
					qrDataUrl: "data:image/png;base64,local",
					accessUrl: "http://192.168.0.1:1234/?token=local",
					tunnelState: "starting",
					tunnelBinaryInstalled: true,
					tunnelProvider: "cloudflare" as const,
					tunnelFailureReason: null,
				},
			}));

			const toggle = await screen.findByLabelText("Accessible from anywhere (Cloudflare Tunnel)", { selector: "input" });
			expect(toggle).toBeChecked();
			await userEvent.click(toggle);

			await waitFor(() => expect(api.request.stopTunnel).toHaveBeenCalled());
			expect(toggle).not.toBeChecked();
		});

		it("shows 'Connected' and disables Copy when qrTokenConsumed fires, and resets that when the modal is reopened", async () => {
			await renderApp();

			const qrData = {
				qrDataUrl: "data:image/png;base64,test",
				accessUrl: "http://192.168.0.1:1234/?token=test",
				tunnelState: "idle",
				tunnelBinaryInstalled: false,
				tunnelProvider: "cloudflare" as const,
				tunnelFailureReason: null,
			};

			// Open → consume → "Connected" overlay, Copy disabled
			window.dispatchEvent(new CustomEvent("rpc:showRemoteAccessQR", { detail: qrData }));
			await waitFor(() => { expect(screen.getByText("Copy URL")).toBeInTheDocument(); });
			expect(screen.getByText("Copy URL")).not.toBeDisabled();
			window.dispatchEvent(new CustomEvent("rpc:qrTokenConsumed"));
			await waitFor(() => { expect(screen.getByText("Copy URL")).toBeDisabled(); });
			expect(screen.getByText("Connected")).toBeInTheDocument();

			// Close modal
			await userEvent.click(screen.getByText("Close"));
			await waitFor(() => { expect(screen.queryByText("Copy URL")).not.toBeInTheDocument(); });

			// Reopen — should be fresh (not consumed)
			window.dispatchEvent(new CustomEvent("rpc:showRemoteAccessQR", { detail: qrData }));
			await waitFor(() => {
				expect(screen.getByText("Copy URL")).toBeInTheDocument();
				expect(screen.getByText("Copy URL")).not.toBeDisabled();
			});
			expect(screen.queryByText("Connected")).not.toBeInTheDocument();
		});

		it("reactivates a consumed QR when the tunnel recovers with a new hostname", async () => {
			vi.useFakeTimers({ shouldAdvanceTime: true });
			try {
				await renderApp();
				window.dispatchEvent(new CustomEvent("rpc:showRemoteAccessQR", {
					detail: {
						qrDataUrl: "data:image/png;base64,stale",
						accessUrl: "https://stale.trycloudflare.com/?token=old",
						tunnelState: "connected",
						tunnelBinaryInstalled: true,
						tunnelProvider: "cloudflare" as const,
						tunnelFailureReason: null,
					},
				}));
				window.dispatchEvent(new CustomEvent("rpc:qrTokenConsumed"));
				await waitFor(() => expect(screen.getByText("Copy URL")).toBeDisabled());

				vi.mocked(api.request.getRemoteAccessQR).mockResolvedValue({
					qrDataUrl: "data:image/png;base64,recovered",
					accessUrl: "https://recovered.trycloudflare.com/?token=new",
					tunnelState: "connected",
					tunnelBinaryInstalled: true,
					tunnelProvider: "cloudflare" as const,
					tunnelFailureReason: null,
					interfaces: [],
					selectedHost: "",
					staticCodeActive: false,
					signInLink: null,
					serverStatus: { running: true, port: 51473, failure: null },
				});

				await act(async () => {
					await vi.advanceTimersByTimeAsync(60_000);
				});

				expect(api.request.getRemoteAccessQR).toHaveBeenCalledWith({ tunnel: true, host: undefined });
				expect(screen.getByText("https://recovered.trycloudflare.com/?token=new")).toBeInTheDocument();
				expect(screen.getByText("Copy URL")).not.toBeDisabled();
				expect(screen.queryByText("Connected")).not.toBeInTheDocument();
			} finally {
				vi.useRealTimers();
			}
		});

		it("auto-starts the tunnel in the background after a fast open (no extra click)", async () => {
			await renderApp();
			vi.mocked(api.request.getRemoteAccessQR).mockClear();
			vi.mocked(api.request.getRemoteAccessQR).mockResolvedValue({
				qrDataUrl: "data:image/png;base64,tunnel",
				accessUrl: "https://public.trycloudflare.com/?token=t",
				tunnelState: "connected",
				tunnelBinaryInstalled: true,
				tunnelProvider: "cloudflare" as const,
				tunnelFailureReason: null,
				interfaces: [],
				selectedHost: "",
				staticCodeActive: false,
				signInLink: null,
				serverStatus: { running: true, port: 51473, failure: null },
			});

			// The button/menu open the modal immediately with the local QR and
			// flag the tunnel to start in the background.
			window.dispatchEvent(new CustomEvent("rpc:showRemoteAccessQR", {
				detail: {
					qrDataUrl: "data:image/png;base64,local",
					accessUrl: "http://192.168.0.1:1234/?token=l",
					tunnelState: "idle",
					tunnelBinaryInstalled: true,
					tunnelProvider: "cloudflare" as const,
					tunnelFailureReason: null,
					interfaces: [],
					selectedHost: "192.168.0.1",
					staticCodeActive: false,
					signInLink: null,
					serverStatus: { running: true, port: 51473, failure: null },
					autoStartTunnel: true,
				},
			}));

			await waitFor(() => expect(screen.getByText("Copy URL")).toBeInTheDocument());
			await waitFor(() => expect(api.request.getRemoteAccessQR).toHaveBeenCalledWith({ tunnel: true }));
			expect(
				screen.getByLabelText("Open on your phone — scan QR code for remote access").className,
			).toContain("remote-access-active");
		});

		it("hides the LAN QR and URL until the tunnel hostname lands", async () => {
			await renderApp();
			vi.mocked(api.request.getRemoteAccessQR).mockClear();
			let resolveTunnel!: (value: Awaited<ReturnType<typeof api.request.getRemoteAccessQR>>) => void;
			vi.mocked(api.request.getRemoteAccessQR).mockImplementation(
				() => new Promise((resolve) => { resolveTunnel = resolve; }),
			);

			window.dispatchEvent(new CustomEvent("rpc:showRemoteAccessQR", {
				detail: {
					qrDataUrl: "data:image/png;base64,local",
					accessUrl: "http://192.168.0.1:1234/?token=l",
					tunnelState: "idle",
					tunnelBinaryInstalled: true,
					tunnelProvider: "cloudflare" as const,
					tunnelFailureReason: null,
					interfaces: [],
					selectedHost: "192.168.0.1",
					staticCodeActive: false,
					signInLink: null,
					serverStatus: { running: true, port: 51473, failure: null },
					autoStartTunnel: true,
				},
			}));

			await waitFor(() => expect(screen.getByTestId("remote-qr-pending")).toBeInTheDocument());
			expect(screen.queryByAltText("QR Code")).not.toBeInTheDocument();
			expect(screen.queryByText("http://192.168.0.1:1234/?token=l")).not.toBeInTheDocument();
			expect(screen.getByText("Copy URL")).toBeDisabled();

			await act(async () => {
				resolveTunnel({
					qrDataUrl: "data:image/png;base64,tunnel",
					accessUrl: "https://public.trycloudflare.com/?token=t",
					tunnelState: "connected",
					tunnelBinaryInstalled: true,
					tunnelProvider: "cloudflare" as const,
					tunnelFailureReason: null,
					interfaces: [],
					selectedHost: "",
					staticCodeActive: false,
					signInLink: null,
					serverStatus: { running: true, port: 51473, failure: null },
				});
			});

			await waitFor(() => expect(screen.getByAltText("QR Code")).toBeInTheDocument());
			expect(screen.queryByTestId("remote-qr-pending")).not.toBeInTheDocument();
			expect(screen.getByText("https://public.trycloudflare.com/?token=t")).toBeInTheDocument();
			expect(screen.getByText("Copy URL")).not.toBeDisabled();
		});

		it("keeps the local QR visible when the tunnel is wanted but cloudflared is missing", async () => {
			await renderApp();
			window.dispatchEvent(new CustomEvent("rpc:showRemoteAccessQR", {
				detail: {
					qrDataUrl: "data:image/png;base64,local",
					accessUrl: "http://192.168.0.1:1234/?token=l",
					tunnelState: "idle",
					tunnelBinaryInstalled: false,
					tunnelProvider: "cloudflare" as const,
					tunnelFailureReason: null,
					interfaces: [],
					selectedHost: "192.168.0.1",
					staticCodeActive: false,
					signInLink: null,
					serverStatus: { running: true, port: 51473, failure: null },
				},
			}));
			await waitFor(() => expect(screen.getByAltText("QR Code")).toBeInTheDocument());

			await userEvent.click(screen.getByLabelText("Accessible from anywhere (Cloudflare Tunnel)"));

			await waitFor(() => expect(screen.getByText("cloudflared is not installed")).toBeInTheDocument());
			expect(screen.getByAltText("QR Code")).toBeInTheDocument();
			expect(screen.queryByTestId("remote-qr-pending")).not.toBeInTheDocument();
		});

		it("does not restart the tunnel when opened while already connected", async () => {
			await renderApp();
			vi.mocked(api.request.getRemoteAccessQR).mockClear();

			window.dispatchEvent(new CustomEvent("rpc:showRemoteAccessQR", {
				detail: {
					qrDataUrl: "data:image/png;base64,live",
					accessUrl: "https://public.trycloudflare.com/?token=c",
					tunnelState: "connected",
					tunnelBinaryInstalled: true,
					tunnelProvider: "cloudflare" as const,
					tunnelFailureReason: null,
					interfaces: [],
					selectedHost: "",
					staticCodeActive: false,
					signInLink: null,
					serverStatus: { running: true, port: 51473, failure: null },
					autoStartTunnel: true,
				},
			}));

			await waitFor(() => expect(screen.getByText("Copy URL")).toBeInTheDocument());
			expect(api.request.getRemoteAccessQR).not.toHaveBeenCalled();
		});

		it("shows auth failed screen when rpc:authFailed fires", async () => {
			await renderApp();
			window.dispatchEvent(new CustomEvent("rpc:authFailed", { detail: { status: 401 } }));
			await waitFor(() => {
				expect(screen.getByText("Session Expired")).toBeInTheDocument();
			});
		});

		it("shows auth failed screen when the session expired BEFORE React mounted", async () => {
			// With a dead cookie the boot probe's 401 lands before App mounts, so
			// the rpc:authFailed event fires into the void — App must seed the
			// screen from the transport state instead of spinning forever.
			// No renderApp() helper here: it waits for a main screen, which never
			// appears in this state — render directly.
			const { getRpcConnectionState } = await import("../rpc");
			vi.mocked(getRpcConnectionState).mockReturnValue("auth-failed");
			try {
				render(
					<I18nProvider>
						<App />
					</I18nProvider>,
				);
				await waitFor(() => {
					expect(screen.getByText("Session Expired")).toBeInTheDocument();
				});
			} finally {
				vi.mocked(getRpcConnectionState).mockReturnValue("connected");
			}
		});

		it("shows the interface picker (tunnel off) and switches host on change", async () => {
			await renderApp();
			const interfaces = [
				{ name: "en0", address: "192.168.0.1", internal: false },
				{ name: "loopback", address: "127.0.0.1", internal: true },
			];
			vi.mocked(api.request.getRemoteAccessQR).mockResolvedValue({
				qrDataUrl: "data:image/png;base64,test2",
				accessUrl: "http://127.0.0.1:1234/?token=test",
				tunnelState: "idle",
				tunnelBinaryInstalled: false,
				tunnelProvider: "cloudflare" as const,
				tunnelFailureReason: null,
				interfaces,
				selectedHost: "127.0.0.1",
				staticCodeActive: false,
				signInLink: null,
				serverStatus: { running: true, port: 51473, failure: null },
			});
			window.dispatchEvent(new CustomEvent("rpc:showRemoteAccessQR", {
				detail: {
					qrDataUrl: "data:image/png;base64,test",
					accessUrl: "http://192.168.0.1:1234/?token=test",
					tunnelState: "idle",
					tunnelBinaryInstalled: false,
					tunnelProvider: "cloudflare" as const,
					tunnelFailureReason: null,
					interfaces,
					selectedHost: "192.168.0.1",
					staticCodeActive: false,
					signInLink: null,
					serverStatus: { running: true, port: 51473, failure: null },
				},
			}));

			await waitFor(() => expect(screen.getByText("Reachable at")).toBeInTheDocument());
			const select = screen.getByRole("combobox");
			expect(select).toHaveValue("192.168.0.1");
			expect(screen.getByRole("option", { name: "en0 · 192.168.0.1" })).toBeInTheDocument();
			expect(screen.getByRole("option", { name: "Localhost · 127.0.0.1" })).toBeInTheDocument();

			await userEvent.selectOptions(select, "127.0.0.1");
			expect(api.request.getRemoteAccessQR).toHaveBeenCalledWith({ tunnel: false, host: "127.0.0.1" });
		});

		it("shows a copyable install command when cloudflared is missing", async () => {
			const writeText = vi.fn().mockResolvedValue(undefined);
			Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
			await renderApp();
			window.dispatchEvent(new CustomEvent("rpc:showRemoteAccessQR", {
				detail: {
					qrDataUrl: "data:image/png;base64,test",
					accessUrl: "http://192.168.0.1:1234/?token=test",
					tunnelState: "idle",
					tunnelBinaryInstalled: false,
					tunnelProvider: "cloudflare" as const,
					tunnelFailureReason: null,
				},
			}));
			const toggle = await screen.findByLabelText("Accessible from anywhere (Cloudflare Tunnel)");

			// Enabling the Cloudflare Tunnel toggle reveals the "not installed" block.
			await userEvent.click(toggle);

			expect(screen.getByText("cloudflared is not installed")).toBeInTheDocument();
			expect(screen.getByText("brew install cloudflared")).toBeInTheDocument();

			await userEvent.click(screen.getByRole("button", { name: "Copy command" }));
			expect(writeText).toHaveBeenCalledWith("brew install cloudflared");
			expect(await screen.findByText("Copied!")).toBeInTheDocument();
		});

	});

	/** Runs `body` with the given completion offer style in the settings App loads on mount. */
	async function withCompletionOfferStyle(style: "dialog" | "inline", body: () => Promise<void>) {
		const base = { defaultAgentId: "builtin-claude", defaultConfigId: "claude-default", taskSortOrder: "oldest-first", updateChannel: "stable" } as const;
		vi.mocked(api.request.getGlobalSettings).mockResolvedValue({ ...base, completionOfferStyle: style });
		try {
			await body();
		} finally {
			vi.mocked(api.request.getGlobalSettings).mockResolvedValue(base);
		}
	}

	describe("branch-merged completion popup", () => {
		const fireBranchMerged = (taskId: string, projectId: string, fingerprint: string) =>
			act(async () => {
				window.dispatchEvent(
					new CustomEvent("rpc:branchMerged", {
						detail: {
							taskId,
							projectId,
							taskTitle: "Some task",
							branchName: "feat/whatever",
							fingerprint,
						},
					}),
				);
			});

		it("navigates from full task screen back to project view when user confirms completion", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue([
				{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
			]);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "task", projectId: "p1", taskId: "t1" }),
			});
			vi.mocked(offerCompletion).mockResolvedValue(true);
			vi.mocked(api.request.moveTask).mockResolvedValue({} as never);

			await renderApp();
			expect(screen.getByTestId("task-screen")).toBeInTheDocument();

			await fireBranchMerged("t1", "p1", "fp-confirm-1");

			// Slow CI runners can exceed the default 1s waitFor timeout here. Stay
			// clear of the 5s test timeout so a genuine failure reports the missing
			// element (with a DOM dump) instead of an opaque "test timed out".
			await waitFor(
				() => {
					expect(screen.getByTestId("project-screen")).toBeInTheDocument();
				},
				{ timeout: 3000 },
			);
			expect(screen.queryByTestId("task-screen")).not.toBeInTheDocument();
			expect(api.request.moveTask).toHaveBeenCalledWith(
				expect.objectContaining({ taskId: "t1", projectId: "p1", newStatus: "completed" }),
			);
		});

		it("stays on task screen when user declines the popup", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue([
				{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
			]);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "task", projectId: "p1", taskId: "t1" }),
			});
			vi.mocked(offerCompletion).mockResolvedValue(false);

			await renderApp();
			expect(screen.getByTestId("task-screen")).toBeInTheDocument();

			await fireBranchMerged("t1", "p1", "fp-decline-1");

			// Give event handlers a tick to resolve
			await waitFor(() => {
				expect(api.request.dismissMergeCompletionPrompt).toHaveBeenCalled();
			});
			expect(screen.getByTestId("task-screen")).toBeInTheDocument();
			expect(screen.queryByTestId("project-screen")).not.toBeInTheDocument();
			expect(api.request.moveTask).not.toHaveBeenCalled();
		});

		it("offers manual completion and persists it without completing the task", async () => {
			vi.mocked(offerCompletion).mockResolvedValue("manual" as never);
			await renderApp();

			await fireBranchMerged("t1", "p1", "fp-manual-1");

			await waitFor(() => {
				expect(api.request.setTaskManualCompletion).toHaveBeenCalledWith({
					taskId: "t1",
					projectId: "p1",
					manualCompletion: true,
				});
			});
			expect(api.request.moveTask).not.toHaveBeenCalled();
			expect(offerCompletion).toHaveBeenCalledWith(expect.objectContaining({
				taskId: "t1",
				projectId: "p1",
				kind: "merge",
				branchName: "feat/whatever",
			}));
		});

		it("tells a user who is looking elsewhere with a toast, never a modal, on the inline style", async () => {
			await withCompletionOfferStyle("inline", async () => {
				await renderApp();

				await fireBranchMerged("t1", "p1", "fp-toast-1");

				expect(await screen.findByText("Branch merged. Is this task done?")).toBeInTheDocument();
				expect(confirm).not.toHaveBeenCalled();
			});
		});

		it("drops the toast and the bell for a sensitive project in streamer mode", async () => {
			await withCompletionOfferStyle("inline", async () => {
				vi.mocked(api.request.getProjects).mockResolvedValue([
					{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
					{ id: "p2", name: "Secret", path: "/b", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "", sensitive: true },
				]);
				vi.mocked(api.request.getLastRoute).mockResolvedValue({
					route: JSON.stringify({ screen: "project", projectId: "p1" }),
				});
				vi.mocked(offerCompletion).mockReturnValue(new Promise(() => {}) as never);
				try {
					await renderApp();
					setStreamerMode(true);

					await act(async () => {
						window.dispatchEvent(new CustomEvent("rpc:branchMerged", {
							detail: {
								taskId: "t-overflow", projectId: "p2", taskTitle: "Secret task", branchName: "feat/secret", fingerprint: "fp-sensitive-1",
								subject: { seqLabel: "9", projectName: "Secret", priority: "P3", labels: [], overview: null },
							},
						}));
					});

					await waitFor(() => expect(offerCompletion).toHaveBeenCalledWith(expect.objectContaining({ taskId: "t-overflow", kind: "merge" })));
					expect(screen.queryByText("Branch merged. Is this task done?")).not.toBeInTheDocument();
					expect(screen.queryByText(/Secret task/)).not.toBeInTheDocument();
					expect(screen.getByTestId("project-screen")).toHaveAttribute("data-bell-count", "0");
				} finally {
					setStreamerMode(false);
					delete document.documentElement.dataset.streamer;
				}
			});
		});

		it("sends no toast on the default dialog style: the dialog is the notice", async () => {
			await renderApp();

			await fireBranchMerged("t1", "p1", "fp-toast-2");

			await waitFor(() => expect(offerCompletion).toHaveBeenCalledWith(expect.objectContaining({ kind: "merge" })));
			expect(screen.queryByText("Branch merged. The task is ready to complete.")).not.toBeInTheDocument();
		});

		it("replays an unanswered merge offer after a reload on the inline style", async () => {
			await withCompletionOfferStyle("inline", async () => {
				vi.mocked(api.request.listPendingMergeOffers).mockResolvedValueOnce([{
					taskId: "t1", projectId: "p1", taskTitle: "Some task", branchName: "feat/replayed", fingerprint: "fp-replay-1",
					subject: { seqLabel: "1", projectName: "Alpha", priority: "P3", labels: [], overview: null },
				}] as never);

				await renderApp();

				await waitFor(() => expect(offerCompletion).toHaveBeenCalledWith(expect.objectContaining({
					taskId: "t1", kind: "merge", branchName: "feat/replayed",
				})));
			});
		});

		it("adds a replayed offer bell to the restored badge without storing it", async () => {
			const reason = "Branch merged. Is this task done?";
			writeAttentionBadges({
				bellCounts: new Map([["t-overflow", 1]]),
				bellReasons: new Map([["t-overflow", ["blocked"]]]),
				questionBells: new Map(),
				offerBells: new Map(),
			}, { bellCounts: new Map(), bellReasons: new Map(), questionBells: new Map(), offerBells: new Map() });
			const stored = localStorage.getItem(ATTENTION_BADGES_KEY);
			await withCompletionOfferStyle("inline", async () => {
				vi.mocked(api.request.getProjects).mockResolvedValue([
					{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
				]);
				vi.mocked(api.request.getLastRoute).mockResolvedValue({
					route: JSON.stringify({ screen: "project", projectId: "p1" }),
				});
				let answer: (choice: boolean) => void = () => {};
				vi.mocked(offerCompletion).mockReturnValue(new Promise<boolean>((resolve) => { answer = resolve; }) as never);
				vi.mocked(api.request.getAllProjectTasks).mockResolvedValueOnce([
					{ projectId: "p1", tasks: [{ id: "t-overflow", status: "in-progress" }], todoCount: 0 },
				] as never);

				await renderApp();
				await fireBranchMerged("t-overflow", "p1", "fp-restored-1");

				expect(await screen.findByText(reason)).toBeInTheDocument();
				expect(screen.getByTestId("project-screen")).toHaveAttribute("data-bell-count", "2");
				expect(localStorage.getItem(ATTENTION_BADGES_KEY)).toBe(stored);

				await act(async () => answer(false));
				await waitFor(() => expect(screen.getByTestId("project-screen")).toHaveAttribute("data-bell-count", "1"));
				expect(screen.getByTestId("project-screen")).toHaveAttribute("data-bell-reasons", JSON.stringify(["blocked"]));
			});
		});

		it("keeps one offer bell when the offer toast is evicted, and none once it settles", async () => {
			const reason = "Branch merged. Is this task done?";
			await withCompletionOfferStyle("inline", async () => {
				vi.mocked(api.request.getProjects).mockResolvedValue([
					{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
				]);
				vi.mocked(api.request.getLastRoute).mockResolvedValue({
					route: JSON.stringify({ screen: "project", projectId: "p1" }),
				});
				let answer: (choice: boolean) => void = () => {};
				vi.mocked(offerCompletion).mockReturnValue(new Promise<boolean>((resolve) => { answer = resolve; }) as never);

				await renderApp();
				await fireBranchMerged("t-overflow", "p1", "fp-evicted-1");
				expect(await screen.findByText(reason)).toBeInTheDocument();
				act(() => {
					for (let index = 1; index <= 5; index += 1) {
						window.dispatchEvent(new CustomEvent("rpc:cliToast", {
							detail: { taskId: "t-other", projectId: "p1", message: `Filler ${index}`, level: "info" },
						}));
					}
				});

				await waitFor(() => expect(screen.queryByText(reason)).not.toBeInTheDocument());
				expect(screen.getByTestId("project-screen")).toHaveAttribute("data-bell-count", "1");

				await act(async () => answer(false));
				await waitFor(() => expect(screen.getByTestId("project-screen")).toHaveAttribute("data-bell-count", "0"));
				expect(localStorage.getItem(ATTENTION_BADGES_KEY)).toBeNull();
			});
		});

		it("drops a restored badge of a task that is no longer active", async () => {
			writeAttentionBadges({
				bellCounts: new Map([["t-overflow", 1]]),
				bellReasons: new Map([["t-overflow", ["blocked"]]]),
				questionBells: new Map(),
				offerBells: new Map(),
			}, { bellCounts: new Map(), bellReasons: new Map(), questionBells: new Map(), offerBells: new Map() });
			vi.mocked(api.request.getProjects).mockResolvedValue([
				{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
			]);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1" }),
			});

			await renderApp();

			await waitFor(() => expect(screen.getByTestId("project-screen")).toHaveAttribute("data-bell-count", "0"));
			expect(localStorage.getItem(ATTENTION_BADGES_KEY)).toBeNull();
		});

		it("does not replay merge offers on the default dialog style", async () => {
			await renderApp();
			await act(async () => {});

			expect(api.request.listPendingMergeOffers).not.toHaveBeenCalled();
		});

		it("re-asks on the next merge after Not now", async () => {
			vi.mocked(offerCompletion).mockResolvedValue(false);
			await renderApp();

			await fireBranchMerged("t1", "p1", "fp-not-now-1");
			await waitFor(() => expect(api.request.dismissMergeCompletionPrompt).toHaveBeenCalledTimes(1));

			await fireBranchMerged("t1", "p1", "fp-not-now-2");
			await waitFor(() => expect(api.request.dismissMergeCompletionPrompt).toHaveBeenCalledTimes(2));
			expect(offerCompletion).toHaveBeenCalledTimes(2);
		});

		it("shows a notice instead of a popup when merge prompting is disabled", async () => {
			await renderApp();
			await act(async () => {
				window.dispatchEvent(new CustomEvent("rpc:branchMerged", {
					detail: {
						taskId: "t1",
						projectId: "p1",
						taskTitle: "Some task",
						branchName: "feat/whatever",
						fingerprint: "fp-notice-1",
						shouldPrompt: false,
						shouldNotify: true,
					},
				}));
			});

			expect(offerCompletion).not.toHaveBeenCalled();
			expect(await screen.findByText('Branch of task "Some task" was merged.')).toBeInTheDocument();
		});

		it("shows when an agent changes the merge-prompt policy", async () => {
			await renderApp();
			await act(async () => {
				window.dispatchEvent(new CustomEvent("rpc:manualCompletionChanged", {
					detail: {
						taskId: "t1",
						projectId: "p1",
						manualCompletion: true,
						taskSeq: 42,
						taskTitle: "Some task",
						projectName: "Alpha",
					},
				}));
			});

			expect(await screen.findByText("Agent turned off completion prompts for this task.")).toBeInTheDocument();
			expect(await screen.findByText("#42 · Alpha · Some task")).toBeInTheDocument();
		});

		it("does not navigate when user is on a different task's screen", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue([
				{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
			]);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "task", projectId: "p1", taskId: "t2" }),
			});
			vi.mocked(offerCompletion).mockResolvedValue(true);
			vi.mocked(api.request.moveTask).mockResolvedValue({} as never);

			await renderApp();
			expect(screen.getByTestId("task-screen")).toBeInTheDocument();

			// Event is for t1, but user is viewing t2
			await fireBranchMerged("t1", "p1", "fp-other-task-1");

			await waitFor(() => {
				expect(api.request.moveTask).toHaveBeenCalled();
			});
			// Still on task screen (for t2)
			expect(screen.getByTestId("task-screen")).toBeInTheDocument();
			expect(screen.queryByTestId("project-screen")).not.toBeInTheDocument();
		});
	});

	describe("task preparation failure feedback", () => {
		it("shows the backend failure reason when a Git task is reverted to To Do", async () => {
			await renderApp();

			act(() => {
				window.dispatchEvent(new CustomEvent("rpc:taskPreparationFailed", {
					detail: {
						taskId: "t1",
						projectId: "p1",
						taskTitle: "Broken task",
						error: "tmux failed to spawn",
					},
				}));
			});

			// `toast.error` delivers synchronously, so the toast is in the DOM once act()
			// returns — polling only spent a 1s budget concurrent suites could exhaust.
			// Match the exact message so another role="alert" can't satisfy or break it.
			const message = "Couldn't prepare \"Broken task\" — moved back to To Do: tmux failed to spawn";
			expect(screen.getByText(message).closest('[role="alert"]')).toBeInTheDocument();
		});
	});

	describe("agent completion request dialog", () => {
		const fireAgentCompletionRequested = (requestId: string, taskId: string, projectId: string) =>
			act(async () => {
				window.dispatchEvent(
					new CustomEvent("rpc:agentCompletionRequested", {
						detail: { requestId, taskId, projectId, taskTitle: "Some task" },
					}),
				);
			});

		it("responds with approved:true and navigates away from the doomed task screen", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue([
				{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
			]);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "task", projectId: "p1", taskId: "t1" }),
			});
			vi.mocked(offerCompletion).mockResolvedValue(true);

			await renderApp();
			expect(screen.getByTestId("task-screen")).toBeInTheDocument();

			// The task screen is a stub here, so stand in for its mounted strip.
			const unregister = registerCompletionStrip("t1");
			await fireAgentCompletionRequested("req-1", "t1", "p1");
			unregister();

			await waitFor(() => {
				expect(api.request.respondToAgentCompletionRequest).toHaveBeenCalledWith({
					requestId: "req-1",
					approved: true, attachedRepo: null
				});
			});
			expect(screen.getByTestId("project-screen")).toBeInTheDocument();
			expect(screen.queryByTestId("task-screen")).not.toBeInTheDocument();
			// The move itself happens in the bun process, not the renderer.
			expect(api.request.moveTask).not.toHaveBeenCalled();
			expect(vi.mocked(offerCompletion).mock.calls[0][0]).toMatchObject({ kind: "agent", taskId: "t1", projectId: "p1" });
			expect(confirm).not.toHaveBeenCalled();
			// The strip was on screen, so no toast.
			expect(screen.queryByText("The agent asks to complete this task.")).not.toBeInTheDocument();
		});

		it("lets a merge offer already on screen answer its task's batched ask alone, with no bell and no batch row", async () => {
			const actual = await vi.importActual<typeof import("../completion-offers")>("../completion-offers");
			vi.mocked(api.request.getProjects).mockResolvedValue([
				{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
			]);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({ route: JSON.stringify({ screen: "project", projectId: "p1" }) });
			vi.mocked(offerCompletion).mockImplementation((params) => actual.offerCompletion(params));
			await renderApp();
			let merge!: Promise<unknown>;
			act(() => { merge = actual.offerCompletion({ taskId: "t1", projectId: "p1", kind: "merge", branchName: "feat/x" }); });
			const mergeOffer = actual._peekCompletionOffersForTests().find((o) => o.taskId === "t1")!;
			act(() => actual.markCompletionOfferShown(mergeOffer.id));

			const batch = (index: number) => ({ id: "batch-0001", size: 2, index });
			await act(async () => {
				for (const [requestId, taskId, index] of [["req-t1", "t1", 0], ["req-t2", "t2", 1]] as const) {
					window.dispatchEvent(new CustomEvent("rpc:agentCompletionRequested", {
						detail: { requestId, taskId, projectId: "p1", taskTitle: "Some task", batch: batch(index) },
					}));
				}
			});
			await waitFor(() => expect(isBatchRequest("req-t2")).toBe(true));
			expect(isBatchRequest("req-t1")).toBe(false);
			expect(vi.mocked(offerCompletion).mock.calls.map(([p]) => [p.kind, p.taskId])).toEqual([["agent", "t1"]]);
			expect(actual._peekCompletionOffersForTests().map((o) => o.id)).toEqual([mergeOffer.id]);
			expect(screen.queryByText("The agent asks to complete this task.")).not.toBeInTheDocument();

			act(() => mergeOffer.answer(true));
			await waitFor(() => expect(api.request.respondToAgentCompletionRequest).toHaveBeenCalledWith({ requestId: "req-t1", approved: true, attachedRepo: null }));
			await expect(merge).resolves.toBeNull();
			expect(api.request.respondToAgentCompletionRequest).toHaveBeenCalledTimes(1);
			expect(isBatchRequest("req-t2")).toBe(true);
			act(() => resetAgentBatches());
			actual._resetCompletionOffersForTests();
		});

		it("hands the in-folder attached repo to the offer, and reports it approved only once its check succeeded", async () => {
			const REPO_A = "/ops/s/ab/work/wt-a";
			vi.mocked(api.request.getProjects).mockResolvedValue([
				{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
			]);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({ route: JSON.stringify({ screen: "project", projectId: "p1" }) });
			await renderApp();
			const inFolder = { seqLabel: "1", projectName: "Alpha", priority: "P1", labels: [], overview: null, keepsFolder: true, attachedRepoInFolder: true, attachedRepo: REPO_A };
			const fire = (requestId: string, subject: object) =>
				act(async () => {
					window.dispatchEvent(new CustomEvent("rpc:agentCompletionRequested", {
						detail: { requestId, taskId: "t1", projectId: "p1", taskTitle: "Some task", subject },
					}));
				});

			vi.mocked(offerCompletion).mockImplementationOnce(async (params) => {
				params.attachedWorktree?.onChecked(params.attachedWorktree.repo);
				return true;
			});
			await fire("req-checked", inFolder);
			await waitFor(() => expect(api.request.respondToAgentCompletionRequest).toHaveBeenCalledWith({ requestId: "req-checked", approved: true, attachedRepo: REPO_A }));
			expect(vi.mocked(offerCompletion).mock.calls[0][0].attachedWorktree?.repo).toBe(REPO_A);

			// The check never succeeded (the repo was re-attached): nothing is approved for removal.
			vi.mocked(offerCompletion).mockResolvedValueOnce(true);
			await fire("req-unchecked", inFolder);
			await waitFor(() => expect(api.request.respondToAgentCompletionRequest).toHaveBeenCalledWith({ requestId: "req-unchecked", approved: true, attachedRepo: null }));

			vi.mocked(offerCompletion).mockResolvedValueOnce(false);
			await fire("req-plain", { ...inFolder, attachedRepoInFolder: undefined, attachedRepo: undefined });
			await waitFor(() => expect(offerCompletion).toHaveBeenCalledTimes(3));
			expect(vi.mocked(offerCompletion).mock.calls[2][0].attachedWorktree).toBeUndefined();
		});

		it("promises no deletion, on the body and the button alike, when no task is named and nothing would be deleted", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue([
				{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
			]);
			vi.mocked(confirm).mockResolvedValue(false);

			await renderApp();
			await act(async () => {
				window.dispatchEvent(new CustomEvent("rpc:agentCancellationRequested", {
					detail: { requestId: "req-c10", taskId: "t1", projectId: "p1", taskTitle: "Junk task", notRunning: true, nothingToDestroy: true },
				}));
			});

			await waitFor(() => {
				expect(api.request.respondToAgentCancellationRequest).toHaveBeenCalledWith({ requestId: "req-c10", approved: false, attachedRepo: null });
			});
			const opts = vi.mocked(confirm).mock.calls[0][0];
			expect(opts.message).toBe(
				"The AI agent working on this task asks to CANCEL it. It says the task should not exist. This task is not running.\n\n"
				+ "Approving only moves the card. This task has no worktree or terminal session, so nothing is deleted.",
			);
			expect(opts.confirmLabel).toBe("Cancel task");
		});

		describe("a task on a sensitive board asks, in streamer mode", () => {
			const projects = [
				{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
				{ id: "p2", name: "Secret", path: "/b", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "", sensitive: true },
			];
			const subject = { seqLabel: "12", projectName: "Alpha", priority: "P3", labels: [], overview: null };
			const requester = { seq: 3, title: "Groom secret plans", projectId: "p2", projectName: "Secret" };
			const reason = { text: "Secret plans are done", from: { seq: 3, title: "Groom secret plans" } };

			afterEach(() => {
				setStreamerMode(false);
				delete document.documentElement.dataset.streamer;
			});

			it("masks the asker's board, title and reason in the cancel dialog", async () => {
				vi.mocked(api.request.getProjects).mockResolvedValue(projects);
				vi.mocked(confirm).mockResolvedValue(false);
				await renderApp();
				setStreamerMode(true);
				await act(async () => {
					window.dispatchEvent(new CustomEvent("rpc:agentCancellationRequested", {
						detail: { requestId: "req-private", taskId: "t1", projectId: "p1", taskTitle: "Target", subject, requester, reason },
					}));
				});

				await waitFor(() => expect(confirm).toHaveBeenCalled());
				const opts = vi.mocked(confirm).mock.calls[0][0];
				expect(plainTaskLinks(opts.title)).toBe("•••••• #3 asks to cancel Alpha #12");
				expect(JSON.stringify(opts)).not.toMatch(/Secret|Groom/);
				expect(opts.reason).toEqual({ text: "••••••", from: { seq: 3, title: "••••••" } });
			});

			it("masks the asker on the completion offer, the bell and the toast", async () => {
				await withCompletionOfferStyle("inline", async () => {
					vi.mocked(api.request.getProjects).mockResolvedValue(projects);
					vi.mocked(api.request.getLastRoute).mockResolvedValue({ route: JSON.stringify({ screen: "project", projectId: "p1" }) });
					vi.mocked(offerCompletion).mockReturnValue(new Promise(() => {}) as never);
					await renderApp();
					setStreamerMode(true);
					await act(async () => {
						window.dispatchEvent(new CustomEvent("rpc:agentCompletionRequested", {
							detail: { requestId: "req-private-done", taskId: "t-overflow", projectId: "p1", taskTitle: "Target", subject, requester, reason },
						}));
					});

					await waitFor(() => expect(offerCompletion).toHaveBeenCalled());
					expect(JSON.stringify(vi.mocked(offerCompletion).mock.calls[0][0])).not.toMatch(/Secret|Groom/);
					const masked = "•••••• #3 reports this task is done";
					await waitFor(() => expect(screen.getByTestId("project-screen")).toHaveAttribute("data-bell-reasons", JSON.stringify([masked])));
					expect(await screen.findByText(masked)).toBeInTheDocument();
					expect(screen.queryByText(/Secret|Groom/)).not.toBeInTheDocument();
				});
			});

			it("masks the TARGET's board when a task on another board asks about a sensitive one", async () => {
				vi.mocked(api.request.getProjects).mockResolvedValue(projects);
				vi.mocked(confirm).mockResolvedValue(false);
				await renderApp();
				setStreamerMode(true);
				await act(async () => {
					window.dispatchEvent(new CustomEvent("rpc:agentCancellationRequested", {
						detail: {
							requestId: "req-private-target", taskId: "t9", projectId: "p2", taskTitle: "Target",
							subject: { ...subject, projectName: "Secret" },
							requester: { seq: 3, title: "Public chores", projectId: "p1", projectName: "Alpha" },
						},
					}));
				});

				await waitFor(() => expect(confirm).toHaveBeenCalled());
				const opts = vi.mocked(confirm).mock.calls[0][0];
				expect(plainTaskLinks(opts.title)).toBe("Alpha #3 asks to cancel •••••• #12");
				expect(`${opts.title} ${opts.message}`).not.toMatch(/Secret/);
			});

			it("masks a completion ask replayed at startup, before the project list has loaded", async () => {
				setStreamerMode(true);
				let releaseProjects!: (value: typeof projects) => void;
				vi.mocked(api.request.getProjects).mockReturnValue(new Promise((resolve) => { releaseProjects = resolve; }) as never);
				vi.mocked(api.request.listPendingCompletionRequests).mockResolvedValueOnce([
					{ requestId: "req-replayed-private", taskId: "t1", projectId: "p1", taskTitle: "Target", subject, requester, reason },
				] as never);
				vi.mocked(offerCompletion).mockReturnValue(new Promise(() => {}) as never);

				render(<I18nProvider><App /></I18nProvider>);
				await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
				expect(api.request.listPendingCompletionRequests).toHaveBeenCalled();
				await act(async () => { releaseProjects(projects); });

				await waitFor(() => expect(offerCompletion).toHaveBeenCalled());
				expect(JSON.stringify(vi.mocked(offerCompletion).mock.calls[0][0])).not.toMatch(/Secret|Groom/);
				expect(vi.mocked(offerCompletion).mock.calls[0][0].requester).toMatchObject({ title: "••••••", projectName: "••••••" });
			});

			it("masks a replayed completion ask when the project list fails to load", async () => {
				setStreamerMode(true);
				vi.mocked(api.request.getProjects).mockRejectedValueOnce(new Error("hung transport"));
				vi.mocked(api.request.listPendingCompletionRequests).mockResolvedValueOnce([
					{ requestId: "req-replayed-failed-load", taskId: "t1", projectId: "p1", taskTitle: "Target", subject, requester, reason },
				] as never);
				vi.mocked(offerCompletion).mockReturnValue(new Promise(() => {}) as never);

				render(<I18nProvider><App /></I18nProvider>);

				await waitFor(() => expect(offerCompletion).toHaveBeenCalled());
				const offered = vi.mocked(offerCompletion).mock.calls[0][0];
				expect(JSON.stringify(offered)).not.toMatch(/Secret|Groom/);
				expect(offered.requester).toMatchObject({ title: "••••••", projectName: "••••••" });
			});

			it("masks a cancellation ask replayed at startup, before the project list has loaded", async () => {
				setStreamerMode(true);
				let releaseProjects!: (value: typeof projects) => void;
				vi.mocked(api.request.getProjects).mockReturnValue(new Promise((resolve) => { releaseProjects = resolve; }) as never);
				vi.mocked(api.request.listPendingCancellationRequests).mockResolvedValueOnce([
					{ requestId: "req-replayed-cancel", taskId: "t1", projectId: "p1", taskTitle: "Target", subject, requester, reason },
				] as never);
				vi.mocked(confirm).mockReturnValueOnce(new Promise(() => {}) as never);

				render(<I18nProvider><App /></I18nProvider>);
				await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
				expect(api.request.listPendingCancellationRequests).toHaveBeenCalled();
				await act(async () => { releaseProjects(projects); });

				await waitFor(() => expect(confirm).toHaveBeenCalled());
				const opts = vi.mocked(confirm).mock.calls[0][0];
				expect(plainTaskLinks(opts.title)).toBe("•••••• #3 asks to cancel Alpha #12");
				expect(JSON.stringify(opts)).not.toMatch(/Secret|Groom/);
			});

			it("names the asker as before once streamer mode is off", async () => {
				vi.mocked(api.request.getProjects).mockResolvedValue(projects);
				vi.mocked(confirm).mockResolvedValue(false);
				await renderApp();
				await act(async () => {
					window.dispatchEvent(new CustomEvent("rpc:agentCancellationRequested", {
						detail: { requestId: "req-public", taskId: "t1", projectId: "p1", taskTitle: "Target", subject, requester, reason },
					}));
				});

				await waitFor(() => expect(confirm).toHaveBeenCalled());
				expect(plainTaskLinks(vi.mocked(confirm).mock.calls[0][0].title)).toBe("Secret #3 asks to cancel Alpha #12");
			});
		});

		it("responds with approved:false and stays in place when declined", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue([
				{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
			]);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "task", projectId: "p1", taskId: "t1" }),
			});
			vi.mocked(offerCompletion).mockResolvedValue(false);

			await renderApp();
			expect(screen.getByTestId("task-screen")).toBeInTheDocument();

			await fireAgentCompletionRequested("req-2", "t1", "p1");

			await waitFor(() => {
				expect(api.request.respondToAgentCompletionRequest).toHaveBeenCalledWith({
					requestId: "req-2",
					approved: false, attachedRepo: null
				});
			});
			expect(screen.getByTestId("task-screen")).toBeInTheDocument();
			expect(api.request.moveTask).not.toHaveBeenCalled();
		});

		it("toasts when the user is not looking at the asking task, on the inline style", async () => {
			await withCompletionOfferStyle("inline", async () => {
				await renderApp();

				await fireAgentCompletionRequested("req-3", "t1", "p1");

				expect(await screen.findByText("The agent reports this task is done")).toBeInTheDocument();
				expect(confirm).not.toHaveBeenCalled();
			});
		});
	});

	// One rule for agent requests: the repo the dialog checked is the only one it reports as approved.
	// Completion asks go through the offer store: see the completion request tests above and the offer hosts.
	describe("agent requests approve only the attached repo their check covered", () => {
		const REPO_A = "/ops/s/ab/work/wt-a";
		const subject = { seqLabel: "1", projectName: "Alpha", priority: "P1", labels: [], overview: null, keepsFolder: true, attachedRepoInFolder: true, attachedRepo: REPO_A };
		const cases = [
			{ kind: "cancellation", event: "rpc:agentCancellationRequested", respond: () => api.request.respondToAgentCancellationRequest },
			{ kind: "reset", event: "rpc:agentResetRequested", respond: () => api.request.respondToAgentResetRequest },
		] as const;

		afterEach(() => {
			vi.mocked(api.request.getUnsavedWork).mockResolvedValue({ insertions: 0, deletions: 0, unpushed: 0, ahead: 0, baseUnreachable: false } as never);
		});

		describe.each(cases)("$kind dialog", ({ event, respond }) => {
			async function openAndConfirm(requestId: string) {
				vi.mocked(api.request.getProjects).mockResolvedValue([
					{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
				]);
				vi.mocked(api.request.getLastRoute).mockResolvedValue({ route: JSON.stringify({ screen: "project", projectId: "p1" }) });
				// Like the real dialog, the answer waits for the streamed check to settle.
				vi.mocked(confirm).mockImplementation(async (options) => {
					await options.deferred?.promise.catch(() => undefined);
					return true;
				});
				await renderApp();
				await act(async () => {
					window.dispatchEvent(new CustomEvent(event, { detail: { requestId, taskId: "t1", projectId: "p1", taskTitle: "Some task", subject } }));
				});
				await waitFor(() => expect(respond()).toHaveBeenCalled());
			}

			it("checks the repo from the request, and reports exactly that one as approved", async () => {
				await openAndConfirm("req-bind-ok");
				expect(api.request.getUnsavedWork).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1", expectedAttachedRepo: REPO_A });
				expect(respond()).toHaveBeenCalledWith({ requestId: "req-bind-ok", approved: true, attachedRepo: REPO_A });
			});

			it("reports no repo when the task was re-attached (A, B, A): the check was refused, so nothing is approved", async () => {
				vi.mocked(api.request.getUnsavedWork).mockRejectedValue(new Error("The attached repository changed since this dialog opened"));
				await openAndConfirm("req-bind-swapped");
				expect(respond()).toHaveBeenCalledWith({ requestId: "req-bind-swapped", approved: true, attachedRepo: null });
			});
		});
	});

	// Cancellation is deliberately NOT the completion dialog: it throws the work
	// away, so it is red from border to badge and gates its confirm on the local
	// git check.
	describe("agent cancellation request dialog", () => {
		// `mockResolvedValue` outlives `clearAllMocks`, so a pending list left
		// behind here would draw a cancel dialog inside the next describe's tests.
		afterEach(() => {
			vi.mocked(api.request.listPendingCancellationRequests).mockResolvedValue([]);
		});

		const fireAgentCancellationRequested = (requestId: string, taskId: string, projectId: string) =>
			act(async () => {
				window.dispatchEvent(
					new CustomEvent("rpc:agentCancellationRequested", {
						detail: { requestId, taskId, projectId, taskTitle: "Junk task" },
					}),
				);
			});

		it("responds with approved:true, navigates away, and asks with danger chrome", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue([
				{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
			]);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "task", projectId: "p1", taskId: "t1" }),
			});
			vi.mocked(confirm).mockResolvedValue(true);

			await renderApp();
			expect(screen.getByTestId("task-screen")).toBeInTheDocument();

			await fireAgentCancellationRequested("req-c1", "t1", "p1");

			await waitFor(() => {
				expect(api.request.respondToAgentCancellationRequest).toHaveBeenCalledWith({
					requestId: "req-c1",
					approved: true, attachedRepo: null
				});
			});
			expect(screen.getByTestId("project-screen")).toBeInTheDocument();
			// The move happens in the bun process, never here.
			expect(api.request.moveTask).not.toHaveBeenCalled();
			const opts = vi.mocked(confirm).mock.calls[0][0];
			expect(opts).toMatchObject({ agentInitiated: true, danger: true, tone: "danger" });
			// The confirm button stays unavailable until the git check settles — a
			// mis-click must not get past a warning that has not arrived yet.
			expect(opts.deferred?.gateConfirm).toBe(true);
			expect(api.request.getUnsavedWork).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1", expectedAttachedRepo: null });
		});

		it("says the folder is kept, not deleted, when the project's git workflow is off", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue([
				{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "", gitWorkflow: false },
			]);
			vi.mocked(confirm).mockResolvedValue(false);

			await renderApp();
			await fireAgentCancellationRequested("req-c9", "t1", "p1");

			await waitFor(() => {
				expect(api.request.respondToAgentCancellationRequest).toHaveBeenCalledWith({ requestId: "req-c9", approved: false, attachedRepo: null });
			});
			const opts = vi.mocked(confirm).mock.calls[0][0];
			expect(opts.message).toContain("The working folder and its files are kept.");
			expect(opts.confirmLabel).toBe("Cancel task");
		});

		it("responds with approved:false and stays in place when declined", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue([
				{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
			]);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "task", projectId: "p1", taskId: "t1" }),
			});
			vi.mocked(confirm).mockResolvedValue(false);

			await renderApp();
			expect(screen.getByTestId("task-screen")).toBeInTheDocument();

			await fireAgentCancellationRequested("req-c2", "t1", "p1");

			await waitFor(() => {
				expect(api.request.respondToAgentCancellationRequest).toHaveBeenCalledWith({
					requestId: "req-c2",
					approved: false, attachedRepo: null
				});
			});
			expect(screen.getByTestId("task-screen")).toBeInTheDocument();
			expect(api.request.moveTask).not.toHaveBeenCalled();
		});

		// h0x91b/dev-3.0#1669: the dialog must not depend on which task is open. A
		// cross-project target is asked about while an unrelated task is focused,
		// and approving it must not pull the user off the task they are on.
		it("asks about a cross-project target while an unrelated task is focused, and keeps the user there", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue([
				{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
				{ id: "p2", name: "Beta", path: "/b", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
			]);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "task", projectId: "p1", taskId: "t-other" }),
			});
			vi.mocked(confirm).mockResolvedValue(true);

			await renderApp();
			expect(screen.getByTestId("task-screen")).toBeInTheDocument();

			await fireAgentCancellationRequested("req-c-cross", "t-target", "p2");

			await waitFor(() => {
				expect(api.request.respondToAgentCancellationRequest).toHaveBeenCalledWith({
					requestId: "req-c-cross",
					approved: true, attachedRepo: null
				});
			});
			expect(api.request.getUnsavedWork).toHaveBeenCalledWith({ taskId: "t-target", projectId: "p2", expectedAttachedRepo: null });
			expect(screen.getByTestId("task-screen")).toBeInTheDocument();
		});

		// The push is one-shot and fire-and-forget: a transport that was down when
		// the agent asked drops it silently, and the client that comes back has no
		// reason to know it missed anything. It re-asks on every reconnect — the
		// other half of h0x91b/dev-3.0#1669.
		it("draws a cancellation that arrived while the transport was down, on reconnect", async () => {
			vi.mocked(api.request.listPendingCancellationRequests).mockResolvedValue([]);
			vi.mocked(confirm).mockResolvedValue(false);

			await renderApp();
			expect(api.request.respondToAgentCancellationRequest).not.toHaveBeenCalled();

			vi.mocked(api.request.listPendingCancellationRequests).mockResolvedValue([
				{ requestId: "req-c-dropped", taskId: "t1", projectId: "p1", taskTitle: "Missed junk", subject: undefined },
			] as never);
			await act(async () => {
				window.dispatchEvent(new CustomEvent(RPC_STATUS_EVENT, { detail: { state: "connected" } }));
			});

			await waitFor(() => {
				expect(api.request.respondToAgentCancellationRequest).toHaveBeenCalledWith({
					requestId: "req-c-dropped",
					approved: false, attachedRepo: null
				});
			});
		});

		it("does not ask twice when a reconnect replays the dialog already on screen", async () => {
			vi.mocked(api.request.listPendingCancellationRequests).mockResolvedValue([
				{ requestId: "req-c-open", taskId: "t1", projectId: "p1", taskTitle: "Junk task", subject: undefined },
			] as never);
			// The user is still reading it — the promise never settles.
			vi.mocked(confirm).mockReturnValue(new Promise<boolean>(() => {}));

			await renderApp();
			await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));

			await act(async () => {
				window.dispatchEvent(new CustomEvent(RPC_STATUS_EVENT, { detail: { state: "connected" } }));
			});
			await act(async () => { await Promise.resolve(); });

			expect(confirm).toHaveBeenCalledTimes(1);
			expect(api.request.respondToAgentCancellationRequest).not.toHaveBeenCalled();
		});

		it("draws a dialog for a cancellation pushed before this window existed", async () => {
			vi.mocked(api.request.listPendingCancellationRequests).mockResolvedValue([
				{ requestId: "req-c-orphan", taskId: "t1", projectId: "p1", taskTitle: "Stranded junk", subject: undefined },
			] as never);
			vi.mocked(confirm).mockResolvedValue(false);

			await renderApp();

			await waitFor(() => {
				expect(api.request.respondToAgentCancellationRequest).toHaveBeenCalledWith({
					requestId: "req-c-orphan",
					approved: false, attachedRepo: null
				});
			});
		});
	});

	// The sidebar row, context menu and app menu close a task without navigating themselves.
	describe("a task the user closed", () => {
		const close = (taskId: string) => act(async () => {
			window.dispatchEvent(new CustomEvent(TASK_CLOSED_EVENT, { detail: { taskId } }));
		});
		beforeEach(() => {
			vi.mocked(api.request.getProjects).mockResolvedValue([{ id: "p1", name: "Alpha", path: "/a" }] as never);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1", activeTaskId: "t1" }),
			});
		});
		afterEach(() => localStorage.removeItem("dev3-task-open-mode"));

		it.each([["split", "true"], ["fullscreen", "false"]])("leaves its open screen for the %s home", async (mode, taskView) => {
			localStorage.setItem("dev3-task-open-mode", mode);
			await renderApp();
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-active-task-id", "t1");
			await close("t1");
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-active-task-id", "");
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-task-view", taskView);
		});

		it("leaves the screen alone when another task is open", async () => {
			await renderApp();
			await close("t2");
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-active-task-id", "t1");
		});

		it("leaves through a real move while the server is still tearing down", async () => {
			vi.mocked(api.request.moveTask).mockImplementationOnce(() => new Promise(() => {}));
			await renderApp();
			await act(async () => {
				void moveTaskToStatus({
					task: { id: "t1", projectId: "p1", status: "in-progress", worktreePath: null } as never,
					project: { id: "p1", name: "Alpha", path: "/a" } as never,
					newStatus: "completed",
					dispatch: vi.fn(),
					t: ((key: string) => key) as never,
				});
			});
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-active-task-id", "");
		});
	});

	// R1: context menu / native menu start a To Do card through this app-level modal.
	describe("launch requested from a status move", () => {
		it("opens the launch dialog for the requested task", async () => {
			await renderApp();
			const task = { id: "t-launch", projectId: "p1", status: "todo", title: "Start me", description: "", worktreePath: null } as never;
			const project = { id: "p1", name: "Alpha", path: "/a" } as never;
			await act(async () => {
				window.dispatchEvent(new CustomEvent("dev3:launchRequested", { detail: { task, project, targetStatus: "in-progress" } }));
			});
			await waitFor(() => expect(document.getElementById("launch-variants-title")).not.toBeNull());
		});
	});

	// Reset shares the cancellation dialog's red chrome (it destroys the worktree)
	// but has its own channel, copy and answer RPC — a "yes" for one must never
	// answer the other.
	describe("agent reset request dialog", () => {
		afterEach(() => {
			vi.mocked(api.request.listPendingResetRequests).mockResolvedValue([]);
		});

		it("asks with danger chrome and the reset copy, answering through the reset channel only", async () => {
			vi.mocked(confirm).mockResolvedValue(false);
			await renderApp();
			await act(async () => {
				window.dispatchEvent(new CustomEvent("rpc:agentResetRequested", {
					detail: { requestId: "req-r1", taskId: "t1", projectId: "p1", taskTitle: "Running task" },
				}));
			});
			await waitFor(() => {
				expect(api.request.respondToAgentResetRequest).toHaveBeenCalledWith({ requestId: "req-r1", approved: false, attachedRepo: null });
			});
			expect(api.request.respondToAgentCancellationRequest).not.toHaveBeenCalled();
			const opts = vi.mocked(confirm).mock.calls[0][0];
			expect(opts).toMatchObject({ agentInitiated: true, danger: true, tone: "danger", title: "Reset to To Do requested" });
			expect(opts.deferred?.gateConfirm).toBe(true);
		});

		it("says the branch is kept when the task's branch survives the reset", async () => {
			vi.mocked(confirm).mockResolvedValue(false);
			await renderApp();
			await act(async () => {
				window.dispatchEvent(new CustomEvent("rpc:agentResetRequested", {
					detail: { requestId: "req-r2", taskId: "t1", projectId: "p1", taskTitle: "Ops task", branchKept: true },
				}));
			});
			await waitFor(() => expect(confirm).toHaveBeenCalled());
			const message = vi.mocked(confirm).mock.calls[0][0].message as string;
			expect(message).toContain("branch is kept");
			expect(message).not.toContain("plus its branch");
		});

		it("replays a pending reset request on connect", async () => {
			vi.mocked(api.request.listPendingResetRequests).mockResolvedValue([
				{ requestId: "req-r-orphan", taskId: "t1", projectId: "p1", taskTitle: "Stranded", subject: undefined },
			] as never);
			vi.mocked(confirm).mockResolvedValue(false);
			await renderApp();
			await waitFor(() => {
				expect(api.request.respondToAgentResetRequest).toHaveBeenCalledWith({ requestId: "req-r-orphan", approved: false, attachedRepo: null });
			});
		});
	});

	// `agentCompletionRequested` is a one-shot push, so a window that reloads
	// before answering never sees it again — and the blocked agent's retry joins
	// the same request rather than pushing a second time. A connecting client asks
	// what is still pending, which is what makes the request answerable at all.
	describe("private secret request queue", () => {
		const secret: SecretRequest = {
			requestId: "secret-1", taskId: "t1", projectId: "p1", taskTitle: "Private upload", env: "TOKEN",
			command: ["upload"], cwd: "/synthetic", expiresAt: Date.now() + 60_000, runStartedAt: null,
		};

		it("restores pending metadata and queues requests without duplicate dialogs", async () => {
			vi.mocked(api.request.listSecretRequests).mockResolvedValueOnce([secret]);
			await renderApp();
			expect(await screen.findByRole("dialog", { name: "Run once with a secret" })).toBeInTheDocument();
			act(() => {
				window.dispatchEvent(new CustomEvent("rpc:secretRequested", { detail: secret }));
				window.dispatchEvent(new CustomEvent("rpc:secretRequested", { detail: { ...secret, requestId: "secret-2", taskId: "t2", env: "OTHER_TOKEN" } }));
			});
			expect(screen.getAllByRole("dialog", { name: "Run once with a secret" })).toHaveLength(1);
			act(() => { window.dispatchEvent(new CustomEvent("rpc:secretRequestResolved", { detail: { requestId: "secret-1" } })); });
			expect(await screen.findByLabelText("Secret for OTHER_TOKEN")).toBeInTheDocument();
		});

		it("does not reopen a resolved request when a reconnect listing arrives late", async () => {
			let replay!: (requests: SecretRequest[]) => void;
			vi.mocked(api.request.listSecretRequests).mockReturnValueOnce(new Promise((resolve) => { replay = resolve; }));
			await renderApp();
			await act(async () => {
				window.dispatchEvent(new CustomEvent("rpc:secretRequestResolved", { detail: { requestId: secret.requestId } }));
				replay([secret]);
			});
			expect(screen.queryByRole("dialog", { name: "Run once with a secret" })).not.toBeInTheDocument();
		});
	});

	describe("pending completion requests on connect", () => {
		it("offers a request that was pushed before this window existed", async () => {
			vi.mocked(api.request.listPendingCompletionRequests).mockResolvedValue([
				{ requestId: "req-orphan", taskId: "t1", projectId: "p1", taskTitle: "Stranded task", subject: undefined },
			] as never);
			vi.mocked(offerCompletion).mockResolvedValue(false);

			await renderApp();

			await waitFor(() => {
				expect(api.request.respondToAgentCompletionRequest).toHaveBeenCalledWith({
					requestId: "req-orphan",
					approved: false, attachedRepo: null
				});
			});
		});

		it("does not offer twice when the push and the replay name the same request", async () => {
			vi.mocked(api.request.listPendingCompletionRequests).mockResolvedValue([
				{ requestId: "req-dup", taskId: "t1", projectId: "p1", taskTitle: "Same task", subject: undefined },
			] as never);
			// Never settles, so the first dialog is still open when the push arrives.
			vi.mocked(offerCompletion).mockImplementation((() => new Promise<boolean>(() => {})) as never);

			await renderApp();
			await waitFor(() => expect(vi.mocked(offerCompletion)).toHaveBeenCalledTimes(1));

			await act(async () => {
				window.dispatchEvent(new CustomEvent("rpc:agentCompletionRequested", {
					detail: { requestId: "req-dup", taskId: "t1", projectId: "p1", taskTitle: "Same task" },
				}));
			});

			expect(vi.mocked(offerCompletion)).toHaveBeenCalledTimes(1);
		});

		// The replay lists a request, then waits for the confirm host. If the task
		// completed by another path in that gap, the backend voided the request and
		// pushed `agentRequestResolved` — the dialog must never open for it.
		it("never opens a replayed dialog whose request resolved while it was being listed", async () => {
			let releaseList!: (value: unknown) => void;
			vi.mocked(api.request.listPendingCompletionRequests).mockReturnValue(
				new Promise((resolve) => { releaseList = resolve; }) as never,
			);
			vi.mocked(offerCompletion).mockResolvedValue(false);

			await renderApp();
			await act(async () => {
				window.dispatchEvent(new CustomEvent("rpc:agentRequestResolved", {
					detail: { requestId: "req-done-meanwhile", kind: "complete", taskId: "t1", projectId: "p1" },
				}));
				releaseList([{ requestId: "req-done-meanwhile", taskId: "t1", projectId: "p1", taskTitle: "Done task", subject: undefined }]);
			});
			await act(async () => { await new Promise((r) => setTimeout(r, 0)); });

			expect(vi.mocked(offerCompletion)).not.toHaveBeenCalled();
			expect(api.request.respondToAgentCompletionRequest).not.toHaveBeenCalled();
		});
	});

	// Both agent dialogs are broadcast to every connected client (second window,
	// remote browser). The first answer wins; the rest must close silently.
	describe("agent request answered on another client", () => {
		it("restores a pending extra-agent launch on mount", async () => {
			vi.mocked(api.request.getPendingAgentLaunchRequests).mockResolvedValueOnce([{
				requestId: "spawn-replay", taskId: "t1", projectId: "p1", taskTitle: "Restored agent launch",
				targetStatus: "in-progress", scratch: false, requesterSeq: 42, requesterTitle: "Coordinator",
				defaultPriority: "P3", canAddVariants: false, autoApproveAt: null,
				subject: { seqLabel: "7", projectName: "Alpha", priority: "P3", labels: [], overview: null },
				spawn: { choice: { agentId: null, configId: null }, handoff: false },
			}]);
			await renderApp();
			expect(await screen.findByRole("dialog", { name: /Agent wants to add an agent/i })).toBeInTheDocument();
		});

		it("withdraws the completion offer and skips this client's side effects", async () => {
			vi.mocked(offerCompletion).mockImplementation(((opts: { signal?: AbortSignal }) =>
				new Promise<boolean>((resolve) => {
					opts.signal?.addEventListener("abort", () => resolve(false));
				})) as never);

			await renderApp();

			await act(async () => {
				window.dispatchEvent(new CustomEvent("rpc:agentCompletionRequested", {
					detail: { requestId: "req-elsewhere", taskId: "t1", projectId: "p1", taskTitle: "Some task" },
				}));
			});
			expect(vi.mocked(offerCompletion)).toHaveBeenCalled();
			expect(api.request.respondToAgentCompletionRequest).not.toHaveBeenCalled();

			await act(async () => {
				window.dispatchEvent(new CustomEvent("rpc:agentRequestResolved", {
					detail: { requestId: "req-elsewhere", kind: "complete", taskId: "t1", projectId: "p1" },
				}));
			});

			// The winning client already answered the blocked CLI; this one must not
			// send a second (declining) answer.
			expect(api.request.respondToAgentCompletionRequest).not.toHaveBeenCalled();
		});

		it("withdraws the offer's bell once another client answers it, on the inline style", async () => {
			await withCompletionOfferStyle("inline", async () => {
				vi.mocked(api.request.getProjects).mockResolvedValue([
					{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
				]);
				vi.mocked(api.request.getLastRoute).mockResolvedValue({
					route: JSON.stringify({ screen: "project", projectId: "p1" }),
				});
				vi.mocked(offerCompletion).mockImplementation(((opts: { signal?: AbortSignal }) =>
					new Promise<boolean>((resolve) => {
						opts.signal?.addEventListener("abort", () => resolve(false));
					})) as never);

				await renderApp();
				await act(async () => {
					window.dispatchEvent(new CustomEvent("rpc:agentCompletionRequested", {
						detail: { requestId: "req-bell", taskId: "t-overflow", projectId: "p1", taskTitle: "Some task" },
					}));
				});
				await waitFor(() => expect(screen.getByTestId("project-screen")).toHaveAttribute("data-bell-count", "1"));

				await act(async () => {
					window.dispatchEvent(new CustomEvent("rpc:agentRequestResolved", {
						detail: { requestId: "req-bell", kind: "complete", taskId: "t-overflow", projectId: "p1" },
					}));
				});
				await waitFor(() => expect(screen.getByTestId("project-screen")).toHaveAttribute("data-bell-count", "0"));
			});
		});

		it("raises no bell for an agent's completion request on the default dialog style", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue([
				{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
			]);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1" }),
			});
			vi.mocked(offerCompletion).mockReturnValue(new Promise(() => {}) as never);

			await renderApp();
			await act(async () => {
				window.dispatchEvent(new CustomEvent("rpc:agentCompletionRequested", {
					detail: { requestId: "req-no-bell", taskId: "t-overflow", projectId: "p1", taskTitle: "Some task" },
				}));
			});
			await waitFor(() => expect(offerCompletion).toHaveBeenCalled());
			expect(screen.getByTestId("project-screen")).toHaveAttribute("data-bell-count", "0");
		});

		it("closes the launch dialog without answering", async () => {
			await renderApp();

			await act(async () => {
				window.dispatchEvent(new CustomEvent("rpc:agentLaunchRequested", {
					detail: {
						requestId: "launch-elsewhere",
						taskId: "t1",
						projectId: "p1",
						taskTitle: "Peer task",
						targetStatus: "in-progress",
						scratch: false,
						requesterSeq: 42,
						requesterTitle: "Asking task",
						subject: { seqLabel: "7", projectName: "Alpha", overview: "Waiting to start." },
					},
				}));
			});
			expect(screen.getByRole("dialog", { name: /Peer task|Start/i })).toBeInTheDocument();

			await act(async () => {
				window.dispatchEvent(new CustomEvent("rpc:agentRequestResolved", {
					detail: { requestId: "launch-elsewhere", kind: "launch", taskId: "t1", projectId: "p1" },
				}));
			});

			expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
			expect(api.request.respondToAgentLaunchRequest).not.toHaveBeenCalled();
		});
	});

	// The route context reaches two places: this window's tab title, and the host,
	// which turns it into the native window title — the only way to tell several
	// windows apart in Mission Control.
	describe("window title", () => {
		// App captures whatever document.title holds at mount as the base title, so
		// a previous test's title would otherwise become this one's suffix.
		beforeEach(() => {
			document.title = "dev-3.0";
		});

		it("reports the project name on a board route, and no context on the dashboard", async () => {
			vi.mocked(api.request.getProjects).mockResolvedValue([
				{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
			]);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1" }),
			});

			await renderApp();

			expect(document.title).toBe("Alpha · dev-3.0");
			expect(api.request.setWindowTitleContext).toHaveBeenLastCalledWith({ context: "Alpha" });

			await userEvent.keyboard("{Escape}");
			expect(screen.getByTestId("dashboard-screen")).toBeInTheDocument();
			await waitFor(() => expect(document.title).toBe("dev-3.0"));
			expect(api.request.setWindowTitleContext).toHaveBeenLastCalledWith({ context: null });
		});
	});
});

describe("App navigation palettes are mutually exclusive", () => {
	beforeEach(() => {
		(window as Window & { __electrobunWebviewId?: number }).__electrobunWebviewId = 1;
		rpcTransport.isElectrobun = true;
		fakePlatform("mac");
		vi.clearAllMocks();
		vi.mocked(api.request.checkSystemRequirements).mockResolvedValue([]);
		vi.mocked(api.request.getProjects).mockResolvedValue([]);
		vi.mocked(api.request.getLastRoute).mockResolvedValue({ route: null });
		vi.mocked(api.request.listTmuxSessions).mockResolvedValue([]);
		vi.mocked(api.request.getAllProjectTasks).mockResolvedValue([]);
	});

	afterEach(() => {
		Object.defineProperty(globalThis, "navigator", { value: realNavigator, writable: true, configurable: true });
	});

	const goToProject = () => userEvent.keyboard("{Meta>}{Shift>}k{/Shift}{/Meta}");
	const commandPalette = () => userEvent.keyboard("{Meta>}{Shift>}p{/Shift}{/Meta}");
	const openPalettes = () =>
		["go-to-palette", "command-palette", "coordinator-finder"].filter((id) => screen.queryByTestId(id));
	const paletteInput = (testId: string) => within(screen.getByTestId(testId)).getByRole("textbox");

	it("⇧⌘P replaces an open Go to Project palette instead of stacking on it", async () => {
		await renderApp();
		await goToProject();
		expect(openPalettes()).toEqual(["go-to-palette"]);

		await commandPalette();
		expect(openPalettes()).toEqual(["command-palette"]);
		expect(document.activeElement).toBe(paletteInput("command-palette"));
	});

	it("⇧⌘K replaces an open command palette", async () => {
		await renderApp();
		await commandPalette();
		await goToProject();
		expect(openPalettes()).toEqual(["go-to-palette"]);
		expect(document.activeElement).toBe(paletteInput("go-to-palette"));
	});

	it("pressing the same palette shortcut again still closes it", async () => {
		await renderApp();
		await goToProject();
		await goToProject();
		expect(openPalettes()).toEqual([]);
		await commandPalette();
		await commandPalette();
		expect(openPalettes()).toEqual([]);
	});

	it("a menu-opened Find coordinator replaces the open palette", async () => {
		await renderApp();
		await goToProject();
		act(() => {
			window.dispatchEvent(new CustomEvent("menu:open-coordinator-finder"));
		});
		expect(openPalettes()).toEqual(["coordinator-finder"]);
	});

	it("typing after a switch reaches the new palette, and one Escape closes everything and restores focus", async () => {
		await renderApp();
		const trigger = document.createElement("button");
		document.body.appendChild(trigger);
		trigger.focus();

		await goToProject();
		await commandPalette();
		await userEvent.keyboard("theme");
		expect(paletteInput("command-palette")).toHaveValue("theme");

		await userEvent.keyboard("{Escape}");
		expect(openPalettes()).toEqual([]);
		expect(document.activeElement).toBe(trigger);
		trigger.remove();
	});
});

describe("Browser-mode Safari top band", () => {
	const originalScreenWidth = window.screen.width;

	function setScreenWidth(width: number) {
		Object.defineProperty(window.screen, "width", { value: width, configurable: true, writable: true });
	}

	async function renderAppWithMobile() {
		render(
			<I18nProvider>
				<MobileProvider>
					<App />
				</MobileProvider>
			</I18nProvider>,
		);
		await waitFor(() => expect(screen.queryByTestId("dashboard-screen") || screen.queryByTestId("project-screen")).toBeInTheDocument());
		await act(async () => {
			await Promise.resolve();
		});
	}

	// The status-bar spacer is the aria-hidden sibling rendered right before the top chrome.
	function hasStatusBarSpacerBefore(chrome: Element) {
		return chrome.previousElementSibling?.getAttribute("aria-hidden") === "true";
	}

	beforeEach(() => {
		(window as Window & { __electrobunWebviewId?: number }).__electrobunWebviewId = 1;
		rpcTransport.isElectrobun = true;
		fakePlatform("mac");
		setScreenWidth(1440);
		vi.clearAllMocks();
		vi.mocked(api.request.checkSystemRequirements).mockResolvedValue([]);
		vi.mocked(api.request.getProjects).mockResolvedValue([]);
		vi.mocked(api.request.getLastRoute).mockResolvedValue({ route: null });
		vi.mocked(api.request.listTmuxSessions).mockResolvedValue([]);
		vi.mocked(api.request.getAllProjectTasks).mockResolvedValue([]);
	});

	afterEach(() => {
		rpcTransport.isElectrobun = true;
		setScreenWidth(originalScreenWidth);
		Object.defineProperty(globalThis, "navigator", { value: realNavigator, writable: true, configurable: true });
	});

	it("makes a mobile browser header a sticky full-width opaque bg-base band without glass-header", async () => {
		rpcTransport.isElectrobun = false;
		setScreenWidth(390);
		await renderAppWithMobile();

		const header = screen.getByRole("banner", { name: "Application header" });
		expect(header).toHaveClass("sticky", "top-0", "w-full", "bg-base", "pt-[env(safe-area-inset-top,0px)]");
		expect(header.querySelector(".glass-header")).toBeNull();
		expect(hasStatusBarSpacerBefore(header)).toBe(false);
	});

	it("wraps the mobile browser immersive chrome in the same opaque band", async () => {
		rpcTransport.isElectrobun = false;
		setScreenWidth(390);
		vi.mocked(api.request.getProjects).mockResolvedValue([
			{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
		]);
		vi.mocked(api.request.getLastRoute).mockResolvedValue({
			route: JSON.stringify({ screen: "project", projectId: "p1", activeTaskId: "t1" }),
		});
		await renderAppWithMobile();

		await userEvent.keyboard("{Meta>}{Shift>}F{/Shift}{/Meta}");
		const chrome = screen.getByTestId("terminal-immersive-chrome");
		expect(chrome).toHaveClass("bg-base");
		expect(chrome).not.toHaveClass("bg-raised");
		expect(chrome.parentElement).toHaveClass("sticky", "top-0", "bg-base", "pt-[env(safe-area-inset-top,0px)]");
		expect(hasStatusBarSpacerBefore(chrome.parentElement!)).toBe(false);
	});

	it("keeps glass-header and a static header for a desktop browser remote session", async () => {
		rpcTransport.isElectrobun = false;
		setScreenWidth(1440);
		await renderAppWithMobile();

		const header = screen.getByRole("banner", { name: "Application header" });
		expect(header).not.toHaveClass("sticky", "pt-[env(safe-area-inset-top,0px)]");
		expect(header.querySelector(".glass-header")).not.toBeNull();
		// A wide browser can still have a top inset (an iPad home-screen app), so the spacer stays.
		expect(hasStatusBarSpacerBefore(header)).toBe(true);
	});

	it("keeps the desktop Electrobun header static with glass-header", async () => {
		rpcTransport.isElectrobun = true;
		setScreenWidth(390);
		await renderAppWithMobile();

		const header = screen.getByRole("banner", { name: "Application header" });
		expect(header).not.toHaveClass("sticky", "pt-[env(safe-area-inset-top,0px)]");
		expect(header.querySelector(".glass-header")).not.toBeNull();
	});
});

describe("App launch requests for a dev3 variant", () => {
	const project = { id: "proj-h", name: "P", path: "/p" } as never;
	const harnessTask = { id: "h-1", seq: 4, projectId: "proj-h", title: "H", status: "todo", agentId: "builtin-dev3" } as never;

	beforeEach(() => {
		(window as Window & { __electrobunWebviewId?: number }).__electrobunWebviewId = 1;
		rpcTransport.isElectrobun = true;
		vi.clearAllMocks();
		vi.mocked(api.request.checkSystemRequirements).mockResolvedValue([]);
		vi.mocked(api.request.getProjects).mockResolvedValue([]);
		vi.mocked(api.request.getLastRoute).mockResolvedValue({ route: null });
		vi.mocked(api.request.listTmuxSessions).mockResolvedValue([]);
	});

	it("opens the launch dialog like any task: dev3 is one more harness in it", async () => {
		await renderApp();
		act(() => {
			window.dispatchEvent(new CustomEvent(LAUNCH_REQUESTED_EVENT, {
				detail: { task: harnessTask, project, targetStatus: "in-progress" } satisfies Partial<LaunchRequestedDetail>,
			}));
		});
		await waitFor(() => expect(document.getElementById("launch-variants-title")).not.toBeNull());
	});
});

/** Renders the hook's verdict for one board, the class every id-keyed mask uses. */
function MaskProbe({ id }: { id: string }) {
	return <span data-testid="mask-probe" className={useProjectPrivacy().maskClass(id)} />;
}

describe("App publishes the sensitive project ids", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(api.request.checkSystemRequirements).mockResolvedValue([]);
		vi.mocked(api.request.getLastRoute).mockResolvedValue({ route: null });
		vi.mocked(api.request.listTmuxSessions).mockResolvedValue([]);
		setStreamerMode(true);
	});
	afterEach(() => setStreamerMode(false));

	it("keeps every board masked when the initial load and the dashboard refresh both fail", async () => {
		vi.mocked(api.request.getProjects).mockRejectedValue(new Error("offline"));
		await renderApp();
		await waitFor(() => expect(api.request.getProjects).toHaveBeenCalledTimes(2));
		await act(async () => {});
		expect(isProjectMaskedForDisplay("p-open")).toBe(true);
		render(<MaskProbe id="p-open" />);
		expect(screen.getByTestId("mask-probe").className).toContain("streamer-private");
	});

	it("unmasks public boards when the dashboard refresh succeeds after a failed load", async () => {
		vi.mocked(api.request.getProjects)
			.mockRejectedValueOnce(new Error("offline"))
			.mockResolvedValue([
				{ id: "p-secret", name: "Secret", path: "/s", sensitive: true } as Project,
				{ id: "p-open", name: "Open", path: "/o" } as Project,
			]);
		render(
			<I18nProvider>
				<MaskProbe id="p-open" />
				<MaskProbe id="p-secret" />
				<App />
			</I18nProvider>,
		);
		const [open, secret] = screen.getAllByTestId("mask-probe");
		// Mounted before any list arrives, so the hook starts fail-closed.
		expect(open.className).toContain("streamer-private");
		await waitFor(() => expect(open.className).toBe(""));
		expect(secret.className).toContain("streamer-private");
	});
});
