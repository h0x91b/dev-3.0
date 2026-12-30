/**
 * The one place an app restart waits for dev3 Agent work (decisions/2026/12/21/restart-waits-for-dev3-agent-work.md).
 * Work takes a lease; a restart asked for while any lease is out waits, and runs once the last one goes. The gate seals
 * in that same tick, so no turn starts between "nothing works" and the restart. There is no timeout: no turn is cut off.
 * A restart that waited also waits for the user to stop typing (`untilQuiet`), then for text not on disk yet in
 * any window (`draftsHeld`; decisions/2026/12/27/unsent-text-on-disk.md), and keeps taking work while it does. Only the user's explicit agreement lets it drop the
 * drafts there were at that moment (`discardDrafts`); it never shortens the wait for agents.
 * A restart also pauses the agents: each at its next complete tool batch, and no new turn starts. Typing and drafts
 * then hold only the restart itself (decisions/2026/12/23/manual-restart-parks-agents.md). An automatic one does so
 * after ten minutes for background commands, and lets the agents go for a while when it cannot happen
 * (decisions/2026/12/28/automatic-restart-parks-agents.md).
 * One a person asked for first waits for the background commands that run then, and the agents work on meanwhile; the
 * agents pause after them, so commands begun meanwhile hold it too but cannot do so for ever. Only commands named in
 * `cutCommands` are cut off (decisions/2026/12/30/a-restart-names-the-commands-it-cuts.md).
 * A quit that waits is the same thing without the start afterwards (decisions/2026/12/27/quit-asks-while-agents-work.md).
 */
import { createLogger } from "./logger";
import { cardMovesPending, cardMovesSettled } from "./pending-card-moves";
import { chatOfWorkKey, IDLE_RESTART_WAIT, type RestartChat, type RestartConsent, type RestartSource, RESTART_HELD_ERROR, startOfWorkKey, type StartingTask, type RestartWaitState } from "../shared/restart-wait";
import { OWN_AGENT_NAME } from "../shared/own-agent-name";

const log = createLogger("restart-gate");

/** A restart that reported success but left this process alive this long did not happen: the gate opens again. */
export const RESTART_STUCK_MS = 3 * 60_000;
/** The same quiet window the renderer's update countdown waits for (`UPDATE_RESTART_QUIET_MS` in GlobalHeader). */
export const RESTART_TYPING_QUIET_MS = 30_000;
/**
 * How long an automatic restart waits for background commands, from the moment it asks: one started later shares that
 * time. Then it parks the agents. One a person asked for has no such limit.
 */
export const COMMAND_UPDATE_WAIT_MS = 10 * 60_000;
/** The longest an automatic restart keeps a chat paused: past it the agents work on. */
export const PARK_LIMIT_MS = 15 * 60_000;
/** How long they then work before it parks them again; doubles each time. */
export const PARK_REST_MS = 30 * 60_000;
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
	readonly key: string;
	/** Idempotent. */
	release(): void;
}

/** Thrown by work refused because a restart runs, or waits with the agents paused. Callers queue what they can. */
export class RestartSealedError extends Error {
	constructor() {
		super(RESTART_HELD_ERROR);
		this.name = "RestartSealedError";
	}
}

/** `waits`: an update nobody clicked for. `person`: one asked for, or a quit. `now`: nothing is waited for any more. */
export type RestartCommandMode = "none" | "waits" | "person" | "now";

/** Background commands a restart may cut off: those the person saw named, by id, or whatever runs. */
export type CutCommands = readonly string[] | "all";

/** The ids of commands a window says the person saw named; undefined when it names none. From a remote tab too. */
export function commandIds(value: unknown): string[] | undefined {
	return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string" && id.length <= 64).slice(0, 500) : undefined;
}

export interface RestartRequest<T extends { restarting: boolean }> {
	source: RestartSource;
	/** Restart without waiting for these; without it, every command that is no service is waited for. */
	cutCommands?: CutCommands;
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
	/** Agents stay paused and new turns wait: once the commands a person's restart waits for ended, in turns with work for an automatic one. */
	parks: boolean;
	/** The commands a person agreed to cut off. */
	cut: ReadonlySet<string> | "all";
	/** The commands that ran when a person asked: the agents work on until these end. Null once they have. */
	awaited: Set<Lease> | null;
	/** Why an automatic one let the agents work on after {@link PARK_LIMIT_MS}, until it parks them again. */
	gaveWay: RestartWaitState["gaveWay"];
	/** How often it did. */
	releases: number;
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
	/** {@link COMMAND_UPDATE_WAIT_MS} unless given. */
	commandWaitMs?: number;
}

export interface RestartProbes {
	/** `by`: the page that agreed; only its own click may land just after `since`. */
	untilQuiet: (now: number, since: number, by: string | null) => number;
	draftsHeld: (now: number, consent: RestartConsent | null) => number;
}

export class RestartGate {
	private pauses = new Set<{ key: string; since: number; commit: () => void; thaw: () => void }>();
	/** An automatic restart's next stage: park the agents, let them go, park them again. */
	private stageTimer: ReturnType<typeof setTimeout> | null = null;
	private leases = new Map<string, number>();
	/** Those of {@link holdCommand} with their work keys, counted in `leases` as well. */
	private commands = new Map<Lease, string>();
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

	/** A new turn: refused too while a restart parks the agents, so paused agents wait for nothing new. */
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

	/** A background command: chats that paused go on while one holds a restart that lets the agents work. */
	holdCommand(key: string): Lease {
		const lease = this.take(key);
		this.commands.set(lease, key);
		if (this.waitsForCommands()) {
			this.thawAll();
			this.notify();
		}
		return {
			key,
			release: () => {
				this.commands.delete(lease);
				this.commandGone(lease);
				lease.release();
			},
		};
	}

	/** The last command that ran when the person asked has ended: the agents pause, so nothing new keeps the restart waiting. */
	private commandGone(lease: Lease): void {
		const pending = this.pending;
		if (!pending?.awaited?.delete(lease) || pending.awaited.size > 0 || this.sealed) return;
		pending.awaited = null;
		pending.parks = true;
		log.info(`The commands the restart waited for ended: ${OWN_AGENT_NAME} chats pause`, { source: pending.source, begunMeanwhile: this.commands.size });
	}

	/** A person's restart takes its course: it waits for the commands it may not cut, and only then pauses the agents. */
	private followPerson(cut: CutCommands | undefined): void {
		const pending = this.pending;
		if (!pending || this.sealed) return;
		const stood = pending.parks;
		const known = pending.cut;
		pending.cut = cut === "all" || (cut && known === "all") ? "all" : new Set(cut ? [...(known as ReadonlySet<string>), ...cut] : []);
		pending.awaited = null;
		pending.parks = cut !== undefined;
		// The command desk lets go of services and of the named ones, and may take up others, in this call.
		this.notify();
		if (cut !== undefined || this.pending !== pending || this.sealed) return;
		if (this.commands.size === 0) {
			pending.parks = true;
			return;
		}
		pending.awaited = new Set(this.commands.keys());
		log.info("The restart waits for background commands", { source: pending.source, commands: this.commands.size });
		this.thawAll();
		if (stood) this.runReopened();
	}

	/** Whether a person agreed to cut this command off. */
	cutsCommand(id: string): boolean {
		return !!this.pending && (this.pending.cut === "all" || this.pending.cut.has(id));
	}

	/** How background commands hold the restart now. */
	commandMode(): RestartCommandMode {
		if (!this.pending) return "none";
		if (this.sealed || (this.pending.attended ? this.pending.cut === "all" : this.pending.parks)) return "now";
		return this.pending.attended ? "person" : "waits";
	}

	private waitsForCommands(): boolean {
		return !!this.pending && !this.pending.parks && !this.pending.gaveWay && !this.sealed && this.commands.size > 0;
	}

	isSealed(): boolean {
		return this.sealed;
	}

	/**
	 * A complete batch yields its lease and waits; the worker stays alive until exit. Not while a background command
	 * holds an automatic restart, nor while that one lets the agents work on. Typing and drafts never end a pause.
	 */
	pauseBatch(lease: Lease, commit: () => void, resume: () => void): (() => void) | null {
		if (!this.pending || this.sealed || this.waitsForCommands() || this.pending.gaveWay) return null;
		const thaw = () => {
			if (this.pauses.delete(pause)) resume();
		};
		const pause = { key: lease.key, since: this.clock.now(), commit, thaw };
		this.pauses.add(pause);
		log.info(`A ${OWN_AGENT_NAME} chat paused for the restart`, { source: this.pending.source, paused: this.pauses.size });
		lease.release();
		return thaw;
	}

	private stageAfter(ms: number, run: () => void): void {
		this.stopStage();
		this.stageTimer = setTimeout(run, Math.max(0, ms));
		(this.stageTimer as { unref?: () => void }).unref?.();
	}

	private stopStage(): void {
		if (this.stageTimer) clearTimeout(this.stageTimer);
		this.stageTimer = null;
	}

	/** An automatic restart pauses every chat from here on, for {@link PARK_LIMIT_MS} at most. */
	private park(): void {
		const pending = this.pending;
		if (!pending || this.sealed) return;
		const now = this.clock.now();
		// Someone at the desk, or text nobody saves overnight: pausing the agents again would win nothing.
		if (pending.gaveWay && this.holdNow(now)) return this.stageAfter(RESTART_TYPING_QUIET_MS, () => this.park());
		pending.parks = true;
		pending.gaveWay = null;
		log.info(`The automatic restart pauses ${OWN_AGENT_NAME} chats`, { source: pending.source, working: this.leases.size, paused: this.pauses.size });
		const oldest = Math.min(now, ...[...this.pauses].map(({ since }) => since));
		this.stageAfter(oldest + PARK_LIMIT_MS - now, () => this.giveWay());
		this.notify();
	}

	/** It could not happen in time: the agents and what waits for them go on, and it still runs at the first free moment. */
	private giveWay(): void {
		const pending = this.pending;
		if (!pending || this.sealed) return;
		const held = this.leases.size ? null : this.holdNow(this.clock.now());
		pending.gaveWay = !held ? "work" : held.hold === "drafts" ? "drafts" : "typing";
		pending.parks = false;
		log.warn(`The automatic restart could not happen: ${OWN_AGENT_NAME} chats work on`, { source: pending.source, cause: pending.gaveWay, working: this.leases.size, paused: this.pauses.size });
		this.stageAfter(PARK_REST_MS * 2 ** pending.releases++, () => this.park());
		this.thawAll();
		this.notify();
		this.runReopened();
	}

	/** A person asked for the restart an automatic one waits with: from now on it is theirs. */
	private takeOver(): void {
		const pending = this.pending;
		if (!pending || pending.attended) return;
		this.stopStage();
		Object.assign(pending, { attended: true, gaveWay: null, since: this.clock.now() });
		log.info("A person took over the automatic restart", { source: pending.source, working: this.leases.size });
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

	/** The conversations whose agent works: one that only a command keeps here is left out. */
	agentsAtWork(): RestartChat[] {
		const commands = new Map<string, number>();
		for (const key of this.commands.values()) commands.set(key, (commands.get(key) ?? 0) + 1);
		return [...this.leases].flatMap(([key, count]) => (count > (commands.get(key) ?? 0) ? chatOfWorkKey(key) ?? [] : []));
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
		const paused = new Set([...this.pauses].map(({ key }) => key).filter((key) => !this.leases.has(key)));
		return {
			phase: this.sealed || (this.holdBy === "settle" && this.leases.size === 0) ? "restarting" : "waiting",
			...work,
			paused: [...paused].flatMap((key) => chatOfWorkKey(key) ?? []),
			turnsWait: this.refusesTurns(),
			automatic: !this.pending.attended,
			forCommands: this.waitsForCommands(),
			commands: this.commands.size,
			gaveWay: this.pending.gaveWay,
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
			if (!this.sealed && !UNATTENDED_SOURCES.has(request.source)) this.joinPerson(request);
			return { state: "joined", working: this.chats().length, phase: this.sealed ? "restarting" : "waiting" };
		}
		const now = this.clock.now();
		const attended = !UNATTENDED_SOURCES.has(request.source);
		this.pending = { source: request.source, since: now, perform: request.perform, attended, parks: attended, cut: request.cutCommands === "all" ? "all" : new Set(request.cutCommands), awaited: null, gaveWay: null, releases: 0, consent: request.discardDrafts ? { at: now, by: null } : null };
		if (this.leases.size === 0 && this.holdNow(now) === null) {
			log.info(`Restarting now: no ${OWN_AGENT_NAME} work, nobody typing, no unsent draft`, { source: request.source });
			return { state: "now", result: this.seal(false) as Promise<T> };
		}
		if (!attended) this.stageAfter(this.clock.commandWaitMs ?? COMMAND_UPDATE_WAIT_MS, () => this.park());
		if (this.leases.size === 0) this.fireWhenQuiet();
		else {
			log.info(`Restart waits for ${OWN_AGENT_NAME} work`, { source: request.source, working: this.leases.size });
			if (attended) this.followPerson(request.cutCommands);
			this.notify();
		}
		return { state: "deferred", working: this.chats().length };
	}

	/** A person asks while one waits already: an automatic one becomes theirs, and their newest word counts. */
	private joinPerson<T extends { restarting: boolean; message?: string }>(request: RestartRequest<T>): void {
		const pending = this.pending as Pending;
		const joins = !pending.attended;
		this.takeOver();
		const turned = (request.source === "quit") !== (pending.source === "quit");
		if (turned) Object.assign(pending, { source: request.source, since: this.clock.now(), perform: request.perform });
		if (joins || request.cutCommands || (turned && (pending.cut === "all" || pending.cut.size > 0))) this.followPerson(request.cutCommands);
		if (this.pending !== pending || this.sealed) return;
		if (request.discardDrafts) this.discardDrafts();
		else {
			this.notify();
			this.fireWhenQuiet();
		}
	}

	/**
	 * The user agreed to lose the unsent drafts there are right now. Drafts that begin, and windows that see input,
	 * after this still hold the restart; agents are waited for as before. `by`: the page that agreed. It seals only after
	 * {@link CONSENT_SETTLE_MS}, so input another page sends right after the agreement still holds it. False when none waits.
	 */
	discardDrafts(by: string | null = null): boolean {
		if (!this.pending || this.sealed) return false;
		const joins = !this.pending.attended;
		this.takeOver();
		if (joins) this.followPerson(undefined);
		if (!this.pending || this.sealed) return true;
		this.pending.consent = { at: this.clock.now(), by };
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
		this.stopStage();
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
		this.stopStage();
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
			key,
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
	 * The deferred restart's last step. While someone types or a draft waits it stays unsealed (cancel always works) and looks again later; once clear it seals in this same tick, so no turn slips in between.
	 */
	private fireWhenQuiet(): void {
		if (!this.pending || this.sealed || this.leases.size > 0) return;
		const held = this.holdNow(this.clock.now());
		if (held) {
			if (this.quietTimer) clearTimeout(this.quietTimer);
			this.quietTimer = setTimeout(() => {
				this.quietTimer = null;
				this.fireWhenQuiet();
			}, held.hold === "drafts" ? this.clock.draftRecheckMs ?? DRAFT_RECHECK_MS : Math.max(QUIET_RECHECK_MIN_MS, held.waitMs));
			(this.quietTimer as { unref?: () => void }).unref?.();
			const pages = held.hold === "drafts" ? held.pages : 0;
			if (this.holdBy === held.hold && this.heldDrafts === pages) return;
			log.info(`${OWN_AGENT_NAME} work ended: the restart waits`, { source: this.pending.source, hold: held.hold, pages });
			this.holdBy = held.hold;
			this.heldDrafts = pages;
			this.notify();
			return;
		}
		this.stopQuietWait();
		log.info(`${OWN_AGENT_NAME} work ended, nobody types and no draft is unsent: restarting`, { source: this.pending.source });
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
		this.stopStage();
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
		for (const listener of this.listeners) {
			try {
				// Read anew: a listener before this one may have moved the gate on.
				listener(this.state());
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
	options: { discardDrafts?: boolean; cutCommands?: CutCommands } = {},
): Promise<{ result: T } | RestartWaitAnswer> {
	const performSettled = async () => {
		if (cardMovesPending()) await cardMovesSettled();
		return perform();
	};
	const decision = gate.requestRestart({ source, perform: performSettled, discardDrafts: options.discardDrafts, cutCommands: options.cutCommands });
	if (decision.state === "now") return { result: await decision.result };
	const state = gate.state();
	return { waiting: decision.working, commands: state.commands, drafts: state.drafts, typing: state.typing, underWay: state.phase === "restarting" };
}

/** What holds a restart that did not run at once: agents, typing, unsent drafts, or one already under way. */
export interface RestartWaitAnswer {
	waiting: number;
	/** Background commands among it. */
	commands: number;
	drafts: number;
	typing: boolean;
	underWay: boolean;
}
