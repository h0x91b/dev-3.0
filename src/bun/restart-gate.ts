/**
 * The one place an app restart waits for dev3 Agent work (decisions/2026/12/21/restart-waits-for-dev3-agent-work.md).
 * Work takes a lease; a restart asked for while any lease is out waits, and runs once the last one goes. The gate seals
 * in that same tick, so no turn starts between "nothing works" and the restart. There is no timeout: no turn is cut off.
 * A restart that waited also waits for the user to stop typing (`untilQuiet`), and keeps taking work while it does.
 */
import { createLogger } from "./logger";
import { IDLE_RESTART_WAIT, type RestartSource, type RestartWaitState } from "../shared/restart-wait";

const log = createLogger("restart-gate");

/** A restart that reported success but left this process alive this long did not happen: the gate opens again. */
export const RESTART_STUCK_MS = 3 * 60_000;
/** The same quiet window the renderer's update countdown waits for (`UPDATE_RESTART_QUIET_MS` in GlobalHeader). */
export const RESTART_TYPING_QUIET_MS = 30_000;
/** Floor for re-checking the typing guard, so a probe that keeps answering "a moment" cannot spin. */
const QUIET_RECHECK_MIN_MS = 250;
/**
 * Restarts nobody clicked for: they check the typing even with no work at all. A click or `dev3 update` is the user
 * at the controls, so it runs at once; any restart that had to wait checks the typing before it runs.
 */
const UNATTENDED_SOURCES: ReadonlySet<RestartSource> = new Set(["update-auto", "update-silent"]);

export interface Lease {
	/** Idempotent. */
	release(): void;
}

/** Thrown by work refused because the restart is under way; what it carried waits for the next start of dev3. */
export class RestartSealedError extends Error {
	constructor() {
		super("dev3 is restarting to apply an update: this starts again once it is back");
		this.name = "RestartSealedError";
	}
}

export interface RestartRequest<T extends { restarting: boolean }> {
	source: RestartSource;
	/** Does the restart. Resolving `restarting: false`, or throwing, means this process stays: the gate opens again. */
	perform: () => Promise<T>;
}

export type RestartDecision<T> =
	| { state: "now"; result: Promise<T> }
	| { state: "deferred"; working: number }
	| { state: "joined"; working: number; phase: "waiting" | "restarting" };

interface Pending {
	source: RestartSource;
	since: number;
	perform: () => Promise<{ restarting: boolean; message?: string }>;
}

export interface RestartGateClock {
	now: () => number;
	stuckMs: number;
	/** Milliseconds until nobody has typed for the quiet window; 0 = quiet. The host reads every window's heartbeat. */
	untilQuiet?: (now: number) => number;
}

export class RestartGate {
	private leases = new Map<string, number>();
	private pending: Pending | null = null;
	private sealed = false;
	private failure: RestartWaitState["failure"] = null;
	private afterUnseal = new Map<string, () => void>();
	private listeners = new Set<(state: RestartWaitState) => void>();
	private stuckTimer: ReturnType<typeof setTimeout> | null = null;
	private quietTimer: ReturnType<typeof setTimeout> | null = null;
	private typing = false;
	private untilQuiet: (now: number) => number;

	constructor(private readonly clock: RestartGateClock = { now: Date.now, stuckMs: RESTART_STUCK_MS }) {
		this.untilQuiet = clock.untilQuiet ?? (() => 0);
	}

	/** The host wires its heartbeat reading in here (`settings-config.ts`). */
	setQuietProbe(probe: (now: number) => number): void {
		this.untilQuiet = probe;
	}

	/** New work: a lease, or null while the restart runs. Same-tick with the check, so it cannot race the seal. */
	admit(key: string): Lease | null {
		return this.sealed ? null : this.take(key);
	}

	/** Finishing work already under way (persisting a turn's end): never refused, still waited for. */
	hold(key: string): Lease {
		return this.take(key);
	}

	isSealed(): boolean {
		return this.sealed;
	}

	/** Conversations working now. */
	working(): number {
		return this.leases.size;
	}

	/** Runs `run` once the gate opens again after a failed restart; one per key, the newest wins. */
	whenUnsealed(key: string, run: () => void): void {
		this.afterUnseal.set(key, run);
	}

	state(): RestartWaitState {
		if (!this.pending) return { ...IDLE_RESTART_WAIT, working: this.leases.size, failure: this.failure };
		return {
			phase: this.sealed ? "restarting" : "waiting",
			working: this.leases.size,
			typing: !this.sealed && this.typing && this.leases.size === 0,
			source: this.pending.source,
			since: this.pending.since,
			failure: this.failure,
		};
	}

	subscribe(listener: (state: RestartWaitState) => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	/** Restart now when nothing works; otherwise wait for it. A second ask while one waits or runs joins it. */
	requestRestart<T extends { restarting: boolean; message?: string }>(request: RestartRequest<T>): RestartDecision<T> {
		if (this.pending) {
			log.info("Restart asked again: joined the pending one", { source: request.source, pending: this.pending.source, working: this.leases.size });
			return { state: "joined", working: this.leases.size, phase: this.sealed ? "restarting" : "waiting" };
		}
		this.pending = { source: request.source, since: this.clock.now(), perform: request.perform };
		if (this.leases.size === 0 && !(UNATTENDED_SOURCES.has(request.source) && this.untilQuiet(this.clock.now()) > 0)) {
			log.info("Restarting now: no dev3 Agent work", { source: request.source });
			return { state: "now", result: this.seal(false) as Promise<T> };
		}
		if (this.leases.size === 0) this.fireWhenQuiet();
		else {
			log.info("Restart waits for dev3 Agent work", { source: request.source, working: this.leases.size });
			this.notify();
		}
		return { state: "deferred", working: this.leases.size };
	}

	/** Drops a restart that still waits. False once it runs: by then it cannot be taken back. */
	cancel(): boolean {
		if (!this.pending || this.sealed) return false;
		log.info("Pending restart cancelled", { source: this.pending.source, working: this.leases.size, typing: this.typing });
		this.pending = null;
		this.stopQuietWait();
		this.notify();
		return true;
	}

	/** Test seam: forget every lease, wait and seal, as a fresh host would. */
	resetForTests(): void {
		if (this.stuckTimer) clearTimeout(this.stuckTimer);
		this.stuckTimer = null;
		this.stopQuietWait();
		this.leases.clear();
		this.pending = null;
		this.sealed = false;
		this.failure = null;
		this.afterUnseal.clear();
	}

	private take(key: string): Lease {
		this.leases.set(key, (this.leases.get(key) ?? 0) + 1);
		if (this.leases.get(key) === 1 && this.pending) {
			// Work arriving during the typing wait is waited for again; its release looks at the typing anew.
			this.stopQuietWait();
			this.notify();
		}
		let released = false;
		return {
			release: () => {
				if (released) return;
				released = true;
				const left = (this.leases.get(key) ?? 1) - 1;
				if (left > 0) {
					this.leases.set(key, left);
					return;
				}
				this.leases.delete(key);
				if (!this.pending) return;
				if (this.leases.size === 0 && !this.sealed) this.fireWhenQuiet();
				else this.notify();
			},
		};
	}

	/**
	 * The deferred restart's last step. While someone types it stays open (new turns still start, cancel still works)
	 * and looks again later; once quiet it seals in this same tick, so no turn slips in between the check and the seal.
	 */
	private fireWhenQuiet(): void {
		if (!this.pending || this.sealed || this.leases.size > 0) return;
		const wait = this.untilQuiet(this.clock.now());
		if (wait > 0) {
			if (this.quietTimer) clearTimeout(this.quietTimer);
			this.quietTimer = setTimeout(() => {
				this.quietTimer = null;
				this.fireWhenQuiet();
			}, Math.max(QUIET_RECHECK_MIN_MS, wait));
			(this.quietTimer as { unref?: () => void }).unref?.();
			if (this.typing) return;
			log.info("dev3 Agent work ended: the restart waits for typing to stop", { source: this.pending.source, waitMs: wait });
			this.typing = true;
			this.notify();
			return;
		}
		this.stopQuietWait();
		log.info("Last dev3 Agent work ended and nobody types: restarting", { source: this.pending.source });
		void this.seal(true).catch(() => {});
	}

	private stopQuietWait(): void {
		if (this.quietTimer) clearTimeout(this.quietTimer);
		this.quietTimer = null;
		this.typing = false;
	}

	/** Seals synchronously, then runs the restart. `deferred`: nobody awaits it, so a failure is reported here. */
	private seal(deferred: boolean): Promise<{ restarting: boolean; message?: string }> {
		const pending = this.pending as Pending;
		this.sealed = true;
		this.notify();
		let run: Promise<{ restarting: boolean; message?: string }>;
		try {
			run = Promise.resolve(pending.perform());
		} catch (error) {
			run = Promise.reject(error);
		}
		return run.then(
			(result) => {
				if (result.restarting) this.armStuck();
				// Nothing to restart into (already up to date) is no failure; anything else that stays is one.
				else this.unseal(deferred && (result as { ok?: boolean }).ok !== true ? result.message ?? "dev3 did not restart" : null);
				return result;
			},
			(error) => {
				const message = String((error as Error)?.message ?? error);
				log.error("Restart failed: dev3 keeps running", { source: pending.source, error: message });
				this.unseal(deferred ? message : null);
				throw error;
			},
		);
	}

	private armStuck(): void {
		if (this.stuckTimer) clearTimeout(this.stuckTimer);
		this.stuckTimer = setTimeout(() => {
			this.stuckTimer = null;
			if (!this.sealed) return;
			log.error("The restart reported success but dev3 is still running: taking work again", { stuckMs: this.clock.stuckMs });
			this.unseal("dev3 did not restart");
		}, this.clock.stuckMs);
		(this.stuckTimer as { unref?: () => void }).unref?.();
	}

	private unseal(failure: string | null): void {
		this.sealed = false;
		this.pending = null;
		if (failure) this.failure = { message: failure, at: this.clock.now() };
		const resume = [...this.afterUnseal.values()];
		this.afterUnseal.clear();
		this.notify();
		for (const run of resume) {
			try {
				run();
			} catch (error) {
				log.warn("Could not resume work held by the restart", { error: String(error) });
			}
		}
	}

	private notify(): void {
		const state = this.state();
		for (const listener of this.listeners) {
			try {
				listener(state);
			} catch (error) {
				log.warn("Restart gate listener failed", { error: String(error) });
			}
		}
	}
}

/** The host's gate. Tests build their own `RestartGate`. */
export const restartGate = new RestartGate();

/**
 * A restart through the gate, for its callers: the result when it ran now, `waiting` when work holds it off (it runs
 * by itself later) or it joined one already pending.
 */
export async function restartWhenIdle<T extends { restarting: boolean; message?: string }>(
	source: RestartSource,
	perform: () => Promise<T>,
	gate: RestartGate = restartGate,
): Promise<{ result: T } | { waiting: number }> {
	const decision = gate.requestRestart({ source, perform });
	if (decision.state === "now") return { result: await decision.result };
	return { waiting: decision.working };
}
