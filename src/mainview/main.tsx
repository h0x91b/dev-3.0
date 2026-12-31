import "./random-uuid-polyfill";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { init } from "ghostty-web";
import posthogClient from "./posthog";
import "./index.css";
import "./ui-kit/styles";
import "./rpc";
import App from "./App";
import { I18nProvider, resolveInitialLocale } from "./i18n";
import { MobileProvider, detectMobile } from "./hooks/useMobile";
import { destroyAnalytics, initAnalytics } from "./analytics";
import { setRuntimeTelemetryOptOut, telemetryEnabled } from "./telemetry";
import { startAttentionReports } from "./attention-report";
import { initFeatureFlags } from "./feature-flags";
import type { GlobalSettings } from "../shared/types";
import { debugLog } from "./debug-log";
import { api, isElectrobun } from "./rpc";
import { initAutoFullscreen } from "./fullscreen";
import { initKeyboardLock, isKeyboardLockSupported } from "./keyboard-lock";
import { initTabCloseGuard } from "./tab-close-guard";
import { bootstrapZoom } from "./zoom";
import { bootstrapScrollSpeed } from "./scroll-speed";
import { bootstrapTerminalFont } from "./terminal-font";
import { startViewportDiagnostics } from "./viewport-diagnostics";
import { startRendererHeartbeat } from "./renderer-heartbeat";
import { setHostOptionProbe } from "./host-option-poll";
import { setHeldKeyLog } from "./user-input-activity";
import { startUnsentText } from "./unsent-text";
import { startPageMemoryReports } from "./page-memory-report";
import { adoptHostBeigeTone, applyThemeToDocument, getInitialThemeState, getWindowInjectedThemeState } from "./theme-bootstrap";
import { initThemeColorSync } from "./theme-color";
import { initStreamerMode } from "./streamer-mode";
import { buildChannelTitlePrefix } from "../shared/update-channel";
import RootErrorBoundary from "./components/RootErrorBoundary";
import MobilePortraitGate from "./components/MobilePortraitGate";
import { isBenignError } from "./benign-errors";
import { recordError, recordRejection } from "./diagnostics";
import { startPlugins } from "./plugins/runtime";
import { BUILTIN_PLUGINS } from "./builtin-plugins";
import { TaskMarkersProvider } from "./task-markers/TaskMarkers";

// ── Global crash handlers (renderer) ──
// Catch unhandled errors that would otherwise silently kill the page. Besides
// the console (invisible on a phone with no devtools), feed them into the
// in-UI diagnostics store so the user can actually SEE and report them.
window.addEventListener("error", (event) => {
	if (isBenignError(event.message)) return;
	console.error("[RENDERER UNCAUGHT ERROR]", {
		message: event.message,
		filename: event.filename,
		lineno: event.lineno,
		colno: event.colno,
		error: event.error,
		stack: event.error?.stack ?? "no stack",
	});
	// Ignore benign resource-load "error" events (img/script) that carry no message.
	if (event.message) {
		const file = (event.filename || "").split("/").pop() || event.filename || "";
		recordError(
			event.message,
			event.error?.stack ?? undefined,
			file ? `${file}:${event.lineno}:${event.colno}` : undefined,
		);
	}
});

window.addEventListener("unhandledrejection", (event) => {
	console.error("[RENDERER UNHANDLED REJECTION]", {
		reason: event.reason,
		stack: event.reason?.stack ?? "no stack",
	});
	const reason = event.reason;
	const isError = reason instanceof Error;
	recordRejection(
		isError ? reason.message : String(reason),
		isError ? reason.stack ?? undefined : undefined,
		"unhandledrejection",
	);
});

// Apply saved theme before React mounts & keep in sync with OS
const systemThemeMq = window.matchMedia("(prefers-color-scheme: dark)");
// Consumed once on first call so OS-change reruns don't override the user's manual choice.
let injectedThemeState = getWindowInjectedThemeState();

function applySavedTheme() {
	const { preference, resolved } = getInitialThemeState({
		localStorageTheme: localStorage.getItem("dev3-theme"),
		prefersDark: systemThemeMq.matches,
		...injectedThemeState,
	});
	injectedThemeState = {};
	applyThemeToDocument(preference, resolved);
	localStorage.setItem("dev3-theme", preference);
	// No tone here: the host's saved one is the truth, and a window's cache may be stale.
	api.request.setTmuxTheme({ theme: resolved, preference }).catch(() => {});
}

applySavedTheme();
// The cached tone painted the first frame; the host's tone, now and on every change, wins.
api.request.getGlobalSettings().then(adoptHostBeigeTone).catch(() => {});
window.addEventListener("rpc:globalSettingsUpdated", (e) => {
	const settings = (e as CustomEvent<GlobalSettings>).detail;
	// A different window or phone may have turned telemetry off.
	if (settings.telemetryDisabled && telemetryEnabled()) {
		setRuntimeTelemetryOptOut(true);
		destroyAnalytics();
		posthogClient.opt_out_capturing();
	}
	adoptHostBeigeTone(settings);
});
systemThemeMq.addEventListener("change", applySavedTheme);
initThemeColorSync();

// Apply saved zoom before React mounts (see zoom.ts for implementation)
bootstrapZoom();

// Apply saved streamer mode (privacy masking) before React mounts
initStreamerMode();

// Remote mode: enter fullscreen on the first tap after load — on a phone for the
// screen space, on a desktop Chromium so Keyboard Lock can hand ⌘W / Ctrl+W to
// the page (setting `remoteAutoFullscreen`). The Electrobun shell only gets the
// fullscreenchange subscription for the menu toggle. See fullscreen.ts.
initAutoFullscreen({
	mobile: !isElectrobun && detectMobile(),
	desktop: !isElectrobun && isKeyboardLockSupported(),
});

// Browser remote mode: while fullscreen, ask the browser for its own combos
// (⌘W, ⌘T, ⌘1–9, zoom) so the desktop keymap works verbatim. Chromium-only and
// a pure upgrade — everything still works without it. See keyboard-lock.ts.
initKeyboardLock();

// Browser remote mode: a stray ⌘W / Ctrl+W asks before closing the tab
// (the browser's own beforeunload prompt). See tab-close-guard.ts.
initTabCloseGuard();

// Start the PostHog feature-flag refresh loop (desktop renderer only)
initFeatureFlags();

// Load saved terminal scroll speed into cache before terminals mount
bootstrapScrollSpeed();

// Same, for the terminal font — the first terminal must be built with it, because
// cell metrics are measured at construction.
bootstrapTerminalFont();

// Mirror the page's own geometry into the backend log — the other half of the
// display-change diagnostic the backend writes (see viewport-diagnostics.ts).
startViewportDiagnostics();

// Beat into the backend log so a window that freezes leaves a record — the
// backend outlives the freeze and names it (see bun/renderer-watchdog.ts).
startRendererHeartbeat();
// Option holds the page may miss: the host's answer, and the `[held-key]` lines for reading the next incident.
setHostOptionProbe(() => api.request.isOptionKeyDown({}));
setHeldKeyLog((message, extra) => {
	void api.request.logRendererDiagnostic({ level: "info", tag: "held-key", message, extra })?.catch(() => {});
});
// Counters for the host's page-memory log (h0x91b/dev-3.0#2370); desktop only.
startPageMemoryReports();

// Apply the locale before React mounts, through the same resolver the provider
// uses — an `<html lang>` that disagrees with the rendered language is what a
// screen reader believes.
document.documentElement.lang = resolveInitialLocale();

// The boxes show what was typed before a restart from their first frame on; a slow host only delays it.
const unsentText = Promise.race([
	startUnsentText().catch((err) => console.warn("[main] could not read the unsent text", err)),
	new Promise((resolve) => setTimeout(resolve, 3_000)),
]);

async function bootstrap() {
	debugLog("boot", "[main] bootstrap() starting...");
	try {
		debugLog("boot", "[main] Initializing ghostty-web...");
		await init();
		debugLog("boot", "[main] ghostty-web initialized");
	} catch (err) {
		console.error("[main] ghostty-web init() FAILED:", err);
		console.error("[main] This will prevent terminal rendering. Error:", {
			message: (err as Error)?.message,
			stack: (err as Error)?.stack,
		});
	}

	// Initialize Google Analytics with app version.
	// Await with a 5s timeout so desktop IPC stays sequential (avoids
	// Electrobun message loss under burst) while mobile/browser doesn't
	// block forever if WS isn't connected.
	try {
		const { version, buildChannel } = await Promise.race([
			api.request.getAppVersion(),
			new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), 5000)),
		]);
		const telemetry = telemetryEnabled() ? await api.request.getTelemetryProfile({
			desktopClientId: isElectrobun ? localStorage.getItem("dev3-ga-client-id") || undefined : undefined,
		}).catch(() => null) : null;
		initAnalytics(version, telemetry?.identity, buildChannel, telemetry?.profile);
		startAttentionReports(buildChannel);
		// Non-stable channels get a visible prefix so the window is unmistakable next to
		// an installed stable one — shared with the native window title.
		document.title = `${buildChannelTitlePrefix(buildChannel)}dev-3.0 v${version}`;
	} catch (err) {
		console.warn("[main] Failed to init analytics:", err);
		initAnalytics("unknown", undefined);
		document.title = "dev-3.0";
	}

	// The plugin runtime (Cordis root + every built-in plugin, see builtin-plugins.ts) is up before the first render.
	startPlugins(BUILTIN_PLUGINS);

	await unsentText;
	debugLog("boot", "[main] Rendering React app...");
	// RootErrorBoundary wraps the providers (not just <App/>) so a crash in
	// I18nProvider/MobileProvider themselves still renders a visible fallback
	// instead of a blank, unmounted tree.
	createRoot(document.getElementById("root")!).render(
		<StrictMode>
			<RootErrorBoundary>
				<MobileProvider>
					<I18nProvider>
						<MobilePortraitGate>
							<TaskMarkersProvider>
								<App />
							</TaskMarkersProvider>
						</MobilePortraitGate>
					</I18nProvider>
				</MobileProvider>
			</RootErrorBoundary>
		</StrictMode>,
	);
	debugLog("boot", "[main] React app rendered");
}

bootstrap().catch((err) => {
	console.error("[main] bootstrap() CRASHED:", err);
});
