import { api, isElectrobun } from "./rpc";
import { artifactActivity, artifactIdleMs } from "./artifact-activity";
import { session } from "./terminal-session-stats";

/**
 * Beat into the backend log so a frozen window leaves a record.
 *
 * Nothing inside a wedged renderer can report on itself — every timer, guard and
 * error handler here is dead with it. The backend keeps running, so it is the one
 * that names the freeze; this only has to keep saying "still alive" and carry the
 * two numbers the backend cannot see (the gap this page measured, and how much
 * terminal was on screen). Verdicts live in `bun/renderer-watchdog.ts`.
 */

/** Keep in lockstep with HEARTBEAT_INTERVAL_MS in bun/renderer-watchdog.ts. */
const INTERVAL_MS = 2_000;

/**
 * The task this page shows, kept current by App.tsx. The beat carries it so the
 * backend's focus time credits each window's own task, not the last one reported.
 */
export const onScreen: { projectId: string | null; taskId: string | null } = { projectId: null, taskId: null };

/** User input only: `scroll` fires for terminal output too; `input` catches dictation that skips `keydown`. */
const INPUT_EVENTS = ["keydown", "input", "pointerdown", "pointermove", "wheel"] as const;

/** Per page load: several windows and remote browsers beat into one backend. */
function newClientId(): string {
	return Math.random().toString(36).slice(2, 10);
}

export function startRendererHeartbeat(clientId = newClientId()): () => void {
	let lastBeatAt = Date.now();
	let lastFrameAt = lastBeatAt;
	let frame: number | null = null;
	// A hidden window has its timers throttled to about one tick a minute, so a gap
	// spanning a hidden stretch is not a stall. Only this page can tell the two
	// apart — the backend just sees a big number.
	let hiddenSinceLastBeat = document.visibilityState !== "visible";
	// Idle until touched, so a watchdog reload is not attention. Relative ms on the wire: a remote clock may be skewed.
	let lastInputAt = 0;
	let pointerX = Number.NaN;
	let pointerY = Number.NaN;
	const onInput = (e: Event) => {
		if (e.type === "pointermove") {
			// Browsers also fire it when content scrolls under a still cursor — terminal output does that all day.
			const { screenX, screenY } = e as PointerEvent;
			if (screenX === pointerX && screenY === pointerY) return;
			pointerX = screenX;
			pointerY = screenY;
		}
		lastInputAt = Date.now();
	};
	for (const type of INPUT_EVENTS) window.addEventListener(type, onInput, { capture: true, passive: true });

	function beat() {
		const at = Date.now();
		const sinceLastBeatMs = at - lastBeatAt;
		if (frame === null) {
			frame = requestAnimationFrame(() => { lastFrameAt = Date.now(); frame = null; });
		}
		lastBeatAt = at;
		const hidden = hiddenSinceLastBeat || document.visibilityState !== "visible";
		hiddenSinceLastBeat = document.visibilityState !== "visible";
		try {
			void api.request
				.rendererHeartbeat({
					clientId,
					sinceLastBeatMs,
					visible: document.visibilityState === "visible",
					hiddenSinceLastBeat: hidden,
					terminals: session.liveTerminals,
					frameErrorPanes: session.frameErrorPanes,
					desktop: isElectrobun,
					artifactOpen: artifactActivity.open > 0,
					artifactIdleMs: artifactIdleMs(at),
					viewport: { width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio },
					focused: document.hasFocus(),
					animationFrameAgeMs: at - lastFrameAt,
					inputIdleMs: Math.max(0, at - lastInputAt),
					// Input inside an artifact iframe reaches us only as a message its own script could forge,
					// so it travels apart and the backend uses it only where host HID idle is unknown.
					artifactInputIdleMs: Math.max(0, at - artifactActivity.lastInputAt),
					projectId: onScreen.projectId,
					taskId: onScreen.taskId,
				})
				?.catch(() => {});
		} catch {
			/* diagnostics only — never break the app */
		}
	}

	const timer = setInterval(beat, INTERVAL_MS);
	// Say goodbye on the way out. A closed or reloaded window falls silent exactly
	// like a frozen one, and without this line every window close would read as the
	// freeze the backend is watching for. `pagehide` fires where `unload` does not
	// (bfcache, mobile Safari), and a missed one only costs a stale log line.
	function onPageHide() {
		try {
			void api.request.rendererHeartbeatStop({ clientId })?.catch(() => {});
		} catch {
			/* diagnostics only */
		}
	}
	window.addEventListener("pagehide", onPageHide);
	// A window on its way to hidden beats once more, so the backend's last report
	// says "hidden" and its silence is read as throttling instead of a freeze.
	function onVisibilityChange() {
		hiddenSinceLastBeat = true;
		beat();
	}
	document.addEventListener("visibilitychange", onVisibilityChange);
	beat();

	return () => {
		clearInterval(timer);
		if (frame !== null) cancelAnimationFrame(frame);
		document.removeEventListener("visibilitychange", onVisibilityChange);
		window.removeEventListener("pagehide", onPageHide);
		for (const type of INPUT_EVENTS) window.removeEventListener(type, onInput, { capture: true });
	};
}
