import { act, render, screen, waitFor } from "@testing-library/react";
import { startAutoClock } from "../../../test-auto-clock";
import { plainTaskLinks } from "../components/TaskSeqLink";
import userEvent from "@testing-library/user-event";
import { UNSOLICITED_DIALOG_IDLE_MS, agentRequestsHeldForInput, holdUnsolicitedDialogsForViewer, resetUnsolicitedDialogTurn } from "../unsolicited-dialog-turn";
import App from "../App";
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
			checkGhAvailable: vi.fn().mockResolvedValue({ available: true, notInstalled: false, needed: true }),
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
			getQuitWork: vi.fn().mockResolvedValue({ chats: [], starts: [], terminalAgents: 0, commands: [], services: [] }),
			getRestartWait: vi.fn().mockResolvedValue({ phase: "idle", working: 0, chats: [], other: 0, paused: [], turnsWait: false, automatic: false, forCommands: false, gaveWay: null, typing: false, drafts: 0, source: null, since: null, failure: null }),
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
			holdAgentLaunchAutoApprove: vi.fn().mockResolvedValue(undefined),
			checkAgentAvailability: vi.fn().mockResolvedValue([]),
			getMesh: vi.fn().mockResolvedValue(null),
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
				serverStatus: { running: true, port: 51473, failure: null, localNetwork: "on" },
			}),
			stopTunnel: vi.fn().mockResolvedValue(undefined),
			readArtifactContent: vi.fn().mockResolvedValue({ html: "<p>artifact</p>", assets: [] }),
		},
	},
}));

vi.mock("../analytics", () => ({
	trackPageView: vi.fn(),
	trackEvent: vi.fn(),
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
import { _resetMixedOrderStore } from "../mixed-order-store";
import { confirm } from "../confirm";
import { offerCompletion, registerCompletionStrip } from "../completion-offers";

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
import { setStreamerMode } from "../streamer-mode";
import { isProjectMaskedForDisplay, useProjectPrivacy } from "../sensitive-projects";
import { setAgentTrafficEnabledForTests, syncAgentTrafficFromGlobalSettings } from "../agent-traffic-flag";
import { OPEN_AGENT_TRAFFIC_LOG_EVENT } from "../agent-traffic-events";
import { RPC_STATUS_EVENT } from "../diagnostics";
import { installTaskPanelBuiltins } from "../task-panels/__tests__/install-builtins";
import { resetArtifactViewerForTests } from "../task-panels/artifact-panel";
import { TASK_CLOSED_EVENT } from "../utils/moveTaskToStatus";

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

		it("waits for the working chats by default, and quits at once only on request", async () => {
			vi.mocked(api.request.getQuitWork).mockResolvedValue({ chats: [{ projectId: "p", taskId: "t", chatId: null, subagents: 1 }], starts: [], terminalAgents: 2, commands: [], services: [] });
			await renderApp();
			requestQuitDialog();
			await userEvent.click(await screen.findByRole("button", { name: "Quit When Steps Finish" }));
			expect(api.request.quitApp).toHaveBeenLastCalledWith({ wait: true });
			expect(screen.queryByTestId("quit-dialog")).not.toBeInTheDocument();
			requestQuitDialog();
			await userEvent.keyboard("{Escape}");
			expect(screen.queryByTestId("quit-dialog")).not.toBeInTheDocument();
			expect(api.request.quitApp).toHaveBeenCalledTimes(1);
			requestQuitDialog();
			await screen.findByRole("button", { name: "Quit When Steps Finish" });
			await userEvent.click(screen.getByRole("button", { name: "Quit Now" }));
			expect(api.request.quitApp).toHaveBeenLastCalledWith({ wait: false, cutCommands: [] });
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
	});

	describe("unsolicited dialogs and the full-screen image viewer", () => {
		const oneProject = [
			{ id: "p1", name: "Alpha", path: "/a", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" },
		];
		const launchDialog = () => screen.queryByRole("dialog", { name: /Peer task|Start/i });

		beforeEach(() => {
			vi.mocked(api.request.getProjects).mockResolvedValue(oneProject);
			vi.mocked(api.request.getLastRoute).mockResolvedValue({
				route: JSON.stringify({ screen: "project", projectId: "p1", activeTaskId: "t-img" }),
			});
		});

		async function requestLaunch(requestId = "launch-under-viewer") {
			await act(async () => {
				window.dispatchEvent(new CustomEvent("rpc:agentLaunchRequested", {
					detail: {
						requestId,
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

		it("opens a second queued launch no later than 9 minutes after it arrived, under a held Option, though the first was answered late", async () => {
			vi.useFakeTimers({ shouldAdvanceTime: true });
			try {
				resetUnsolicitedDialogTurn(UNSOLICITED_DIALOG_IDLE_MS);
				await renderApp();
				await requestLaunch("launch-first");
				await requestLaunch("launch-second");
				expect(launchDialog()).toBeInTheDocument();
				expect(api.request.markAgentRequestShown).toHaveBeenCalledTimes(1);

				await act(async () => { await vi.advanceTimersByTimeAsync(8.5 * 60_000); });
				act(() => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Alt", code: "AltLeft", altKey: true, bubbles: true })); });
				await userEvent.click(screen.getByRole("button", { name: "Decline" }), { advanceTimers: vi.advanceTimersByTime });
				expect(launchDialog()).toBeNull();
				expect(agentRequestsHeldForInput()).toEqual(["launch-second"]);

				await act(async () => { await vi.advanceTimersByTimeAsync(0.4 * 60_000); });
				expect(launchDialog()).toBeNull();
				await act(async () => { await vi.advanceTimersByTimeAsync(0.2 * 60_000); });
				expect(launchDialog()).toBeInTheDocument();
				expect(vi.mocked(api.request.markAgentRequestShown).mock.calls.map(([arg]) => arg)).toEqual([{ requestId: "launch-first" }, { requestId: "launch-second" }]);
			} finally {
				vi.useRealTimers();
			}
		});
	});

	describe("CLI shared-artifact updates", () => {
		// The viewer is the task dock's built-in artifact panel.
		beforeEach(installTaskPanelBuiltins);
		afterEach(resetArtifactViewerForTests);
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
	});

	describe("QR modal consumed state", () => {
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
				serverStatus: { running: true, port: 51473, failure: null, localNetwork: "on" },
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

		it("shows auth failed screen when rpc:authFailed fires", async () => {
			await renderApp();
			window.dispatchEvent(new CustomEvent("rpc:authFailed", { detail: { status: 401 } }));
			await waitFor(() => {
				expect(screen.getByText("Session Expired")).toBeInTheDocument();
			});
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
});
