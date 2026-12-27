/**
 * Notice a window that stopped running JavaScript at all.
 *
 * `terminal-render-guard` already watches the ghostty render loop, but it runs
 * its own `setInterval` inside the renderer: a wedged renderer never fires it,
 * so a whole-window freeze leaves nothing in the log. The freeze on 2026-08-19
 * ~14:17 was readable only as a timing signature after the fact — renderer RPC
 * stopped mid-poll while the backend kept working for another minute.
 *
 * The backend survives that freeze, so it is the only place that can report it.
 * Each renderer beats every {@link HEARTBEAT_INTERVAL_MS}; here we say when the
 * beats stopped, what the window was doing at the time, and when they came back.
 *
 * Two failures, two lines:
 *  - **lost/resumed** — the window froze (or died) for longer than {@link LOST_MS}.
 *  - **hiccup** — the window stalled but recovered on its own; only the renderer
 *    can measure this, so each beat reports the gap it saw.
 */

import { describeLateTick, probeHostSleep, type SleepProbe } from "./host-sleep-probe";
import { createLogger } from "./logger";

const log = createLogger("renderer-watchdog");

export interface RendererBeat {
	/** Per page load, so several windows (and remote browsers) are judged apart. */
	clientId: string;
	/** Gap the renderer itself measured since its previous beat. */
	sinceLastBeatMs: number;
	/** A hidden window throttles timers legitimately — never called a freeze. */
	visible: boolean;
	/** The measured gap spans a hidden stretch, so throttling already explains it. */
	hiddenSinceLastBeat: boolean;
	terminals: number;
	frameErrorPanes: number;
	/**
	 * A desktop window, not a remote browser tab. A tab's silence is also what a
	 * dropped network looks like, so only desktop silence is used as freeze
	 * evidence — a browser tab still gets the log lines.
	 */
	desktop?: boolean;
	/** An HTML artifact viewer was mounted. Coarse presence only — no document, no title. */
	artifactOpen?: boolean;
	/** Age of the last artifact open/close in this page load; null = none at all. */
	artifactIdleMs?: number | null;
	focused?: boolean;
	/** The rest feeds the focus tracker (`focus-tracker.ts`), never a log line. */
	inputIdleMs?: number;
	/** Since input inside an artifact iframe; forgeable by the artifact, so weaker than `inputIdleMs`. */
	artifactInputIdleMs?: number;
	/** Since the last key or click here or in an artifact; 0 while a key is held; null when untouched. Holds a restart. */
	typingIdleMs?: number | null;
	/** Some dev3 Agent chat in this page holds unsent input; never the input. Holds a restart. */
	unsentDraft?: boolean;
	projectId?: string | null;
	taskId?: string | null;
	/** Fed to `agent-requests.ts`: requests this page queued but has not drawn yet. */
	heldRequestIds?: unknown;
}

/** How often each renderer is expected to beat. Keep in lockstep with the renderer. */
export const HEARTBEAT_INTERVAL_MS = 2_000;
/** Silence past this counts as a frozen (or gone) window. */
export const LOST_MS = 8_000;
/** A renderer-measured gap past this is a stall that recovered by itself. */
export const HICCUP_MS = 4_000;
export const CHECK_INTERVAL_MS = 2_000;
/** A window lost this long is closed or reloaded, not frozen — stop tracking it. */
export const FORGET_MS = 60_000;
/**
 * A client that has just gone still counts as connected this long: a reload says the same goodbye
 * as a close, and a dropped socket comes back in seconds.
 */
export const CLIENT_GONE_GRACE_MS = 10_000;
/**
 * Hard ceiling on stall reports per window. A healthy session costs exactly one
 * line ("started"); everything else is a real symptom. A window that stalls over
 * and over has said what it has to say in a handful of lines, and the log must stay
 * readable — the point of this instrumentation is a freeze that stands out, not a
 * stream nobody scrolls through.
 */
export const MAX_HICCUPS_PER_CLIENT = 5;

/**
 * Silence past this, from a visible desktop window that had an artifact in it, is
 * what the popup recovery acts on. Far past {@link LOST_MS} on purpose: eight
 * seconds is enough to write a log line about, nowhere near enough to change a
 * user's settings over.
 */
export const FREEZE_EVIDENCE_MS = 20_000;
/** An artifact closed this recently still counts as "the window was doing artifacts". */
export const ARTIFACT_ASSOCIATION_MS = 60_000;
/** Beats a window must land before its silence is allowed to mean anything. */
export const MIN_HEALTHY_BEATS = 3;
/** And for this long — a window still booting is allowed to stutter. */
export const MIN_CLIENT_AGE_MS = 15_000;
/**
 * A check that runs this many intervals late means the host was not running
 * either — machine asleep, process starved. Nobody's silence is judged on such a
 * tick: every window looks frozen from the far side of a suspend, and after a
 * starved stretch the beats queued during it have not been processed yet.
 */
export const SUSPEND_TICK_FACTOR = 3;

interface ClientState {
	lastBeatAt: number;
	/** When the page first said it is hidden, with no visible beat since; null while visible. */
	hiddenSince: number | null;
	firstBeatAt: number;
	beats: number;
	lastBeat: RendererBeat;
	lostReportedAt: number | null;
	/** Freeze evidence already written for this silence — one per silence. */
	evidenceAt: number | null;
	hiccups: number;
}

export interface FreezeEvidence {
	at: number;
	quietForMs: number;
	artifactOpen: boolean;
	artifactIdleMs: number | null;
}

export interface RendererWatchdogOptions {
	/** Extra context the backend knows and the renderer does not need to send. */
	context?: () => Record<string, string | number | boolean | null>;
	now?: () => number;
	setInterval?: (fn: () => void, ms: number) => unknown;
	clearInterval?: (handle: unknown) => void;
	checkIntervalMs?: number;
	/** A visible desktop window went quiet with an artifact in it. */
	onFreezeEvidence?: (evidence: FreezeEvidence) => void;
	/** That same window came back — the freeze was a stall. */
	onFreezeRecovered?: (afterMs: number) => void;
	/** Tells a late tick from a sleep apart from one from a starved host; only names it in the log. */
	sleepProbe?: SleepProbe;
	/** How long this computer's own input has been still; null when the system cannot say. */
	hostInputIdleMs?: () => number | null;
}

const clients = new Map<string, ClientState>();
/** Clients that left within {@link CLIENT_GONE_GRACE_MS}, by when. Never judged for a freeze. */
const recentlyGone = new Map<string, number>();
let getContext: NonNullable<RendererWatchdogOptions["context"]> = () => ({});
let clock: () => number = Date.now;
let onEvidence: (evidence: FreezeEvidence) => void = () => {};
let hostInputIdleMs: () => number | null = () => null;
let onRecovered: (afterMs: number) => void = () => {};

/** Was this window doing artifacts when it went quiet? */
function artifactAssociated(beat: RendererBeat): boolean {
	if (beat.artifactOpen === true) return true;
	return typeof beat.artifactIdleMs === "number" && beat.artifactIdleMs <= ARTIFACT_ASSOCIATION_MS;
}

export function recordRendererHeartbeat(beat: RendererBeat): void {
	const at = clock();
	const known = clients.get(beat.clientId);
	let hiccups = known?.hiccups ?? 0;

	if (!known) {
		// The one positive marker: without it, a window that never beat at all (old
		// build, broken channel) reads exactly like a healthy silent one.
		log.info("renderer heartbeat started", { client: beat.clientId, terminals: beat.terminals });
	} else if (known.lostReportedAt != null) {
		log.info("renderer heartbeat resumed", {
			client: beat.clientId,
			downMs: at - known.lastBeatAt,
			terminals: beat.terminals,
		});
	} else if (beat.sinceLastBeatMs >= HICCUP_MS && !beat.hiddenSinceLastBeat && known.hiccups < MAX_HICCUPS_PER_CLIENT) {
		hiccups = known.hiccups + 1;
		log.warn("renderer hiccup — the window stalled and recovered on its own", {
			client: beat.clientId,
			stalledMs: beat.sinceLastBeatMs,
			terminals: beat.terminals,
			frameErrorPanes: beat.frameErrorPanes,
			// Says the ceiling was hit, so silence afterwards is not read as "it stopped".
			...(hiccups === MAX_HICCUPS_PER_CLIENT ? { furtherStallsSuppressed: true } : {}),
			...getContext(),
		});
	}

	if (known?.evidenceAt != null) {
		// Freeze evidence exists for this window and the window is back: say so, so
		// the next startup can tell a stall that ended from a session that never did.
		try {
			onRecovered(at - known.evidenceAt);
		} catch {
			/* diagnostics only */
		}
	}

	recentlyGone.delete(beat.clientId);
	clients.set(beat.clientId, {
		lastBeatAt: at,
		hiddenSince: beat.visible ? null : known?.hiddenSince ?? at,
		firstBeatAt: known?.firstBeatAt ?? at,
		beats: (known?.beats ?? 0) + 1,
		lastBeat: beat,
		lostReportedAt: null,
		evidenceAt: null,
		hiccups,
	});
}

/**
 * A window said goodbye (closed, reloaded, navigated away). Without this its
 * silence is indistinguishable from a freeze, and closing a window would look
 * like the very symptom we recover from.
 */
export function forgetRendererClient(clientId: string): void {
	const state = clients.get(clientId);
	if (!state) return;
	clients.delete(clientId);
	// One already reported lost had its silence counted; it gets no second grace.
	if (state.lostReportedAt == null) recentlyGone.set(clientId, clock());
	log.info("renderer heartbeat stopped", { client: clientId });
}

/** Whether any window or remote tab is beating, or left so recently that it may be back in a moment. */
export function hasRendererClient(): boolean {
	const now = clock();
	for (const [clientId, goneAt] of recentlyGone) {
		if (now - goneAt >= CLIENT_GONE_GRACE_MS) recentlyGone.delete(clientId);
	}
	if (recentlyGone.size > 0) return true;
	return [...clients.values()].some((state) => state.lostReportedAt == null);
}

/** No input for this long on a visible page: nobody is there. Long enough to read a diff, as in `focus-tracker.ts`. */
export const USER_AWAY_IDLE_MS = 3 * 60_000;

/** How long ago the user last touched this visible page, or for a desktop window this computer; 0 when nothing says. */
function visibleClientIdleMs({ lastBeat, lastBeatAt }: ClientState, now: number): number {
	const hostIdle = lastBeat.desktop === true ? hostInputIdleMs() : null;
	const known = [lastBeat.inputIdleMs, lastBeat.typingIdleMs, ...(hostIdle === null ? [lastBeat.artifactInputIdleMs] : [])]
		.filter((ms): ms is number => typeof ms === "number" && Number.isFinite(ms))
		.map((ms) => Math.max(0, ms) + (now - lastBeatAt));
	if (hostIdle !== null) known.push(hostIdle);
	return known.length > 0 ? Math.min(...known) : 0;
}

/**
 * Since when nobody could have been looking at dev3; null while somebody may be, or with no client
 * connected ({@link hasRendererClient} answers that). A client has nobody at it when its page is hidden,
 * stopped beating, or has had no input for {@link USER_AWAY_IDLE_MS}; every client has to agree.
 */
export function userAwaySince(): number | null {
	if (!hasRendererClient() || recentlyGone.size > 0) return null;
	const now = clock();
	let since = 0;
	for (const state of clients.values()) {
		if (state.lostReportedAt != null) continue;
		if (state.hiddenSince !== null) {
			since = Math.max(since, state.hiddenSince);
		} else if (now - state.lastBeatAt > LOST_MS) {
			since = Math.max(since, state.lastBeatAt);
		} else {
			const idle = visibleClientIdleMs(state, now);
			if (idle < USER_AWAY_IDLE_MS) return null;
			since = Math.max(since, now - idle);
		}
	}
	return since;
}

/** Test seam: each suite starts from an empty registry. */
export function resetRendererWatchdog(): void {
	clients.clear();
	recentlyGone.clear();
	getContext = () => ({});
	clock = Date.now;
	onEvidence = () => {};
	onRecovered = () => {};
	hostInputIdleMs = () => null;
}

export function startRendererWatchdog(opts: RendererWatchdogOptions = {}): () => void {
	clock = opts.now ?? Date.now;
	getContext = opts.context ?? (() => ({}));
	onEvidence = opts.onFreezeEvidence ?? (() => {});
	onRecovered = opts.onFreezeRecovered ?? (() => {});
	hostInputIdleMs = opts.hostInputIdleMs ?? (() => null);
	const setTimer = opts.setInterval ?? ((fn: () => void, ms: number) => setInterval(fn, ms));
	const clearTimer = opts.clearInterval ?? ((handle: unknown) => clearInterval(handle as Parameters<typeof clearInterval>[0]));
	const checkIntervalMs = opts.checkIntervalMs ?? CHECK_INTERVAL_MS;
	const sleepProbe = opts.sleepProbe ?? probeHostSleep;
	let lastTickAt: number | null = null;

	const handle = setTimer(() => {
		const tick = clock();
		const gapStart = lastTickAt ?? tick;
		const sinceLastTick = tick - gapStart;
		lastTickAt = tick;
		if (sinceLastTick > checkIntervalMs * SUSPEND_TICK_FACTOR) {
			// Whether the machine slept or the host was starved, every window looks
			// frozen and none can be judged yet. Rebase the baselines and judge nobody:
			// a freeze that really outlived the gap is reported on a later tick.
			for (const state of clients.values()) state.lastBeatAt = tick;
			void sleepProbe(gapStart, tick)
				.catch(() => "unknown" as const)
				.then((cause) => {
					log.info(`watchdog tick arrived late — ${describeLateTick(cause)}; no window judged on it`, {
						gapMs: sinceLastTick,
						cause,
					});
				});
			return;
		}
		for (const [clientId, state] of clients) {
			const quietFor = tick - state.lastBeatAt;
			// Evidence is judged before the forget/lost bookkeeping, because it needs a
			// longer silence than the log line does and must survive it being reported.
			if (
				state.evidenceAt == null &&
				quietFor >= FREEZE_EVIDENCE_MS &&
				state.lastBeat.visible &&
				state.lastBeat.desktop === true &&
				state.beats >= MIN_HEALTHY_BEATS &&
				state.lastBeatAt - state.firstBeatAt >= MIN_CLIENT_AGE_MS &&
				artifactAssociated(state.lastBeat)
			) {
				state.evidenceAt = tick;
				try {
					onEvidence({
						at: tick,
						quietForMs: quietFor,
						artifactOpen: state.lastBeat.artifactOpen === true,
						artifactIdleMs: state.lastBeat.artifactIdleMs ?? null,
					});
				} catch (err) {
					log.warn("failed to record freeze evidence", { error: String(err) });
				}
			}
			if (state.lostReportedAt != null) {
				if (tick - state.lostReportedAt >= FORGET_MS) clients.delete(clientId);
				continue;
			}
			// A hidden window is allowed to go quiet: the renderer beats once more on
			// its way out, so the last report is what the window could actually do.
			if (quietFor < LOST_MS || !state.lastBeat.visible) continue;
			state.lostReportedAt = tick;
			log.warn("renderer heartbeat lost — the window is frozen or gone", {
				client: clientId,
				quietForMs: quietFor,
				terminals: state.lastBeat.terminals,
				frameErrorPanes: state.lastBeat.frameErrorPanes,
				artifactOpen: state.lastBeat.artifactOpen === true,
				...getContext(),
			});
		}
	}, checkIntervalMs);

	return () => clearTimer(handle);
}
