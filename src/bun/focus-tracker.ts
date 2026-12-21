import { splitIntervalByHour } from "../shared/types";
import * as data from "./data";
import { createLogger } from "./logger";
import type { RendererBeat } from "./renderer-watchdog";
import { getUserIdleSeconds } from "./user-activity";

const log = createLogger("focus-tracker");

/** How often the tracker samples attention. */
const TICK_MS = 15_000;
/** Idle-past-this (input silence, seconds) means the user has stepped away. Long enough to read a diff or watch agent output. */
const IDLE_THRESHOLD_SEC = 180;
/** Renderers beat every 2s; one silent this long is frozen, closed or offline. */
const CLIENT_STALE_MS = 10_000;
/** Flush the in-memory buffer to disk every N ticks (~1 min at the default tick). */
const FLUSH_EVERY_TICKS = 4;
/**
 * Cap the credit for a single tick. A long gap between ticks means the machine
 * slept or the event loop was blocked — the user wasn't attending the whole time,
 * so never credit more than two nominal ticks (the idle gate usually catches this
 * on wake anyway, but this bounds the pathological case).
 */
const MAX_CREDIT_PER_TICK_MS = TICK_MS * 2;

/** One window or remote browser tab, as its latest heartbeat describes it. */
export interface ClientSample {
	/** Focused and visible — the page the user is looking at. */
	focused: boolean;
	/** A desktop window on this host, not a remote browser tab. */
	desktop: boolean;
	/** Seconds since this page last saw keyboard/pointer input; null when unknown. */
	inputIdleSeconds: number | null;
	/** Seconds since input inside an artifact iframe; null when unknown. The artifact can forge it. */
	artifactInputIdleSeconds: number | null;
	projectId: string | null;
	taskId: string | null;
}

/** A snapshot of the signals that decide whether the current interval is attention. */
export interface FocusSample {
	/** Seconds since last HID input on this host; null when unknown (non-macOS). */
	hostIdleSeconds: number | null;
	clients: ClientSample[];
}

function minKnown(a: number | null, b: number | null): number | null {
	if (a == null) return b;
	if (b == null) return a;
	return Math.min(a, b);
}

/**
 * Pure decision: which task or project, if any, gets the elapsed interval? Each focused
 * client with a project on screen is idle for the less of its own input silence and —
 * for a desktop window only — the host's HID silence; a remote tab's user is not at this
 * host's keyboard. Artifact-frame input counts only where that HID silence is unknown
 * (remote tabs, non-macOS): HID already sees real input in the frame, and the artifact's
 * script can forge the message. The least idle client within the threshold wins, so one
 * person on two screens is never credited twice. Idle unknown counts as active. A null
 * `taskId` is board-level work (the Kanban, project terminal or settings).
 */
export function shouldCreditFocus(
	sample: FocusSample,
	idleThresholdSec: number = IDLE_THRESHOLD_SEC,
): { taskId: string | null; projectId: string } | null {
	let best: { taskId: string | null; projectId: string } | null = null;
	let bestIdle = Infinity;
	for (const client of sample.clients) {
		if (!client.focused || !client.projectId) continue;
		const hostIdle = client.desktop ? sample.hostIdleSeconds : null;
		const pageIdle = hostIdle == null ? minKnown(client.inputIdleSeconds, client.artifactInputIdleSeconds) : client.inputIdleSeconds;
		const idle = minKnown(hostIdle, pageIdle) ?? 0;
		if (idle > idleThresholdSec || idle >= bestIdle) continue;
		best = { taskId: client.taskId, projectId: client.projectId };
		bestIdle = idle;
	}
	return best;
}

type ClientBeat = Pick<
	RendererBeat,
	"clientId" | "visible" | "desktop" | "focused" | "inputIdleMs" | "artifactInputIdleMs" | "typingIdleMs" | "projectId" | "taskId"
>;

/** clientId → its latest heartbeat and when it arrived (host clock). */
const clientBeats = new Map<string, { beat: ClientBeat; at: number }>();

/** Fed by every renderer heartbeat — desktop windows and remote browser tabs alike. */
export function recordClientBeat(beat: ClientBeat, at: number = Date.now()): void {
	clientBeats.set(beat.clientId, { beat, at });
}

/** The page said goodbye (closed, reloaded). */
export function forgetClientBeat(clientId: string): void {
	clientBeats.delete(clientId);
}

/** An idle span off the wire (remote tabs are untrusted), aged by `ageMs`, in seconds; null when absent or not finite. */
function idleSeconds(ms: unknown, ageMs: number): number | null {
	return typeof ms === "number" && Number.isFinite(ms) ? (Math.max(0, ms) + ageMs) / 1000 : null;
}

/** Every client still beating as of `now`, aged to `now`; silent ones are dropped. */
export function sampleClients(now: number): ClientSample[] {
	const samples: ClientSample[] = [];
	for (const [clientId, { beat, at }] of clientBeats) {
		if (now - at > CLIENT_STALE_MS) {
			clientBeats.delete(clientId);
			continue;
		}
		const age = Math.max(0, now - at);
		samples.push({
			focused: beat.focused === true && beat.visible === true,
			desktop: beat.desktop === true,
			inputIdleSeconds: idleSeconds(beat.inputIdleMs, age),
			artifactInputIdleSeconds: idleSeconds(beat.artifactInputIdleMs, age),
			// Remote tabs are clients across a trust boundary; the flush path assumes strings.
			projectId: typeof beat.projectId === "string" ? beat.projectId : null,
			taskId: typeof beat.taskId === "string" ? beat.taskId : null,
		});
	}
	return samples;
}

/**
 * Milliseconds until no window or remote tab still beating has seen a key or click for `windowMs`; 0 = quiet now.
 * A page that cannot say (older build, never touched) counts as quiet. Feeds the restart gate's typing guard.
 */
export function msUntilClientsQuiet(windowMs: number, now: number): number {
	let wait = 0;
	for (const { beat, at } of clientBeats.values()) {
		if (now - at > CLIENT_STALE_MS) continue;
		const idle = beat.typingIdleMs;
		if (typeof idle !== "number" || !Number.isFinite(idle)) continue;
		wait = Math.max(wait, windowMs - (Math.max(0, idle) + Math.max(0, now - at)));
	}
	return Math.max(0, wait);
}

/** Test seam: each suite starts with no clients. */
export function resetClientBeats(): void {
	clientBeats.clear();
}

/** Injectable dependencies — real ones in production, fakes in tests. */
export interface FocusTrackerDeps {
	now: () => number;
	/** Every live window / remote tab, aged to `now`. */
	getClients: (now: number) => ClientSample[];
	/** Host HID idle seconds; null when unknown. */
	getIdleSeconds: () => Promise<number | null>;
	/** Persist accumulated attention for one task (null: the project's board), with its split by clock hour. */
	addFocusMs: (projectId: string, taskId: string | null, ms: number, byHour: Record<string, number>) => Promise<void>;
	tickMs?: number;
	idleThresholdSec?: number;
	flushEveryTicks?: number;
	maxCreditPerTickMs?: number;
}

/**
 * Accumulates real UI attention time per task from each client's focus, input idle
 * and on-screen task (plus host HID idle) and flushes it to `Task.focusMs`, or to the
 * project's board time when no task is open. Kept as a class with injected
 * deps so the tick/flush logic is unit-testable without timers or disk. See
 * decision record on time tracking.
 */
export class FocusTracker {
	private timer: ReturnType<typeof setInterval> | null = null;
	private lastTickAt: number | null = null;
	private tickCount = 0;
	private tickInFlight = false;
	private flushInFlight = false;
	/** taskId (or `project:<id>` for board time) → pending (unflushed) attention. */
	private pending = new Map<string, { projectId: string; taskId: string | null; ms: number; byHour: Record<string, number> }>();

	constructor(private readonly deps: FocusTrackerDeps) {}

	private get tickMs(): number {
		return this.deps.tickMs ?? TICK_MS;
	}

	start(): void {
		if (this.timer) return;
		this.lastTickAt = this.deps.now();
		this.timer = setInterval(() => void this.tick(), this.tickMs);
		log.info("Focus tracker started", { tickMs: this.tickMs });
	}

	/** Stops sampling; the returned promise settles once pending attention is on disk. */
	stop(): Promise<void> {
		if (this.timer) {
			clearInterval(this.timer);
			this.timer = null;
		}
		return this.flush();
	}

	/** One sampling step. Public for tests — normally driven by the interval timer. */
	async tick(): Promise<void> {
		if (this.tickInFlight) return;
		this.tickInFlight = true;
		try {
			const now = this.deps.now();
			const maxCredit = this.deps.maxCreditPerTickMs ?? MAX_CREDIT_PER_TICK_MS;
			const elapsed = this.lastTickAt == null ? 0 : Math.min(Math.max(0, now - this.lastTickAt), maxCredit);
			this.lastTickAt = now;

			if (elapsed > 0) {
				const hostIdleSeconds = await this.deps.getIdleSeconds().catch(() => null);
				const credit = shouldCreditFocus(
					{ hostIdleSeconds, clients: this.deps.getClients(now) },
					this.deps.idleThresholdSec ?? IDLE_THRESHOLD_SEC,
				);
				if (credit) {
					const key = credit.taskId ?? `project:${credit.projectId}`;
					const entry = this.pending.get(key) ?? { projectId: credit.projectId, taskId: credit.taskId, ms: 0, byHour: {} };
					entry.ms += elapsed;
					for (const [hour, ms] of Object.entries(splitIntervalByHour(now - elapsed, now))) {
						entry.byHour[hour] = (entry.byHour[hour] ?? 0) + ms;
					}
					entry.projectId = credit.projectId;
					this.pending.set(key, entry);
				}
			}

			this.tickCount += 1;
			if (this.tickCount % (this.deps.flushEveryTicks ?? FLUSH_EVERY_TICKS) === 0) {
				await this.flush();
			}
		} finally {
			this.tickInFlight = false;
		}
	}

	/** Persist and clear the pending buffer. Public for tests / shutdown. */
	async flush(): Promise<void> {
		if (this.flushInFlight || this.pending.size === 0) return;
		this.flushInFlight = true;
		const batch = [...this.pending.entries()];
		this.pending.clear();
		try {
			for (const [key, { projectId, taskId, ms, byHour }] of batch) {
				try {
					await this.deps.addFocusMs(projectId, taskId, ms, byHour);
				} catch (err) {
					log.warn("Failed to flush focus time (dropped)", { key: key.slice(0, 16), error: String(err) });
				}
			}
		} finally {
			this.flushInFlight = false;
		}
	}
}

let singleton: FocusTracker | null = null;

/** Production deps: real clock, renderer heartbeats, host HID idle probe, disk writer. */
function defaultDeps(): FocusTrackerDeps {
	return {
		now: () => Date.now(),
		getClients: sampleClients,
		getIdleSeconds: getUserIdleSeconds,
		addFocusMs: async (projectId, taskId, ms, byHour) => {
			const project = await data.getProject(projectId);
			if (taskId) await data.addTaskFocusMs(project, taskId, ms, byHour);
			else await data.addProjectFocusMs(project.id, ms, byHour);
		},
	};
}

/** Start the process-wide focus tracker. Idempotent. */
export function startFocusTracker(): void {
	if (singleton) return;
	singleton = new FocusTracker(defaultDeps());
	singleton.start();
}

/** Stop the process-wide focus tracker and flush any pending attention. */
export function stopFocusTracker(): Promise<void> {
	const flushed = singleton?.stop() ?? Promise.resolve();
	singleton = null;
	return flushed;
}
