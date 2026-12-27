/**
 * Which worker a dev3 Agent chat's turn runs in. A hang or a crash takes every chat of its worker along, so running chats
 * spread over workers until the maximum, and only then share. decisions/2026/12/24/harness-worker-pool.md
 */
import type { HarnessAccountWorker } from "./account-worker";
import { logWorkerStarted } from "./worker-health-log";

/**
 * All of dev3's chat workers together, not one account's. A worker holds one account's env and one agent extension set,
 * so it can never be shared across those: more of them running at once than this gets each one worker all the same.
 */
export const MAX_HARNESS_WORKERS = 32;
/**
 * How many load pi at once. JavaScriptCore has one compiler lock per process and a cold worker takes it all the time,
 * so a crowd of them stops dev3's main thread too: 64 at once froze it for 20 s.
 */
export const MAX_STARTING_WORKERS = 4;
/** While others load, this many chats fill a warm worker before one more goes to a cold one: a first turn there takes seconds. */
export const CHATS_ON_WARM_WORKER = 4;
/** The last idle worker stays, so the next turn starts warm. None is started before a turn needs it. */
export const MIN_HARNESS_WORKERS = 1;

/** What every chat of one worker has in common. */
export interface WorkerKind {
	accountId: string;
	/** Module state an extension leaves never reaches a turn that did not load it. */
	extensionSet: string;
	/** What the worker was spawned with: a rotated key or a moved agent dir needs a new worker. */
	config: string;
}

interface Slot extends WorkerKind {
	worker: HarnessAccountWorker;
	/** Chats it ran or was given. */
	chats: Set<string>;
	/** Starts another one like it. */
	spawn: () => HarnessAccountWorker;
}

const sameKind = (a: WorkerKind, b: WorkerKind): boolean => a.accountId === b.accountId && a.extensionSet === b.extensionSet;
const loadOf = (slots: readonly Slot[]): number => slots.reduce((sum, { worker }) => sum + worker.load, 0);
const least = (slots: readonly Slot[]): Slot | undefined => slots.reduce<Slot | undefined>((best, slot) => (!best || slot.worker.load < best.worker.load ? slot : best), undefined);

export class HarnessWorkerPool {
	private slots: Slot[] = [];
	/** Takes no new chat, still finishing the turns it has. */
	private readonly leaving = new Set<HarnessAccountWorker>();

	constructor(private max: number = MAX_HARNESS_WORKERS, private maxStarting: number = MAX_STARTING_WORKERS) {}

	/** Living workers, the leaving ones included. */
	get size(): number {
		this.prune();
		return this.slots.length + this.leaving.size;
	}

	/** Entries kept, dead ones included, so pruning is observable. */
	get entries(): number {
		return this.slots.length;
	}

	/** The JS heap of each living worker, garbage included. `here`: only of those that run in dev3's own process. */
	heapsMb(here = false): number[] {
		this.prune();
		return [...this.slots.map(({ worker }) => worker), ...this.leaving].filter((worker) => !here || worker.runsHere).map(({ heapMb }) => heapMb);
	}

	setMax(max: number, maxStarting: number = MAX_STARTING_WORKERS): void {
		this.max = max;
		this.maxStarting = maxStarting;
	}

	/** An idle worker over the maximum ends at once. */
	readonly surplus = (): boolean => this.size > this.max;
	/** Whether an idle worker stays past its idle time. */
	readonly keep = (): boolean => this.size <= MIN_HARNESS_WORKERS;

	/** The worker for one turn of `chat`, held for it until the turn starts; without a chat, any of the kind. */
	place(kind: WorkerKind, chat: string | undefined, spawn: () => HarnessAccountWorker): HarnessAccountWorker {
		this.prune();
		for (const slot of this.slots.filter((each) => sameKind(each, kind))) {
			// A silent worker keeps the turns it has, until it answers or is ended: a new one must not join them.
			if (slot.worker.notResponding) this.leave(slot, "it stopped responding");
			else if (slot.config !== kind.config) this.leave(slot, "the account's settings changed");
		}
		const own = this.slots.filter((each) => sameKind(each, kind));
		let slot = this.choose(own, chat);
		if (!slot) {
			slot = this.start(kind, spawn);
			// One set per account at a time: the old set is what the user disabled or replaced.
			if (kind.extensionSet) this.retire((each) => each.accountId === kind.accountId && each.extensionSet !== "" && each.extensionSet !== kind.extensionSet, "the account's agent extensions changed");
		}
		if (chat !== undefined) {
			slot.chats.add(chat);
			slot.worker.hold(chat);
			this.grow();
		}
		return slot.worker;
	}

	private start(kind: WorkerKind, spawn: () => HarnessAccountWorker): Slot {
		const { accountId, extensionSet, config } = kind;
		const slot: Slot = { accountId, extensionSet, config, worker: spawn(), chats: new Set(), spawn };
		this.slots.push(slot);
		logWorkerStarted(accountId, this.size, this.max);
		slot.worker.warmUp(() => this.grow());
		return slot;
	}

	private get startsAreFull(): boolean {
		return this.slots.filter(({ worker }) => worker.starting).length >= this.maxStarting;
	}

	/** Starts the next workers where chats share, so their next turns find them warm. */
	private grow(): void {
		this.prune();
		while (!this.startsAreFull && this.size < this.max) {
			const crowding = (slot: Slot) => {
				const all = this.slots.filter((each) => sameKind(each, slot));
				return all.reduce((sum, { worker }) => sum + worker.chatCount, 0) / all.length;
			};
			const crowded = this.slots.reduce<Slot | undefined>((best, slot) => (crowding(slot) > (best ? crowding(best) : 1) ? slot : best), undefined);
			if (!crowded) return;
			try {
				this.start(crowded, crowded.spawn);
			} catch {
				// The build lost its pi chunk; the next turn that needs a worker reports it.
				return;
			}
		}
	}

	/** Undefined asks for a new worker. */
	private choose(own: readonly Slot[], chat: string | undefined): Slot | undefined {
		// A chat and its subagents share one fate, and one queue for what they ask the user.
		const family = chat === undefined ? undefined : own.find(({ worker }) => worker.serves(chat));
		if (family) return family;
		if (chat !== undefined && own.some(({ worker }) => worker.starting)) {
			const warm = least(own.filter(({ worker }) => !worker.starting && worker.chatCount < CHATS_ON_WARM_WORKER));
			if (warm) return warm;
		}
		const load = least(own)?.worker.load;
		const calmest = own.filter(({ worker }) => worker.load === load);
		// Else the oldest, so the ones a burst added fall idle and end.
		const best = calmest.find(({ chats }) => chat !== undefined && chats.has(chat)) ?? calmest.find(({ worker }) => !worker.starting) ?? calmest[0];
		// While enough of them load, a chat shares: its turn starts sooner there than in one more cold worker.
		if (best && (chat === undefined || load === 0 || this.startsAreFull)) return best;
		return this.room(own) ? undefined : best;
	}

	/** Whether one more worker may start for the kind `own` belongs to; at the maximum, a kind with more than its share gives one up. */
	private room(own: readonly Slot[]): boolean {
		const needed = own.length ? loadOf(own) / own.length : Number.POSITIVE_INFINITY;
		const others = this.slots.filter((slot) => slot !== own[0] && slot === this.slots.find((each) => sameKind(each, slot))).map((slot) => this.slots.filter((each) => sameKind(each, slot)));
		// The last place goes to the most crowded kind, or the one that just gave a worker up would take it back.
		if (this.size === this.max - 1) return others.every((all) => loadOf(all) / all.length <= needed);
		if (this.size < this.max) return true;
		let donor: { slot: Slot; after: number } | undefined;
		for (const all of others) {
			const load = loadOf(all);
			const after = all.length > 1 ? load / (all.length - 1) : load === 0 ? 0 : Number.POSITIVE_INFINITY;
			if (after < needed && (!donor || after < donor.after)) donor = { slot: least(all) as Slot, after };
		}
		// One at a time: a busy one frees its place only once its turns end.
		if (donor && (donor.slot.worker.idle || this.leaving.size === 0)) this.leave(donor.slot, "another account needs the place", true);
		return own.length === 0 || this.size < this.max;
	}

	/** Its running turns finish; `held`: so do those given to it and not started yet. */
	private leave(slot: Slot, reason: string, held = false): void {
		this.slots = this.slots.filter((each) => each !== slot);
		slot.worker.retire(reason, held);
		if (slot.worker.isAlive) this.leaving.add(slot.worker);
	}

	retire(which: (kind: WorkerKind) => boolean, reason: string): void {
		for (const slot of this.slots.filter(which)) this.leave(slot, reason);
	}

	/** Ends them at once: their turns end `interrupted`. */
	async stop(which: (kind: WorkerKind) => boolean, reason: string): Promise<void> {
		const ending = this.slots.filter(which);
		this.slots = this.slots.filter((each) => !ending.includes(each));
		await Promise.all(ending.map(({ worker }) => worker.terminate(reason)));
	}

	async stopAll(reason: string): Promise<void> {
		const all = [...this.slots.map(({ worker }) => worker), ...this.leaving];
		this.slots = [];
		this.leaving.clear();
		await Promise.all(all.map((worker) => worker.terminate(reason)));
	}

	private prune(): void {
		if (this.slots.some(({ worker }) => !worker.isAlive)) this.slots = this.slots.filter(({ worker }) => worker.isAlive);
		for (const worker of this.leaving) if (!worker.isAlive) this.leaving.delete(worker);
	}
}
