import { api, isElectrobun } from "./rpc";
import { heartbeatClientId, setHeartbeatClientId } from "./heartbeat-client";
import { artifactActivity, artifactIdleMs } from "./artifact-activity";
import { session } from "./terminal-session-stats";
import { msSinceTyping, userInput } from "./user-input-activity";
import { agentRequestsHeldForInput } from "./unsolicited-dialog-turn";
import { hasUnsavedInput, onUnsavedChanged } from "./harness/unsent-drafts";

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
/** Typing that follows a beat by less than this is already covered by it: the restart's quiet window is 30 s. */
const TYPING_BEAT_MIN_GAP_MS = 1_000;
const TYPING_EVENTS = ["keydown", "input", "pointerdown"] as const;

/**
 * The task this page shows, kept current by App.tsx. The beat carries it so the
 * backend's focus time credits each window's own task, not the last one reported.
 */
export const onScreen: { projectId: string | null; taskId: string | null } = { projectId: null, taskId: null };


/** Per page load: several windows and remote browsers beat into one backend. */
function newClientId(): string {
	return Math.random().toString(36).slice(2, 10);
}

export function startRendererHeartbeat(clientId = newClientId()): () => void {
	setHeartbeatClientId(clientId);
	let lastBeatAt = Date.now();
	let lastFrameAt = lastBeatAt;
	let frame: number | null = null;
	// A hidden window has its timers throttled to about one tick a minute, so a gap
	// spanning a hidden stretch is not a stall. Only this page can tell the two
	// apart — the backend just sees a big number.
	let hiddenSinceLastBeat = document.visibilityState !== "visible";
	let reportedDraft: boolean | null = null;
	// Browsers fire `visibilitychange` after `pagehide`: that beat would bring a page that said goodbye back to life.
	let left = false;
	function beat() {
		if (left) return;
		const at = Date.now();
		reportedDraft = hasUnsavedInput();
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
					// Relative ms on the wire: a remote clock may be skewed.
					inputIdleMs: Math.max(0, at - userInput.lastInputAt),
					// Input inside an artifact iframe reaches us only as a message its own script could forge,
					// so it travels apart and the backend uses it only where host HID idle is unknown.
					artifactInputIdleMs: Math.max(0, at - artifactActivity.lastInputAt),
					typingIdleMs: msSinceTyping(at),
					// Whether this page holds text that is not on disk: a pending restart waits for it. Never the text itself.
					unsavedInput: reportedDraft,
					projectId: onScreen.projectId,
					taskId: onScreen.taskId,
					// The beat is the hold's lease (10 s on the host); auto-approval is a minute or more, so 2 s of lag is harmless.
					heldRequestIds: agentRequestsHeldForInput(),
				})
				?.catch(() => {});
		} catch {
			/* diagnostics only — never break the app */
		}
	}

	const timer = setInterval(beat, INTERVAL_MS);
	// A key or click beats at once (at most once a second, then once more when the gap ends), so a pending restart
	// never misses the user typing, even while it waits out the short pause after an agreement to lose drafts.
	let lastTypingBeatAt = 0;
	let trailingBeat: ReturnType<typeof setTimeout> | null = null;
	function onTyping() {
		const now = Date.now();
		const gap = now - lastTypingBeatAt;
		if (gap < TYPING_BEAT_MIN_GAP_MS) {
			trailingBeat ??= setTimeout(() => {
				trailingBeat = null;
				lastTypingBeatAt = Date.now();
				beat();
			}, TYPING_BEAT_MIN_GAP_MS - gap);
			return;
		}
		lastTypingBeatAt = now;
		setTimeout(beat, 0);
	}
	for (const type of TYPING_EVENTS) window.addEventListener(type, onTyping, { capture: true, passive: true });
	// Told at once, not two seconds later.
	let draftCheck: ReturnType<typeof setTimeout> | null = null;
	const stopDraftWatch = onUnsavedChanged(() => {
		draftCheck ??= setTimeout(() => {
			draftCheck = null;
			if (hasUnsavedInput() !== reportedDraft) beat();
		}, 0);
	});
	// Say goodbye on the way out. A closed or reloaded window falls silent exactly
	// like a frozen one, and without this line every window close would read as the
	// freeze the backend is watching for. `pagehide` fires where `unload` does not
	// (bfcache, mobile Safari), and a missed one only costs a stale log line.
	function onPageHide() {
		left = true;
		try {
			void api.request.rendererHeartbeatStop({ clientId })?.catch(() => {});
		} catch {
			/* diagnostics only */
		}
	}
	window.addEventListener("pagehide", onPageHide);
	// Back from the browser's page cache.
	function onPageShow() {
		if (!left) return;
		left = false;
		beat();
	}
	window.addEventListener("pageshow", onPageShow);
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
		for (const type of TYPING_EVENTS) window.removeEventListener(type, onTyping, { capture: true });
		stopDraftWatch();
		if (draftCheck) clearTimeout(draftCheck);
		if (trailingBeat) clearTimeout(trailingBeat);
		window.removeEventListener("pagehide", onPageHide);
		window.removeEventListener("pageshow", onPageShow);
		if (heartbeatClientId() === clientId) setHeartbeatClientId(null);
	};
}
