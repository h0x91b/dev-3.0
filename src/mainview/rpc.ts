import { Electroview } from "electrobun/view";
import type { AppRPCSchema, ProjectPtyAttach } from "../shared/types";
import { adjustZoom, applyZoom, ZOOM_STEP, DEFAULT_ZOOM } from "./zoom";
import { createWatchdogState, decidePingOutcome, shouldAllowReload } from "./rpc-watchdog";
import { recordDiagnostic, RPC_STATUS_EVENT, type RpcConnectionState } from "./diagnostics";
import { createRemoteSession, type AccessCodeOutcome, type RemoteSessionState, type SocketLike } from "./remote-session";
import { readCodeFromFragment, stripCodeFromFragment } from "../shared/remote-sign-in-link";
import { debugLog } from "./debug-log";
import { createBridgeSendGate } from "./bridge-send-gate";
import { UPLOAD_ROUTE } from "../shared/uploads";
import { reloadPage } from "./tab-close-guard";
import { RPC_GZIP_PARAM } from "../shared/remote-rpc-wire";
import { AnswerLostError } from "./rpc-answer-lost";
import { createPacketReader } from "./rpc-packet-reader";

// ── Transport connection state ──────────────────────────────────────
// Surfaced to the bootstrap screen so a stuck "Loading…" can tell the user
// WHERE it is stuck (connecting / authenticating / reconnecting) instead of
// spinning silently. Desktop (Electrobun) uses a local socket, so it seeds as
// "connected"; the browser remote transport drives the real transitions.
let rpcConnectionState: RpcConnectionState = "connected";
// Set by whichever transport initializes — lets `reconnectRpc()` do a soft
// recovery (re-open socket) before the user has to hard-reload the page.
let reconnectImpl: (() => void) | null = null;

// Wired by the browser transport only: the sign-in screen's access-code form.
// The desktop bridge has no auth, so it stays null and the form never renders.
let submitAccessCodeImpl: ((code: string) => Promise<AccessCodeOutcome>) | null = null;

/**
 * Trade the owner's permanent access code for a session cookie and reconnect.
 * Returns "unsupported" on the desktop bridge, where there is nothing to sign
 * into. A "rejected" answer is not terminal — the code is multi-use, so the
 * user simply types it again.
 */
export async function submitRemoteAccessCode(code: string): Promise<AccessCodeOutcome | "unsupported"> {
	if (!submitAccessCodeImpl) return "unsupported";
	return submitAccessCodeImpl(code);
}

/**
 * One timed round trip of the cheapest request there is, through the transport
 * every other request already uses. Wired by the browser transport only: the
 * desktop bridge is a loopback socket where the number would be noise, and the
 * connection-quality readout it feeds is remote-only anyway.
 *
 * `serverMs` is the host-side span the server stamps on the response envelope —
 * the part of the wait that is ours rather than the network's.
 */
export type RoundTripProbe = () => Promise<{ rttMs: number; serverMs: number | null }>;

let roundTripImpl: RoundTripProbe | null = null;

/** Null on the desktop bridge, which does not measure itself. */
export function getRoundTripProbe(): RoundTripProbe | null {
	return roundTripImpl;
}

function setRpcState(state: RpcConnectionState): void {
	rpcConnectionState = state;
	try {
		window.dispatchEvent(new CustomEvent(RPC_STATUS_EVENT, { detail: { state } }));
	} catch {
		/* no window (tests) — the getter still returns the value */
	}
}

/** Current RPC/WebSocket connection state (see {@link RpcConnectionState}). */
export function getRpcConnectionState(): RpcConnectionState {
	return rpcConnectionState;
}

/**
 * Soft-recover the transport: re-open the socket without a full page reload
 * (browser) or re-init the Electrobun bridge. Falls back to `location.reload()`
 * if no transport reconnect is wired. Used by the bootstrap "Retry" button.
 */
export function reconnectRpc(): void {
	if (reconnectImpl) {
		try {
			reconnectImpl();
			return;
		} catch (err) {
			console.error("[rpc] reconnect failed, falling back to reload", err);
		}
	}
	try {
		reloadPage();
	} catch {
		/* no window (tests) */
	}
}

// Push message handlers — shared between Electrobun and browser transports
const pushMessageHandlers: Record<string, (payload: any) => void> = {
	secretRequested: (payload) => window.dispatchEvent(new CustomEvent("rpc:secretRequested", { detail: payload })),
	secretRequestResolved: (payload) => window.dispatchEvent(new CustomEvent("rpc:secretRequestResolved", { detail: payload })),
	workEventsAvailable: () => window.dispatchEvent(new Event("rpc:workEventsAvailable")),
	taskUpdated: (payload) => window.dispatchEvent(new CustomEvent("rpc:taskUpdated", { detail: payload })),
	harnessBackgroundWork: (payload) => window.dispatchEvent(new CustomEvent("rpc:harnessBackgroundWork", { detail: payload })),
	harnessConversationEvent: (payload) => window.dispatchEvent(new CustomEvent("rpc:harnessConversationEvent", { detail: payload })),
	permissionCardChanged: (payload) => window.dispatchEvent(new CustomEvent("rpc:permissionCardChanged", { detail: payload })),
	messageOfferChanged: (payload) => window.dispatchEvent(new CustomEvent("rpc:messageOfferChanged", { detail: payload })),
	harnessSignInChanged: (payload) => window.dispatchEvent(new CustomEvent("rpc:harnessSignInChanged", { detail: payload })),
	harnessContextBudgetChanged: (payload) => window.dispatchEvent(new CustomEvent("rpc:harnessContextBudgetChanged", { detail: payload })),
	harnessUsageChanged: (payload) => window.dispatchEvent(new CustomEvent("rpc:harnessUsageChanged", { detail: payload })),
	harnessSubagentRolesChanged: (payload) => window.dispatchEvent(new CustomEvent("rpc:harnessSubagentRolesChanged", { detail: payload })),
	harnessSubagentKindsChanged: (payload) => window.dispatchEvent(new CustomEvent("rpc:harnessSubagentKindsChanged", { detail: payload })),
	harnessSubagentKindProposalsChanged: (payload) => window.dispatchEvent(new CustomEvent("rpc:harnessSubagentKindProposalsChanged", { detail: payload })),
	harnessSubagentSetupChanged: (payload) => window.dispatchEvent(new CustomEvent("rpc:harnessSubagentSetupChanged", { detail: payload })),
	awsSignInChanged: (payload) => window.dispatchEvent(new CustomEvent("rpc:awsSignInChanged", { detail: payload })),
	harnessAccountsChanged: (payload) => window.dispatchEvent(new CustomEvent("rpc:harnessAccountsChanged", { detail: payload })),
	autoHibernateSuggestionChanged: (payload) => window.dispatchEvent(new CustomEvent("rpc:autoHibernateSuggestionChanged", { detail: payload })),
	memoryPressureRelief: (payload) => window.dispatchEvent(new CustomEvent("rpc:memoryPressureRelief", { detail: payload })),
	taskAutoHibernated: (payload) => window.dispatchEvent(new CustomEvent("rpc:taskAutoHibernated", { detail: payload })),
	taskRemoved: (payload) => window.dispatchEvent(new CustomEvent("rpc:taskRemoved", { detail: payload })),
	projectUpdated: (payload) => window.dispatchEvent(new CustomEvent("rpc:projectUpdated", { detail: payload })),
	projectAdded: (payload) => window.dispatchEvent(new CustomEvent("rpc:projectAdded", { detail: payload })),
	spacesUpdated: (payload) => window.dispatchEvent(new CustomEvent("rpc:spacesUpdated", { detail: payload })),
	reloadWindow: () => reloadPage(),
	extensionFailuresChanged: (payload) => window.dispatchEvent(new CustomEvent("rpc:extensionFailuresChanged", { detail: payload })),
	epicsUpdated: (payload) => window.dispatchEvent(new CustomEvent("rpc:epicsUpdated", { detail: payload })),
	userProfileUpdated: (payload) => window.dispatchEvent(new CustomEvent("rpc:userProfileUpdated", { detail: payload })),
	meshUpdated: (payload) => window.dispatchEvent(new CustomEvent("rpc:meshUpdated", { detail: payload })),
	userProfileNotice: (payload) => window.dispatchEvent(new CustomEvent("rpc:userProfileNotice", { detail: payload })),
	taskSound: (payload) => window.dispatchEvent(new CustomEvent("rpc:taskSound", { detail: payload })),
	ptyDied: (payload) => window.dispatchEvent(new CustomEvent("rpc:ptyDied", { detail: payload })),
	taskTerminalResumed: (payload) => window.dispatchEvent(new CustomEvent("rpc:taskTerminalResumed", { detail: payload })),
	projectPtyDied: (payload) => window.dispatchEvent(new CustomEvent("rpc:projectPtyDied", { detail: payload })),
	accountLoginChanged: (payload) => window.dispatchEvent(new CustomEvent("rpc:accountLoginChanged", { detail: payload })),
	gitOpCompleted: (payload) => window.dispatchEvent(new CustomEvent("rpc:gitOpCompleted", { detail: payload })),
	branchMerged: (payload) => window.dispatchEvent(new CustomEvent("rpc:branchMerged", { detail: payload })),
	manualCompletionChanged: (payload) => window.dispatchEvent(new CustomEvent("rpc:manualCompletionChanged", { detail: payload })),
	mergePromptResolved: (payload) => window.dispatchEvent(new CustomEvent("rpc:mergePromptResolved", { detail: payload })),
	agentCompletionRequested: (payload) => window.dispatchEvent(new CustomEvent("rpc:agentCompletionRequested", { detail: payload })),
	agentCancellationRequested: (payload) => window.dispatchEvent(new CustomEvent("rpc:agentCancellationRequested", { detail: payload })),
	agentResetRequested: (payload) => window.dispatchEvent(new CustomEvent("rpc:agentResetRequested", { detail: payload })),
	agentLaunchRequested: (payload) => window.dispatchEvent(new CustomEvent("rpc:agentLaunchRequested", { detail: payload })),
	agentRequestResolved: (payload) => window.dispatchEvent(new CustomEvent("rpc:agentRequestResolved", { detail: payload })),
	agentLaunchAutoApproveHeld: (payload) => window.dispatchEvent(new CustomEvent("rpc:agentLaunchAutoApproveHeld", { detail: payload })),
	agentLaunchCountdownChanged: (payload) => window.dispatchEvent(new CustomEvent("rpc:agentLaunchCountdownChanged", { detail: payload })),
	updateAvailable: (payload) => window.dispatchEvent(new CustomEvent("rpc:updateAvailable", { detail: payload })),
	portsUpdated: (payload) => window.dispatchEvent(new CustomEvent("rpc:portsUpdated", { detail: payload })),
	devServerUpdated: (payload) => window.dispatchEvent(new CustomEvent("rpc:devServerUpdated", { detail: payload })),
	exposedPortsChanged: (payload) => window.dispatchEvent(new CustomEvent("rpc:exposedPortsChanged", { detail: payload })),
	remoteAccessStatusChanged: (payload) => window.dispatchEvent(new CustomEvent("rpc:remoteAccessStatusChanged", { detail: payload })),
	resourceUsageUpdated: (payload) => window.dispatchEvent(new CustomEvent("rpc:resourceUsageUpdated", { detail: payload })),
	systemMemoryUpdated: (payload) => window.dispatchEvent(new CustomEvent("rpc:systemMemoryUpdated", { detail: payload })),
	systemLoadUpdated: (payload) => window.dispatchEvent(new CustomEvent("rpc:systemLoadUpdated", { detail: payload })),
	agentRateLimitsUpdated: (payload) => window.dispatchEvent(new CustomEvent("rpc:agentRateLimitsUpdated", { detail: payload })),
	updateDownloadProgress: (payload) => window.dispatchEvent(new CustomEvent("rpc:updateDownloadProgress", { detail: payload })),
	unsentTextChanged: (payload) => window.dispatchEvent(new CustomEvent("rpc:unsentTextChanged", { detail: payload })),
	unsentTextForgotten: (payload) => window.dispatchEvent(new CustomEvent("rpc:unsentTextForgotten", { detail: payload })),
	restartWaitChanged: (payload) => window.dispatchEvent(new CustomEvent("rpc:restartWaitChanged", { detail: payload })),
	cloneProgress: (payload) => window.dispatchEvent(new CustomEvent("rpc:cloneProgress", { detail: payload })),
	columnAgentFailed: (payload) => window.dispatchEvent(new CustomEvent("rpc:columnAgentFailed", { detail: payload })),
	taskPreparationFailed: (payload) => window.dispatchEvent(new CustomEvent("rpc:taskPreparationFailed", { detail: payload })),
	globalSettingsUpdated: (payload) => window.dispatchEvent(new CustomEvent("rpc:globalSettingsUpdated", { detail: payload })),
	agentsUpdated: (payload) => window.dispatchEvent(new CustomEvent("rpc:agentsUpdated", { detail: payload })),
	openDeepLink: (payload) => window.dispatchEvent(new CustomEvent("rpc:openDeepLink", { detail: payload })),
	boardCopyFailed: (payload) => window.dispatchEvent(new CustomEvent("rpc:boardCopyFailed", { detail: payload })),
	staleAgentPath: (payload) => window.dispatchEvent(new CustomEvent("rpc:staleAgentPath", { detail: payload })),
	agentLossNotice: (payload) => window.dispatchEvent(new CustomEvent("rpc:agentLossNotice", { detail: payload })),
	agentsStoreNotice: (payload) => window.dispatchEvent(new CustomEvent("rpc:agentsStoreNotice", { detail: payload })),
	cliToast: (payload) => window.dispatchEvent(new CustomEvent("rpc:cliToast", { detail: payload })),
	agentMessageLogChanged: (payload) => window.dispatchEvent(new CustomEvent("rpc:agentMessageLogChanged", { detail: payload })),
	notificationLogChanged: (payload) => window.dispatchEvent(new CustomEvent("rpc:notificationLogChanged", { detail: payload })),
	agentMessage: (payload) => window.dispatchEvent(new CustomEvent("rpc:agentMessage", { detail: payload })),
	agentClosedTask: (payload) => window.dispatchEvent(new CustomEvent("rpc:agentClosedTask", { detail: payload })),
	cliAttention: (payload) => window.dispatchEvent(new CustomEvent("rpc:cliAttention", { detail: payload })),
	heldAgentMessages: (payload) => window.dispatchEvent(new CustomEvent("rpc:heldAgentMessages", { detail: payload })),
	cliShowImage: (payload) => window.dispatchEvent(new CustomEvent("rpc:cliShowImage", { detail: payload })),
	cliShowArtifact: (payload) => window.dispatchEvent(new CustomEvent("rpc:cliShowArtifact", { detail: payload })),
	liveArtifactChange: (payload) => window.dispatchEvent(new CustomEvent("rpc:liveArtifactChange", { detail: payload })),
	webNotification: (payload) => window.dispatchEvent(new CustomEvent("rpc:webNotification", { detail: payload })),
	taskPrStatus: (payload) => window.dispatchEvent(new CustomEvent("rpc:taskPrStatus", { detail: payload })),
	automationsUpdated: (payload) => window.dispatchEvent(new CustomEvent("rpc:automationsUpdated", { detail: payload })),
	automationRunsMissed: (payload) => window.dispatchEvent(new CustomEvent("rpc:automationRunsMissed", { detail: payload })),
	automationRunBlocked: (payload) => window.dispatchEvent(new CustomEvent("rpc:automationRunBlocked", { detail: payload })),
	openCreateTaskModal: () => window.dispatchEvent(new CustomEvent("rpc:openCreateTaskModal")),
	openAddProjectModal: () => window.dispatchEvent(new CustomEvent("rpc:openAddProjectModal")),
	navigateToSettings: () => window.dispatchEvent(new CustomEvent("rpc:navigateToSettings")),
	navigateToGaugeDemo: () => window.dispatchEvent(new CustomEvent("rpc:navigateToGaugeDemo")),
	navigateToViewportLab: () => window.dispatchEvent(new CustomEvent("rpc:navigateToViewportLab")),
	terminalSoftReset: () => window.dispatchEvent(new CustomEvent("rpc:terminalSoftReset")),
	terminalHardReset: () => window.dispatchEvent(new CustomEvent("rpc:terminalHardReset")),
	zoomIn: () => adjustZoom(ZOOM_STEP),
	zoomOut: () => adjustZoom(-ZOOM_STEP),
	zoomReset: () => applyZoom(DEFAULT_ZOOM),
	osc52Clipboard: (payload) => window.dispatchEvent(new CustomEvent("rpc:osc52Clipboard", { detail: payload })),
	showRemoteAccessQR: (payload) => window.dispatchEvent(new CustomEvent("rpc:showRemoteAccessQR", { detail: payload })),
	qrTokenConsumed: () => window.dispatchEvent(new CustomEvent("rpc:qrTokenConsumed")),
	menuAction: (payload) => window.dispatchEvent(new CustomEvent("rpc:menuAction", { detail: payload })),
	showQuitDialog: () => window.dispatchEvent(new CustomEvent("rpc:showQuitDialog")),
	showAbout: (payload) => window.dispatchEvent(new CustomEvent("rpc:showAbout", { detail: payload })),
	showFeatureFlags: () => window.dispatchEvent(new CustomEvent("rpc:showFeatureFlags")),
	toggleTerminalPerf: () => window.dispatchEvent(new CustomEvent("rpc:toggleTerminalPerf")),
	updateCheckOutcome: (payload) => window.dispatchEvent(new CustomEvent("rpc:updateCheckOutcome", { detail: payload })),
};

/**
 * Detect if we're running inside Electrobun (WKWebView) or a regular browser.
 * Electrobun injects __electrobunWebviewId on the window object.
 */
export const isElectrobun = typeof (window as any).__electrobunWebviewId !== "undefined";


// Add .browser-mode class to <html> when running outside Electrobun.
// Scopes mobile-friendly CSS rules (e.g. font-size: 16px on inputs) to browser only.
if (!isElectrobun) {
	document.documentElement.classList.add("browser-mode");
}

// --- RPC API type (matches what components expect) ---
type BunRequests = AppRPCSchema["bun"]["requests"];
type RequestProxy = {
	[K in keyof BunRequests]: (
		...args: BunRequests[K]["params"] extends void ? [] : [params: BunRequests[K]["params"]]
	) => Promise<BunRequests[K]["response"]>;
};

interface ApiShape {
	request: RequestProxy;
	/** Browser only: sends a file over HTTP, because its socket takes no message over 16 MB. */
	uploadFile?: (projectId: string, file: Blob & { name?: string }) => Promise<{ path: string } | null>;
}

// 6 minutes. Governs every renderer→host request on both transports. It is a
// last-resort "give up" backstop, not the liveness detector — the bridge
// watchdog (4s ping) and the browser socket-close handler catch a dead
// connection in seconds. The one thing that legitimately runs long is a fresh
// clone (cloneAndAddProject): a large repo on a slow network routinely blew
// past the old 2-minute cap, so the whole cap is tripled.
const RPC_TIMEOUT_MS = 360_000;

// Wrap api.request to enrich timeout errors with the method name.
// Electrobun rejects with a generic "RPC request timed out." — no indication
// of which method failed.  This proxy catches that and re-throws with context
// so the unhandled-rejection tracker (analytics.ts) and console show something
// actionable like: 'RPC "getBranchStatus" timed out (360 000 ms)'.
function enrichRequest(rawRequest: RequestProxy): RequestProxy {
	return new Proxy(rawRequest, {
		get(target: RequestProxy, prop: string | symbol, receiver: unknown) {
			const value = Reflect.get(target, prop, receiver);
			if (typeof value !== "function") return value;
			return (...args: unknown[]) => {
				const promise = (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
				return promise.catch((err: unknown) => {
					const msg = err instanceof Error ? err.message : String(err);
					if (/timed?\s*out/i.test(msg)) {
						const timedOut = `RPC "${String(prop)}" timed out (${RPC_TIMEOUT_MS} ms)`;
						// Electrobun's own words: any other timeout is the host's answer.
						throw msg === "RPC request timed out." ? new AnswerLostError(timedOut) : new Error(timedOut);
					}
					throw err;
				});
			};
		},
	});
}

/**
 * A board is mostly history, and a whole large one holds the app's main thread for longer than a frame to pack, so
 * finished tasks come as cards and `useWholeTask` loads one on demand.
 */
const askForCards = (params: BunRequests["getTasks"]["params"]) => ({ finishedTasks: "card" as const, ...params });

// ── Electrobun transport ────────────────────────────────────────────
// Only executed inside WKWebView where electrobun/view is the real module.
// In browser mode, the import resolves to a stub (via Vite alias) but this
// function is never called.
// Liveness-probe timing for the bridge watchdog. The ping races a short timeout
// (independent of RPC_TIMEOUT_MS) so a jammed socket is detected in seconds, not
// the full request timeout.
const PING_TIMEOUT_MS = 4_000;
const PING_INTERVAL_MS = 30_000;
const RELOAD_MIN_GAP_MS = 30_000;
const REINIT_PROBE_DELAY_MS = 1_500;

// Guard against reload loops: if a previous watchdog reload happened very
// recently (same browser session), skip another one and let socket re-init try.
// The gap decision lives in shouldAllowReload (unit-tested); this only handles
// the sessionStorage I/O.
function allowWatchdogReload(now: number): boolean {
	try {
		const KEY = "dev3-rpc-watchdog-last-reload";
		const last = Number(sessionStorage.getItem(KEY) || NaN);
		if (!shouldAllowReload(now, last, RELOAD_MIN_GAP_MS)) return false;
		sessionStorage.setItem(KEY, String(now));
		return true;
	} catch {
		return true;
	}
}

// Watchdog for the desktop transport: the Electrobun localhost socket has no
// reconnect, so after sleep it can die with every request hanging forever. We
// ping on a timer and on wake/focus; on confirmed failure we re-open the socket,
// and as a last resort reload the webview (bun stays alive, so this recovers the
// bridge without a force-quit).
/**
 * Tell the backend the watchdog acted. Deliberately not a general RPC log hook:
 * only these two transitions explain a UI that looked frozen to the user while the
 * backend kept logging normally.
 *
 * Takes the raw request proxy rather than the module-level `api`, which is still in
 * its temporal dead zone while `initElectrobunApi()` is running.
 */
function reportWatchdogAction(rawRequest: RequestProxy, action: "reinit" | "reload"): void {
	try {
		const request = (rawRequest as unknown as {
			logRendererDiagnostic?: (p: unknown) => Promise<void>;
		}).logRendererDiagnostic?.({
			level: "warn",
			tag: "rpc-watchdog",
			message: `bridge recovery: ${action}`,
			extra: { action },
		});
		if (request && typeof request.catch === "function") {
			request.catch(() => {});
		}
	} catch {
		/* diagnostics only */
	}
}

function startBridgeWatchdog(electroview: Electroview<any>, rawRequest: RequestProxy): void {
	const state = createWatchdogState();
	let inFlight = false;

	async function pingOnce(): Promise<boolean> {
		let timeoutId: ReturnType<typeof setTimeout> | undefined;
		try {
			await Promise.race([
				(rawRequest as any).ping(),
				new Promise((_, reject) => {
					timeoutId = setTimeout(() => reject(new Error("ping timeout")), PING_TIMEOUT_MS);
				}),
			]);
			return true;
		} catch {
			return false;
		} finally {
			// Clear the race timer regardless of which leg won, so a successful
			// ping doesn't leave a dangling timeout every interval.
			if (timeoutId) clearTimeout(timeoutId);
		}
	}

	async function check(): Promise<void> {
		if (inFlight) return;
		// Only probe while the window is visible — no point pinging (or recovering)
		// a backgrounded app, and it avoids racing the OS as it suspends/resumes.
		if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
		inFlight = true;
		try {
			const ok = await pingOnce();
			const action = decidePingOutcome(state, ok, Date.now());
			if (action === "reinit") {
				console.warn("[rpc-watchdog] bridge unresponsive — re-opening Electrobun socket");
				try {
					// Close the stale socket first — initSocketToBun() opens a fresh
					// WebSocket and reassigns bunSocket without closing the old one,
					// which would leak a socket on every re-init.
					electroview.bunSocket?.close();
					electroview.initSocketToBun();
					// Report it AFTER the socket is back, which is the only moment this
					// can reach the backend at all. Without it a dead-then-revived bridge
					// leaves no trace on the side that keeps the logs, and a frozen UI is
					// indistinguishable from an idle one (seq 1407).
					reportWatchdogAction(rawRequest, "reinit");
					// Probe again soon instead of on the next 30s tick: the replay of
					// pending approval dialogs waits for that first live ping.
					setTimeout(() => void check(), REINIT_PROBE_DELAY_MS);
				} catch (err) {
					console.error("[rpc-watchdog] socket re-init failed", err);
				}
			} else if (action === "recovered") {
				// The old socket took every push sent while it was dead with it. Announce
				// the reconnect so pending approval requests are replayed (h0x91b/dev-3.0#1669).
				setRpcState("connected");
			} else if (action === "reload") {
				console.warn("[rpc-watchdog] bridge still dead after re-init — reloading webview");
				recordDiagnostic({
					kind: "rpc",
					level: "error",
					message: "Bridge unresponsive — reloading the app",
					source: "rpc-watchdog",
				});
				// Best effort: the bridge is dead, so this may not land — but if the
				// re-init above revived it briefly, it is the record of why we reloaded.
				reportWatchdogAction(rawRequest, "reload");
				if (allowWatchdogReload(Date.now())) reloadPage();
			}
		} finally {
			inFlight = false;
		}
	}

	setInterval(() => void check(), PING_INTERVAL_MS);
	if (typeof document !== "undefined") {
		document.addEventListener("visibilitychange", () => {
			if (document.visibilityState === "visible") void check();
		});
	}
	window.addEventListener("focus", () => void check());
}

// Long enough for a cold start to open its socket; short enough that a webview
// with no socket at all still gets its requests out through the native bridge.
const BRIDGE_SOCKET_WAIT_MS = 5_000;

type BridgeInternals = {
	bunSocket?: WebSocket;
	initSocketToBun: () => void;
	bunBridge: (message: string) => unknown;
};

/** Route every pre-socket message through the socket once it opens (see bridge-send-gate.ts). */
function holdMessagesUntilBridgeSocketOpens(electroview: Electroview<any>): void {
	const bridge = electroview as unknown as BridgeInternals;
	const originalSend = bridge.bunBridge.bind(electroview);
	const gate = createBridgeSendGate({
		isSocketOpen: () => bridge.bunSocket?.readyState === WebSocket.OPEN,
		isSocketPending: () => bridge.bunSocket?.readyState === WebSocket.CONNECTING,
		send: (message) => void originalSend(message),
		fallbackMs: BRIDGE_SOCKET_WAIT_MS,
		onFallback: (held) => console.warn(`[rpc] bridge socket did not open in ${BRIDGE_SOCKET_WAIT_MS} ms — sending ${held} message(s) through the native bridge`),
	});
	const watchSocket = () => bridge.bunSocket?.addEventListener?.("open", () => gate.socketOpened());
	watchSocket();
	const originalInitSocket = bridge.initSocketToBun.bind(electroview);
	bridge.initSocketToBun = () => {
		originalInitSocket();
		watchSocket();
	};
	bridge.bunBridge = (message: string) => gate.send(message);
}

function initElectrobunApi(): ApiShape {
	const rpc = Electroview.defineRPC<AppRPCSchema>({
		maxRequestTime: RPC_TIMEOUT_MS,
		handlers: {
			requests: {},
			messages: pushMessageHandlers as any,
		},
	});

	const electroview = new Electroview({ rpc });
	holdMessagesUntilBridgeSocketOpens(electroview);
	const rawApi = electroview.rpc!;
	startBridgeWatchdog(electroview, rawApi.request as any);
	// Desktop socket is local — seed "connected" and wire a soft reconnect so the
	// bootstrap "Retry" re-opens the bridge without a full reload.
	setRpcState("connected");
	reconnectImpl = () => {
		try {
			electroview.bunSocket?.close();
		} catch {
			/* already closed */
		}
		electroview.initSocketToBun();
	};
	const request = enrichRequest(rawApi.request as any);
	const getTasks = (params: BunRequests["getTasks"]["params"]) => (request as unknown as ApiShape["request"]).getTasks(askForCards(params));
	return {
		...rawApi,
		request: new Proxy(request, { get: (target, prop, receiver) => (prop === "getTasks" ? getTasks : Reflect.get(target, prop, receiver)) }),
	} as any;
}

// ── Browser WebSocket transport ─────────────────────────────────────
// Used when running in Chrome/Safari (remote access server or Vite dev).
// Session auth rides an HttpOnly cookie set by POST /auth/exchange (decision
// 133): this code never sees the credential — it just sends same-origin
// requests. All session/reconnect DECISIONS live in the remote-session state
// machine (unit-tested); this function is the thin browser wiring around it.
function initBrowserApi(): ApiShape {
	const FALLBACK_RPC_PORT = (globalThis as any).__DEV3_BROWSER_RPC_PORT || 19191;
	const wsProtocol = window.location.protocol === "https:" ? "wss:" : "ws:";
	const isViteDevServer = window.location.port === "5173";

	// Pre-cookie versions persisted the session token in localStorage — purge
	// the stale credential from upgraded devices.
	try { localStorage.removeItem("dev3-remote-session"); } catch { /* storage blocked */ }

	function dispatchAuthFailed(detail: Record<string, unknown>): void {
		setRpcState("auth-failed");
		recordDiagnostic({
			kind: "rpc",
			level: "error",
			message: "Remote authentication failed — scan a fresh QR code",
			detail: JSON.stringify(detail),
			source: "auth",
		});
		window.dispatchEvent(new CustomEvent("rpc:authFailed", { detail }));
	}

	// Lift both credentials off the URL and clean the address bar in one pass:
	// the one-time QR token from the query, the permanent access code from the
	// fragment of a bookmarked sign-in link. Everything else survives (e.g.
	// ?streamer=on, read later by initStreamerMode) — only credentials go.
	//
	// Stripping the fragment matters more than stripping the query: the code is
	// permanent, so leaving it in the address bar would put it in every
	// screenshot of this tab and in whatever the user copies out of it next.
	const urlParams = new URLSearchParams(window.location.search);
	const qrToken = urlParams.get("token") || "";
	const linkCode = readCodeFromFragment(window.location.hash);
	debugLog("rpc", "[browser-rpc] init", { isViteDevServer, hasQrToken: !!qrToken, hasLinkCode: !!linkCode, protocol: wsProtocol });
	if (qrToken || linkCode) {
		urlParams.delete("token");
		const query = urlParams.toString();
		const fragment = stripCodeFromFragment(window.location.hash);
		window.history.replaceState(
			{},
			"",
			`${window.location.pathname}${query ? `?${query}` : ""}${fragment ? `#${fragment}` : ""}`,
		);
	}

	function buildWsUrl(path: string, extraParams?: string): string {
		if (isViteDevServer) {
			return `ws://localhost:${FALLBACK_RPC_PORT}${path}`;
		}
		return `${wsProtocol}//${window.location.host}${path}${extraParams ? `?${extraParams}` : ""}`;
	}

	let activeSocket: SocketLike | null = null;
	let requestId = 0;
	let wasHidden = document.visibilityState === "hidden";
	const pending = new Map<number, {
		resolve: (v: any) => void;
		reject: (e: Error) => void;
		packet: string;
		sent: boolean;
		/** Set only by the round-trip probe, which wants the envelope's server span. */
		onServerSpan?: (serverMs: number | null) => void;
	}>();

	function rejectSentRequests(reason: string) {
		const error = new AnswerLostError(reason);
		for (const [id, entry] of pending.entries()) {
			if (!entry.sent) continue;
			pending.delete(id);
			entry.reject(error);
		}
	}

	function flushQueuedRequests(socket: SocketLike): void {
		for (const entry of pending.values()) {
			if (entry.sent) continue;
			socket.send(entry.packet);
			entry.sent = true;
		}
	}

	function handlePacket(text: string): void {
		try {
			const packet = JSON.parse(text);

			if (packet.type === "response") {
				const entry = pending.get(packet.id);
				if (entry) {
					pending.delete(packet.id);
					entry.onServerSpan?.(typeof packet.serverMs === "number" ? packet.serverMs : null);
					if (packet.success) {
						entry.resolve(packet.payload);
					} else {
						entry.reject(new Error(packet.error || "RPC error"));
					}
				}
			} else if (packet.type === "message") {
				const handler = pushMessageHandlers[packet.id];
				if (handler) handler(packet.payload);
			}
		} catch (err) {
			console.error("[browser-rpc] Parse error:", err);
		}
	}

	const readPacket = createPacketReader(handlePacket, (err) => {
		console.error("[browser-rpc] Could not unpack a packet:", err);
		rejectSentRequests(`Could not read the server's answer: ${String(err)}`);
	});

	function mapSessionState(state: RemoteSessionState): RpcConnectionState {
		switch (state) {
			case "authenticating": return "authenticating";
			case "connected": return "connected";
			case "reconnecting": return "reconnecting";
			case "expired": return "auth-failed";
			default: return "connecting";
		}
	}

	const session = createRemoteSession({
		qrToken: qrToken || null,
		accessCode: linkCode,
		authMode: isViteDevServer ? "none" : "cookie",
		// The HttpOnly session cookie rides same-origin requests; be explicit so
		// a future fetch-default change can't silently drop auth.
		fetchFn: (url, init) => fetch(url, { ...init, credentials: "same-origin" }),
		createSocket: () => {
			const socket = new WebSocket(buildWsUrl("/rpc", typeof DecompressionStream === "undefined" ? undefined : `${RPC_GZIP_PARAM}=1`));
			socket.binaryType = "arraybuffer";
			return socket as unknown as SocketLike;
		},
		callbacks: {
			onStateChange: (state) => setRpcState(mapSessionState(state)),
			onSocketOpen: (socket) => {
				debugLog("rpc", "[browser-rpc] WS OPEN");
				activeSocket = socket;
				flushQueuedRequests(socket);
			},
			onMessage: readPacket,
			onSocketClosed: ({ code, reason, hadConnected }) => {
				activeSocket = null;
				console.warn("[browser-rpc] WS CLOSED", { code, reason });
				rejectSentRequests(
					`RPC connection closed (code ${code}${reason ? `: ${reason}` : ""})`,
				);
				recordDiagnostic({
					kind: "rpc",
					level: hadConnected ? "warn" : "error",
					message: `Connection to the server dropped (code ${code})${reason ? `: ${reason}` : ""}`,
					source: "websocket",
				});
			},
			onExpired: (detail) => {
				activeSocket = null;
				// The session detaches the socket before closing it, so no close event
				// reaches onSocketClosed — reject here or these wait out the full timeout.
				rejectSentRequests("RPC session expired");
				console.warn("[browser-rpc] Session expired — scan a fresh QR", detail);
				dispatchAuthFailed(detail);
			},
			onError: (message) => {
				console.error("[browser-rpc] WS ERROR", message);
				recordDiagnostic({ kind: "rpc", level: "error", message, source: "websocket" });
			},
		},
	});

	submitAccessCodeImpl = (code) => session.submitAccessCode(code);

	// Soft reconnect for the bootstrap "Retry": replace the (possibly dead)
	// socket without a full page reload.
	reconnectImpl = () => {
		rejectSentRequests("RPC connection restarted");
		session.kick();
	};

	function reconnectOnResume(event: Event): void {
		if (document.visibilityState === "hidden") {
			wasHidden = true;
			return;
		}
		const returnedFromBackground = wasHidden;
		wasHidden = false;
		// `pageshow` also fires once on a normal first load. Only its persisted
		// (bfcache restore) form is a resume signal; initial auth owns first connect.
		if (event.type === "pageshow" && !(event as PageTransitionEvent).persisted && !returnedFromBackground) return;
		if (session.getState() === "connected" && event.type === "visibilitychange" && !returnedFromBackground) return;
		// A CONNECTING socket created before mobile suspension can remain stuck
		// indefinitely, and an apparently OPEN socket may already be dead underneath.
		// Replace either one after a real background/pageshow/online transition.
		rejectSentRequests("RPC connection replaced after resume");
		session.kick();
	}
	document.addEventListener("visibilitychange", reconnectOnResume);
	window.addEventListener("pageshow", reconnectOnResume);
	window.addEventListener("online", reconnectOnResume);

	session.start();

	function rpcRequest(method: string, params: any, onServerSpan?: (serverMs: number | null) => void): Promise<any> {
		return new Promise((resolve, reject) => {
			const id = ++requestId;
			const timeout = setTimeout(() => {
				pending.delete(id);
				recordDiagnostic({
					kind: "rpc",
					level: "error",
					message: `Request "${method}" timed out (${Math.round(RPC_TIMEOUT_MS / 1000)}s) — the server may be unreachable`,
					source: "rpc",
				});
				const timedOut = `RPC request "${method}" timed out`;
				reject(entry.sent ? new AnswerLostError(timedOut) : new Error(timedOut));
			}, RPC_TIMEOUT_MS);

			const packet = JSON.stringify({ type: "request", id, method, params });
			const entry = {
				resolve: (v: any) => { clearTimeout(timeout); resolve(v); },
				reject: (e: Error) => { clearTimeout(timeout); reject(e); },
				packet,
				sent: false,
				onServerSpan,
			};
			pending.set(id, entry);

			if (activeSocket && activeSocket.readyState === WebSocket.OPEN) {
				activeSocket.send(packet);
				entry.sent = true;
			}
		});
	}

	// A probe on a socket that is not open would time out and be recorded as a
	// loss, which is a claim about the link the transport state already makes
	// better (the connection pill owns that case).
	roundTripImpl = async () => {
		if (!activeSocket || activeSocket.readyState !== WebSocket.OPEN) {
			throw new Error("RPC socket not open");
		}
		let serverMs: number | null = null;
		const startedAt = performance.now();
		await rpcRequest("ping", undefined, (span) => { serverMs = span; });
		return { rttMs: Math.round((performance.now() - startedAt) * 10) / 10, serverMs };
	};

	async function uploadFile(projectId: string, file: Blob & { name?: string }): Promise<{ path: string } | null> {
		const query = new URLSearchParams({ project: projectId, ...(file.name ? { name: file.name } : {}) });
		const response = await fetch(`${UPLOAD_ROUTE}?${query}`, {
			method: "POST", body: file, credentials: "same-origin", headers: { "Content-Type": file.type || "application/octet-stream" },
		});
		const answer = await response.json().catch(() => null) as { path?: string | null; error?: string } | null;
		if (!response.ok || !answer) throw new Error(answer?.error ?? `HTTP ${response.status}`);
		return answer.path ? { path: answer.path } : null;
	}

	// ── Browser-side overrides for native-only methods ──────────────
	const browserOverrides: Record<string, (params: any) => Promise<any>> = {
		getTasks: (params: BunRequests["getTasks"]["params"]) => rpcRequest("getTasks", askForCards(params)),

		uploadImageBase64: ({ projectId, base64, filename, mimeType }: BunRequests["uploadImageBase64"]["params"]) =>
			uploadFile(projectId, new File([Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))], filename ?? "", { type: mimeType })),

		async pasteClipboardImage(params: { projectId: string }): Promise<{ path: string } | null> {
			try {
				const items = await navigator.clipboard.read();
				for (const item of items) {
					const imageType = item.types.find(t => t.startsWith("image/"));
					if (imageType) {
						const blob = await item.getType(imageType);
						return uploadFile(params.projectId, blob);
					}
				}
				return null;
			} catch (err) {
				console.warn("[browser-rpc] Clipboard read failed:", err);
				return null;
			}
		},

		// PTY WebSocket URLs carry no credential: the /pty upgrade authenticates
		// via the same HttpOnly session cookie as /rpc, which the browser
		// attaches to the same-origin upgrade request automatically.
		async getPtyUrl(params: { taskId: string; resume?: boolean }) {
			const result = await rpcRequest("getPtyUrl", params);
			// A recovery offer or an ended session passes through; only a URL is rebuilt for this transport.
			if (result && typeof result === "object" && ("recoverable" in result || "ended" in result)) {
				return result;
			}
			// Otherwise build our own WS URL for the browser transport
			return { url: `${wsProtocol}//${window.location.host}/pty?session=${params.taskId}` };
		},

		async getProjectPtyUrl(params: { projectId: string }): Promise<ProjectPtyAttach> {
			// Server-side: ensure the tmux session exists.
			// We discard the URL it returns: it names the host's own loopback PTY
			// server, which this device cannot reach and must not. Build the
			// proxied `/pty` URL relative to window.location.
			const { created } = await rpcRequest("getProjectPtyUrl", params);
			return { url: `${wsProtocol}//${window.location.host}/pty?session=project-${params.projectId}`, created };
		},

		async getPanePtyUrl(params: { taskId: string; paneId: string }): Promise<{ url: string } | { gone: true }> {
			const result = await rpcRequest("getPanePtyUrl", params);
			if ("gone" in result) return result;
			// Same reason as above. Only the host knows the pane's session key, so keep that.
			const session = new URL(result.url).searchParams.get("session")!;
			return { url: `${wsProtocol}//${window.location.host}/pty?session=${encodeURIComponent(session)}` };
		},

		async getAccountLoginPtyUrl(params: { sessionKey: string }): Promise<string> {
			// Same reason as above: the host's loopback URL means nothing on this device.
			await rpcRequest("getAccountLoginPtyUrl", params);
			return `${wsProtocol}//${window.location.host}/pty?session=${encodeURIComponent(params.sessionKey)}`;
		},

		async resumeTask(params: { taskId: string }): Promise<string> {
			await rpcRequest("resumeTask", params);
			return `${wsProtocol}//${window.location.host}/pty?session=${params.taskId}`;
		},

		async restartTask(params: { taskId: string }): Promise<string> {
			await rpcRequest("restartTask", params);
			return `${wsProtocol}//${window.location.host}/pty?session=${params.taskId}`;
		},

		// The host answers with a loopback URL; a remote tab streams the same clip from its own origin.
		async getSharedMediaUrl(params: { path: string }) {
			const result = await rpcRequest("getSharedMediaUrl", params);
			return result ? { url: result.path, path: result.path } : null;
		},

		async getFileMediaUrl(params: { path: string }) {
			const result = await rpcRequest("getFileMediaUrl", params);
			return { url: result.path, path: result.path };
		},

		async getHarnessMediaUrl(params: { projectId: string; taskId: string; src: string }) {
			const result = await rpcRequest("getHarnessMediaUrl", params);
			return result ? { ...result, url: result.path } : null;
		},

		async hideApp(): Promise<void> {
			// No-op in browser
		},

		async quitApp(): Promise<void> {
			// No-op in browser
		},

		async requestQuit(): Promise<void> {
			// No-op in browser — you don't quit the host app from a remote tab.
		},

		async ackQuitDialog(): Promise<void> {
			// No-op in browser - the quit gate only asks desktop windows.
		},

		async consumePendingQuitDialog(): Promise<boolean> {
			// Never pending in browser — the reopen-to-confirm flow is desktop-only.
			return false;
		},

		async openNewWindow(): Promise<void> {
			// No-op in browser — native desktop windows don't exist in a remote tab.
		},
	};

	// Proxy: api.request.methodName(params) → override or rpcRequest
	const request = new Proxy({} as RequestProxy, {
		get(_target, prop: string) {
			if (browserOverrides[prop]) {
				return browserOverrides[prop];
			}
			return (params: any) => rpcRequest(prop, params);
		},
	});

	return { request, uploadFile };
}

// ── Export ───────────────────────────────────────────────────────────
export const api: ApiShape = isElectrobun ? initElectrobunApi() : initBrowserApi();
