/**
 * Task Watch wake engine: tells an opted-in, live coordinator once about each actionable
 * change in the tasks it watches. Event-driven end to end — a board save, a memory write,
 * an agent's turn ending, or one timer armed for the earliest due moment (a grace period
 * ending, a next check, the per-parent gap, a failed hand-over). There is no periodic tick, no GitHub call and no model call here: a
 * wake costs the coordinator one turn only when something new and actionable happened.
 *
 * What it never does: start, resume or wake a hibernated agent; type into a prompt or
 * answer a question (delivery goes through `dev3 message`'s held path, which gates both);
 * move, approve or close a task; repeat an event it already delivered.
 *
 * Rules: `src/shared/task-watch-wake.ts`. Ledger and opt-in: `task-watch-wake-store.ts`.
 * The watched set comes from the Task Watch snapshot (<seq:3102>) and its memory overlay
 * (<seq:3103>) through {@link WakeTargetsSource}, so this module derives no conditions itself.
 */

import {
	decideWake,
	taskWatchWakeSubject,
	wrapTaskWatchWakeMessage,
	type WakeDecision,
	type WakeParentState,
	type WakeTargetInput,
} from "../shared/task-watch-wake";
import { randomUUID } from "node:crypto";
import { applyDelivery, deliveredView, listOptedInParents, readWakeFile, settleDelivery, undoDelivery, updateWakeFile, type WakeLedgerEntry } from "./task-watch-wake-store";
import { createLogger } from "./logger";

const log = createLogger("task-watch-wake");

/** A burst of board saves becomes one evaluation: this much quiet, at most this long a wait. */
export const WAKE_QUIET_MS = 3_000;
export const WAKE_MAX_WAIT_MS = 20_000;
/** The due timer sleeps at most this long before it reads the clock again: one `setTimeout` past 24.8 days fires at once, and one across a machine's sleep fires late. */
export const WAKE_TIMER_CHUNK_MS = 5 * 60_000;
/** A wake that could not be handed over is tried again this often, this many times; after that only a change or a new due moment tries. */
export const WAKE_RETRY_MS = 5 * 60_000;
export const WAKE_MAX_RETRIES = 3;

export interface WakeClock {
	now(): number;
	setTimeout(fn: () => void, ms: number): unknown;
	clearTimeout(handle: unknown): void;
}

export const realClock: WakeClock = {
	now: () => Date.now(),
	setTimeout: (fn, ms) => setTimeout(fn, ms),
	clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface WakeParentRef {
	parentTaskId: string;
	projectId: string;
}

export interface WakeParentView {
	state: WakeParentState;
	/** PR numbers the parent has its own `dev3 pr watch` on. */
	watchedPrs: ReadonlySet<number>;
}

export interface WakeDeliveryResult {
	status: Exclude<WakeLedgerEntry["status"], "sending">;
	messageId: string | null;
	durable: boolean;
}

export interface WakeTargetsSource {
	/** The parent's watched tasks with their conditions and memory overlay, at `now`. */
	targets(parent: WakeParentRef, now: number): Promise<WakeTargetInput[]>;
}

export interface WakeDeps extends WakeTargetsSource {
	clock: WakeClock;
	/** Differs per app process: a non-durable delivery from another boot may have been lost. */
	bootId: string;
	listOptedIn(): Promise<WakeParentRef[]>;
	parent(ref: WakeParentRef): Promise<WakeParentView>;
	/**
	 * Hands the text to the parent's agent; throws when it was not delivered. `onDropped`
	 * is called if a held message is dropped before it is typed (opt-out, parent gone,
	 * agent replaced), so the wake is undone and judged again.
	 */
	deliver(ref: WakeParentRef, text: string, subject: string, attempt: { wakeId: string; onDropped: (why: string) => void }): Promise<WakeDeliveryResult>;
	newWakeId?: () => string;
}

/** What the last evaluation of one parent concluded, for `wake status`. */
export interface WakeParentStatus {
	evaluatedAt: number;
	blocked: WakeDecision["blocked"];
	pending: number;
	nextDueAt: number | null;
	lastError: string | null;
}

export class TaskWatchWakeEngine {
	private debounce: unknown = null;
	private burstStartedAt: number | null = null;
	private dueTimer: unknown = null;
	private dueAt: number | null = null;
	private running: Promise<void> | null = null;
	private rerun = false;
	private stopped = false;
	private readonly statuses = new Map<string, WakeParentStatus>();
	private readonly retries = new Map<string, { tried: number; at: number }>();

	constructor(private readonly deps: WakeDeps) {}

	/** Startup reconcile: whatever changed while dev3 was down is judged once, now. */
	start(): Promise<void> {
		this.stopped = false;
		return this.evaluateNow();
	}

	stop(): void {
		this.stopped = true;
		if (this.debounce !== null) this.deps.clock.clearTimeout(this.debounce);
		if (this.dueTimer !== null) this.deps.clock.clearTimeout(this.dueTimer);
		this.debounce = this.dueTimer = null;
		this.burstStartedAt = this.dueAt = null;
	}

	/** Any board save, any memory write, an opt-in change: coalesced into one evaluation. */
	noteChange(): void {
		if (this.stopped) return;
		const now = this.deps.clock.now();
		this.burstStartedAt ??= now;
		if (this.debounce !== null) this.deps.clock.clearTimeout(this.debounce);
		const wait = Math.max(0, Math.min(WAKE_QUIET_MS, this.burstStartedAt + WAKE_MAX_WAIT_MS - now));
		this.debounce = this.deps.clock.setTimeout(() => {
			this.debounce = null;
			this.burstStartedAt = null;
			void this.evaluateNow();
		}, wait);
	}

	private readonly undos = new Set<Promise<void>>();

	private track(work: Promise<void>): void {
		this.undos.add(work);
		void work.finally(() => this.undos.delete(work));
	}

	/** Resolves once no evaluation or undo is running (tests, and a clean shutdown). */
	async idle(): Promise<void> {
		while (this.running || this.undos.size > 0) {
			if (this.running) await this.running;
			await Promise.all([...this.undos]);
		}
	}

	/** Timers this engine holds right now: a debounce and/or one due timer, never a periodic tick. */
	pendingTimers(): { debounce: boolean; dueAt: number | null } {
		return { debounce: this.debounce !== null, dueAt: this.dueTimer !== null ? this.dueAt : null };
	}

	status(parentTaskId: string): WakeParentStatus | null {
		return this.statuses.get(parentTaskId) ?? null;
	}

	/** One evaluation at a time; a change during one runs another right after it. */
	evaluateNow(): Promise<void> {
		if (this.running) {
			this.rerun = true;
			return this.running;
		}
		this.running = (async () => {
			try {
				do {
					this.rerun = false;
					await this.evaluateAll();
				} while (this.rerun && !this.stopped);
			} finally {
				this.running = null;
			}
		})();
		return this.running;
	}

	private async evaluateAll(): Promise<void> {
		if (this.stopped) return;
		let parents: WakeParentRef[];
		try {
			parents = await this.deps.listOptedIn();
		} catch (err) {
			log.warn("Task Watch wake could not list opted-in parents", { error: String(err) });
			return;
		}
		const live = new Set(parents.map((parent) => parent.parentTaskId));
		for (const id of this.statuses.keys()) if (!live.has(id)) this.statuses.delete(id);
		for (const id of this.retries.keys()) if (!live.has(id)) this.retries.delete(id);
		let earliest: number | null = null;
		for (const parent of parents) {
			const due = await this.evaluateParent(parent);
			if (due !== null) earliest = earliest === null ? due : Math.min(earliest, due);
		}
		this.armDue(earliest);
	}

	/** Re-arm the single due timer. It only ever fires for a moment some rule named. */
	private armDue(at: number | null): void {
		if (this.stopped) return;
		if (at === this.dueAt && this.dueTimer !== null) return;
		if (this.dueTimer !== null) this.deps.clock.clearTimeout(this.dueTimer);
		this.dueTimer = null;
		this.dueAt = at;
		if (at !== null) this.sleepUntil(at);
	}

	/** Sleeps in chunks: a chunk that ends early reads only the clock, never a board. */
	private sleepUntil(at: number): void {
		const left = Math.max(0, at - this.deps.clock.now());
		this.dueTimer = this.deps.clock.setTimeout(() => {
			if (this.deps.clock.now() < at) {
				this.sleepUntil(at);
				return;
			}
			this.dueTimer = null;
			this.dueAt = null;
			void this.evaluateNow();
		}, Math.min(left, WAKE_TIMER_CHUNK_MS));
	}

	/** When to try a failed hand-over again, null once the tries are spent. Changes in between do not use them up. */
	private retryAt(parentTaskId: string, now: number): number | null {
		const last = this.retries.get(parentTaskId);
		if (last && last.at > now) return last.at;
		if ((last?.tried ?? 0) >= WAKE_MAX_RETRIES) return null;
		const at = now + WAKE_RETRY_MS;
		this.retries.set(parentTaskId, { tried: (last?.tried ?? 0) + 1, at });
		return at;
	}

	/** A held wake was dropped before it was typed: forget it and judge the parent again. */
	private async undo(ref: WakeParentRef, wakeId: string, why: string): Promise<void> {
		try {
			const { result: removed } = await updateWakeFile(ref.parentTaskId, ref.projectId, (file) => undoDelivery(file, wakeId));
			if (removed > 0) log.info("Task Watch wake dropped before it was typed; undone", { parent: ref.parentTaskId.slice(0, 8), why });
		} catch (err) {
			log.warn("Task Watch wake could not undo a dropped message", { parent: ref.parentTaskId.slice(0, 8), error: String(err) });
		}
		this.noteChange();
	}

	/** Returns the moment this parent wants to be looked at again, if any. */
	private async evaluateParent(ref: WakeParentRef): Promise<number | null> {
		const now = this.deps.clock.now();
		const record = (status: Omit<WakeParentStatus, "evaluatedAt">) => this.statuses.set(ref.parentTaskId, { evaluatedAt: now, ...status });
		let nextEventAt: number | null = null;
		try {
			const read = await readWakeFile(ref.parentTaskId);
			if (read.kind !== "ok" || !read.file.optIn?.enabled) return null;
			const parent = await this.deps.parent(ref);
			// A parent that cannot be told is not worth a snapshot: its change back is a board save anyway.
			if (parent.state !== "receivable") {
				record({ blocked: parent.state, pending: 0, nextDueAt: null, lastError: null });
				return null;
			}
			const targets = await this.deps.targets(ref, now);
			const lastDeliveryAt = read.file.lastDeliveryAt ? Date.parse(read.file.lastDeliveryAt) : null;
			const decision = decideWake({
				parent: parent.state,
				targets,
				delivered: deliveredView(read.file, this.deps.bootId),
				parentWatchedPrs: parent.watchedPrs,
				lastDeliveryAt: Number.isFinite(lastDeliveryAt) ? lastDeliveryAt : null,
				now,
			});
			nextEventAt = decision.nextEventAt;
			record({ blocked: decision.blocked, pending: decision.deliver.length, nextDueAt: decision.nextDueAt, lastError: null });
			if (decision.deliver.length === 0) return decision.nextDueAt;

			// Re-check right before speaking: the parent may have gone to sleep or to a question meanwhile.
			const fresh = await this.deps.parent(ref);
			if (fresh.state !== "receivable") {
				record({ blocked: fresh.state, pending: decision.deliver.length, nextDueAt: null, lastError: null });
				return null;
			}
			const observed = targets.flatMap((target) => [
				...target.conditions.map((condition) => ({ key: target.key, id: condition.id })),
				...(target.memory.nextCheck ? [{ key: target.key, id: "next-check" }] : []),
			]);
			const wakeId = (this.deps.newWakeId ?? randomUUID)();
			await updateWakeFile(ref.parentTaskId, ref.projectId, (file) => applyDelivery(file, {
				events: decision.deliver, observed, wakeId, bootId: this.deps.bootId, now: new Date(now),
			}));
			let result: WakeDeliveryResult;
			try {
				result = await this.deps.deliver(ref, wrapTaskWatchWakeMessage(decision.deliver, decision.overflow), taskWatchWakeSubject(decision.deliver), {
					wakeId,
					onDropped: (why) => this.track(this.undo(ref, wakeId, why)),
				});
			} catch (err) {
				await updateWakeFile(ref.parentTaskId, ref.projectId, (file) => undoDelivery(file, wakeId));
				throw err;
			}
			await updateWakeFile(ref.parentTaskId, ref.projectId, (file) => settleDelivery(file, wakeId, {
				status: result.status, durable: result.durable, messageId: result.messageId,
			}, new Date(this.deps.clock.now())));
			this.retries.delete(ref.parentTaskId);
			log.info("Task Watch wake delivered", {
				parent: ref.parentTaskId.slice(0, 8), events: decision.deliver.length, overflow: decision.overflow, status: result.status,
				kinds: [...new Set(decision.deliver.map((event) => event.kind))].join(","),
			});
			record({ blocked: null, pending: 0, nextDueAt: decision.nextDueAt, lastError: null });
			return decision.nextDueAt;
		} catch (err) {
			// Not delivered and not recorded: a change, a later due moment or one of a few spaced retries tries again.
			const retryAt = this.retryAt(ref.parentTaskId, now);
			const next = retryAt === null || nextEventAt === null ? retryAt ?? nextEventAt : Math.min(retryAt, nextEventAt);
			log.warn("Task Watch wake skipped a parent", { parent: ref.parentTaskId.slice(0, 8), error: String(err), retry: retryAt !== null });
			record({ blocked: null, pending: 0, nextDueAt: next, lastError: String((err as Error)?.message ?? err) });
			return next;
		}
	}
}

export { listOptedInParents };
