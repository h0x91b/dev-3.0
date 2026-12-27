/**
 * The one place an app restart waits for dev3 Agent work (decisions/2026/12/21/restart-waits-for-dev3-agent-work.md).
 * Work takes a lease; a restart asked for while any lease is out waits, and runs once the last one goes. The gate seals
 * in that same tick, so no turn starts between "nothing works" and the restart. There is no timeout: no turn is cut off.
 * A restart that waited also waits for the user to stop typing (`untilQuiet`), then for text not on disk yet in
 * any window (`draftsHeld`; decisions/2026/12/27/unsent-text-on-disk.md), and keeps taking work while it does. Only the user's explicit agreement lets it drop the
 * drafts there were at that moment (`discardDrafts`); it never shortens the wait for agents.
 * An automatic one pauses the agents too, but only once no background command holds it: until then they work on
 * (decisions/2026/12/26/update-waits-ten-minutes-for-commands.md).
 * A restart a person asked for also pauses the agents: each at its next complete tool batch, and no new turn starts.
 * Typing and drafts then hold only the restart itself (decisions/2026/12/23/manual-restart-parks-agents.md).
 * A quit that waits is the same thing without the start afterwards (decisions/2026/12/27/quit-asks-while-agents-work.md).
 */
import { createLogger } from "./logger";
import { cardMovesPending, cardMovesSettled } from "./pending-card-moves";
import { chatOfWorkKey, IDLE_RESTART_WAIT, type RestartChat, type RestartConsent, type RestartSource, RESTART_HELD_ERROR, startOfWorkKey, type StartingTask, type RestartWaitState } from "../shared/restart-wait";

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
/** How often a restart held by unsent drafts looks again; heartbeats tell a cleared draft within this. */
export const DRAFT_RECHECK_MS = 1_000;
/**
 * After the user agrees to lose their drafts the restart waits this long before it seals, so a key pressed in another
 * page just after reaches the host first: a page beats on input within a second, and every two seconds anyway.
 */
export const CONSENT_SETTLE_MS = 2_500;

export interface Lease {
	/** Idempotent. */
	release(): void;
}

/** Thrown by work refused because a restart runs, or a person asked for one that waits. Callers queue what they can. */
export class RestartSealedError extends Error {
	constructor() {
		super(RESTART_HELD_ERROR);
		this.name = "RestartSealedError";
	}
}

export interface RestartRequest<T extends { restarting: boolean }> {
	source: RestartSource;
	/** The user agreed, just now, to lose the unsent drafts there are: see {@link RestartGate.discardDrafts}. */
	discardDrafts?: boolean;
	/** Does the restart. Resolving `restarting: false`, or throwing, means this process stays: the gate opens again. */
	perform: () => Promise<T>;
}

/** `working`: conversations it waits for; dev3's own jobs hold it without being counted. */
export type RestartDecision<T> =
	| { state: "now"; result: Promise<T> }
	| { state: "deferred"; working: number }
	| { state: "joined"; working: number; phase: "waiting" | "restarting" };

interface Pending {
	source: RestartSource;
	since: number;
	perform: () => Promise<{ restarting: boolean; message?: string }>;
	/** Asked for by a person at the controls: input before the ask is not typing against it. */
	attended: boolean;
	/** A person asked for it, or joined an automatic one: agents stay paused and new turns wait until it is over. */
	parks: boolean;
	/** When, and in which page, the user agreed to lose the drafts there were; null: every draft holds it. */
	consent: RestartConsent | null;
}

export interface RestartGateClock {
	now: () => number;
	stuckMs: number;
	/** Milliseconds until nobody has typed (after `since`) for the quiet window; 0 = quiet. Read off every window's heartbeat. */
	untilQuiet?: RestartProbes["untilQuiet"];
	/** Windows whose unsent chat input holds the restart; those the agreement covers do not count. */
	draftsHeld?: RestartProbes["draftsHeld"];
	/** {@link DRAFT_RECHECK_MS} unless given. */
	draftRecheckMs?: number;
}

export interface RestartProbes {
	/** `by`: the page that agreed; only its own click may land just after `since`. */
	untilQuiet: (now: number, since: number, by: string | null) => number;
	draftsHeld: (now: number, consent: RestartConsent | null) => number;
}

export class RestartGate {
	private pauses = new Set<{ commit: () => void; thaw: () => void }>();
	private guardTimer: ReturnType<typeof setInterval> | null = null;
	private leases = new Map<string, number>();
	/** Those of {@link holdCommand}, counted in `leases` as well. */
	private commands = new Set<Lease>();
	private pending: Pending | null = null;
	private sealed = false;
	private failure: RestartWaitState["failure"] = null;
	private afterReopen = new Map<string, () => void>();
	private listeners = new Set<(state: RestartWaitState) => void>();
	private stuckTimer: ReturnType<typeof setTimeout> | null = null;
	private quietTimer: ReturnType<typeof setTimeout> | null = null;
	/** What holds a restart once no work is left: the user typing, or unsent drafts in `heldDrafts` windows. */
	private holdBy: "typing" | "drafts" | "settle" | null = null;
	private heldDrafts = 0;
	private probes: RestartProbes;

	constructor(private readonly clock: RestartGateClock = { now: Date.now, stuckMs: RESTART_STUCK_MS }) {
		this.probes = { untilQuiet: clock.untilQuiet ?? (() => 0), draftsHeld: clock.draftsHeld ?? (() => 0) };
	}

	/** The host wires its heartbeat readings in here (`settings-config.ts`). */
	setProbes(probes: RestartProbes): void {
		this.probes = probes;
	}

	/** New work: a lease, or null while the restart runs. Same-tick with the check, so it cannot race the seal. */
	admit(key: string): Lease | null {
		return this.sealed ? null : this.take(key);
	}

	/** A new turn: refused too while a restart a person asked for waits, so paused agents wait for nothing new. */
	admitTurn(key: string): Lease | null {
		return this.refusesTurns() ? null : this.take(key);
	}

	refusesTurns(): boolean {
		return this.sealed || !!this.pending?.parks;
	}

	/** Finishing work already under way (persisting a turn's end): never refused, still waited for. */
	hold(key: string): Lease {
		return this.take(key);
	}

	/** A background command: chats that paused for an automatic restart go on while one holds it. */
	holdCommand(key: string): Lease {
		const lease = this.take(key);
		this.commands.add(lease);
		if (this.waitsForCommands()) {
			this.thawAll();
			this.notify();
		}
		return {
			release: () => {
				this.commands.delete(lease);
				lease.release();
			},
		};
	}

	private waitsForCommands(): boolean {
		return !!this.pending && !this.pending.parks && !this.sealed && this.commands.size > 0;
	}

	isSealed(): boolean {
		return this.sealed;
	}

	/**
	 * A complete batch yields its lease and waits; the worker stays alive until exit. For an automatic restart only while
	 * nobody types, no draft waits and no background command holds it; for one a person asked for always, until it runs, fails or is cancelled.
	 */
	pauseBatch(lease: Lease, commit: () => void, resume: () => void): (() => void) | null {
		if (!this.pending || this.sealed || this.waitsForCommands() || (!this.pending.parks && this.holdNow(this.clock.now()))) return null;
		const thaw = () => {
			if (!this.pauses.delete(pause)) return;
			if (!this.pauses.size && this.guardTimer) {
				clearInterval(this.guardTimer);
				this.guardTimer = null;
			}
			resume();
		};
		const pause = { commit, thaw };
		this.pauses.add(pause);
		this.guardTimer ??= setInterval(() => {
			if (this.pending && !this.pending.parks && !this.sealed && this.holdNow(this.clock.now())) this.thawAll();
		}, this.clock.draftRecheckMs ?? DRAFT_RECHECK_MS);
		log.info("A dev3 Agent chat paused for the restart", { source: this.pending.source, paused: this.pauses.size });
		lease.release();
		return thaw;
	}

	/** dev3 quits while a restart waits: chats already paused go on from their exact step. */
	commitPaused(): void {
		if (this.sealed) return;
		for (const pause of this.pauses) pause.commit();
	}

	private thawAll(): void {
		for (const pause of [...this.pauses]) pause.thaw();
	}

	/** Everything the gate waits for now: conversations and dev3's own short jobs. */
	working(): number {
		return this.leases.size;
	}

	/** The conversations among it, longest at work first. */
	chats(): RestartChat[] {
		return [...this.leases.keys()].flatMap((key) => chatOfWorkKey(key) ?? []);
	}

	/** The task starts being prepared among it. */
	starts(): StartingTask[] {
		return [...this.leases.keys()].flatMap((key) => startOfWorkKey(key) ?? []);
	}

	/** Runs `run` once turns start again, after a failed or cancelled restart; one per key, the newest wins. */
	whenReopened(key: string, run: () => void): void {
		this.afterReopen.set(key, run);
	}

	state(): RestartWaitState {
		const chats = this.chats();
		const work = { working: chats.length, chats, other: this.leases.size - chats.length, starting: this.starts().length };
		if (!this.pending) return { ...IDLE_RESTART_WAIT, ...work, failure: this.failure };
		return {
			phase: this.sealed || (this.holdBy === "settle" && this.leases.size === 0) ? "restarting" : "waiting",
			...work,
			commandsOnly: this.waitsForCommands() && [...this.leases.values()].reduce((sum, held) => sum + held, 0) === this.commands.size,
			typing: !this.sealed && this.holdBy === "typing" && this.leases.size === 0,
			drafts: !this.sealed && this.holdBy === "drafts" && this.leases.size === 0 ? this.heldDrafts : 0,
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
			const parked = this.pending.parks;
			if (!UNATTENDED_SOURCES.has(request.source)) this.pending.parks = true;
			// Of a quit and a restart the person's newest word counts.
			if (!this.sealed && !UNATTENDED_SOURCES.has(request.source) && (request.source === "quit") !== (this.pending.source === "quit")) {
				Object.assign(this.pending, { source: request.source, since: this.clock.now(), perform: request.perform, attended: true });
				this.notify();
			}
			if (request.discardDrafts) this.discardDrafts();
			else if (this.pending.parks !== parked) this.notify();
			return { state: "joined", working: this.chats().length, phase: this.sealed ? "restarting" : "waiting" };
		}
		const now = this.clock.now();
		this.pending = { source: request.source, since: now, perform: request.perform, attended: !UNATTENDED_SOURCES.has(request.source), parks: !UNATTENDED_SOURCES.has(request.source), consent: request.discardDrafts ? { at: now, by: null } : null };
		if (this.leases.size === 0 && this.holdNow(now) === null) {
			log.info("Restarting now: no dev3 Agent work, nobody typing, no unsent draft", { source: request.source });
			return { state: "now", result: this.seal(false) as Promise<T> };
		}
		if (this.leases.size === 0) this.fireWhenQuiet();
		else {
			log.info("Restart waits for dev3 Agent work", { source: request.source, working: this.leases.size });
			this.notify();
		}
		return { state: "deferred", working: this.chats().length };
	}

	/**
	 * The user agreed to lose the unsent drafts there are right now. Drafts that begin, and windows that see input,
	 * after this still hold the restart; agents are waited for as before. `by`: the page that agreed. It seals only after
	 * {@link CONSENT_SETTLE_MS}, so input another page sends right after the agreement still holds it. False when none waits.
	 */
	discardDrafts(by: string | null = null): boolean {
		if (!this.pending || this.sealed) return false;
		this.pending.consent = { at: this.clock.now(), by };
		this.pending.parks = true;
		log.info("The user agreed to lose the unsent drafts", { source: this.pending.source, working: this.leases.size });
		if (this.leases.size === 0) this.fireWhenQuiet();
		else this.notify();
		return true;
	}

	/** Drops a restart that still waits. False once it runs: by then it cannot be taken back. */
	cancel(): boolean {
		if (!this.pending || this.sealed) return false;
		log.info("Pending restart cancelled", { source: this.pending.source, working: this.leases.size, hold: this.holdBy });
		this.pending = null;
		this.thawAll();
		this.stopQuietWait();
		this.notify();
		this.runReopened();
		return true;
	}

	/** Test seam: forget every lease, wait and seal, as a fresh host would. */
	resetForTests(): void {
		if (this.stuckTimer) clearTimeout(this.stuckTimer);
		this.stuckTimer = null;
		this.stopQuietWait();
		this.thawAll();
		this.leases.clear();
		this.commands.clear();
		this.pending = null;
		this.sealed = false;
		this.failure = null;
		this.afterReopen.clear();
	}

	private take(key: string): Lease {
		this.leases.set(key, (this.leases.get(key) ?? 0) + 1);
		if (this.pending) {
			// Work arriving during the typing wait is waited for again; its release looks at the typing anew.
			if (this.leases.get(key) === 1) this.stopQuietWait();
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
					// The chat's turn may have ended beside its command.
					if (this.pending) this.notify();
					return;
				}
				this.leases.delete(key);
				if (!this.pending) return;
				if (this.leases.size === 0 && !this.sealed) this.fireWhenQuiet();
				else this.notify();
			},
		};
	}

	/** What would hold the restart now that no work is left: typing first (it may be making a draft), then drafts. */
	private holdNow(now: number): { hold: "typing" | "settle"; waitMs: number } | { hold: "drafts"; pages: number } | null {
		const { consent, attended, since: askedAt } = this.pending as Pending;
		// An agreement is a person at the controls, whatever asked for the restart.
		const since = consent ? consent.at : attended ? askedAt : 0;
		const waitMs = this.probes.untilQuiet(now, since, consent?.by ?? null);
		if (waitMs > 0) return { hold: "typing", waitMs };
		const pages = this.probes.draftsHeld(now, consent);
		if (pages > 0) return { hold: "drafts", pages };
		const settleMs = consent ? consent.at + CONSENT_SETTLE_MS - now : 0;
		return settleMs > 0 ? { hold: "settle", waitMs: settleMs } : null;
	}

	/**
	 * The deferred restart's last step. While someone types or a draft waits it stays unsealed (an automatic one lets
	 * agents go on and new turns start; cancel always works) and looks again later; once clear it seals in this same tick, so no turn slips in between.
	 */
	private fireWhenQuiet(): void {
		if (!this.pending || this.sealed || this.leases.size > 0) return;
		const held = this.holdNow(this.clock.now());
		if (held) {
			if (!this.pending.parks) this.thawAll();
			if (this.leases.size) return;
			if (this.quietTimer) clearTimeout(this.quietTimer);
			this.quietTimer = setTimeout(() => {
				this.quietTimer = null;
				this.fireWhenQuiet();
			}, held.hold === "drafts" ? this.clock.draftRecheckMs ?? DRAFT_RECHECK_MS : Math.max(QUIET_RECHECK_MIN_MS, held.waitMs));
			(this.quietTimer as { unref?: () => void }).unref?.();
			const pages = held.hold === "drafts" ? held.pages : 0;
			if (this.holdBy === held.hold && this.heldDrafts === pages) return;
			log.info("dev3 Agent work ended: the restart waits", { source: this.pending.source, hold: held.hold, pages });
			this.holdBy = held.hold;
			this.heldDrafts = pages;
			this.notify();
			return;
		}
		this.stopQuietWait();
		log.info("dev3 Agent work ended, nobody types and no draft is unsent: restarting", { source: this.pending.source });
		void this.seal(true).catch(() => {});
	}

	private stopQuietWait(): void {
		if (this.quietTimer) clearTimeout(this.quietTimer);
		this.quietTimer = null;
		this.holdBy = null;
		this.heldDrafts = 0;
	}

	/** Seals synchronously, then runs the restart. `deferred`: nobody awaits it, so a failure is reported here. */
	private seal(deferred: boolean): Promise<{ restarting: boolean; message?: string }> {
		const pending = this.pending as Pending;
		this.sealed = true;
		this.notify();
		let run: Promise<{ restarting: boolean; message?: string }>;
		try {
			for (const pause of this.pauses) pause.commit();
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
		this.thawAll();
		if (failure) this.failure = { message: failure, at: this.clock.now() };
		this.notify();
		this.runReopened();
	}

	private runReopened(): void {
		const resume = [...this.afterReopen.values()];
		this.afterReopen.clear();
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
 * by itself later) or it joined one already pending. Card moves still under way land first.
 */
export async function restartWhenIdle<T extends { restarting: boolean; message?: string }>(
	source: RestartSource,
	perform: () => Promise<T>,
	gate: RestartGate = restartGate,
	options: { discardDrafts?: boolean } = {},
): Promise<{ result: T } | RestartWaitAnswer> {
	const performSettled = async () => {
		if (cardMovesPending()) await cardMovesSettled();
		return perform();
	};
	const decision = gate.requestRestart({ source, perform: performSettled, discardDrafts: options.discardDrafts });
	if (decision.state === "now") return { result: await decision.result };
	const state = gate.state();
	return { waiting: decision.working, drafts: state.drafts, typing: state.typing, underWay: state.phase === "restarting" };
}

/** What holds a restart that did not run at once: agents, typing, unsent drafts, or one already under way. */
export interface RestartWaitAnswer {
	waiting: number;
	drafts: number;
	typing: boolean;
	underWay: boolean;
}
