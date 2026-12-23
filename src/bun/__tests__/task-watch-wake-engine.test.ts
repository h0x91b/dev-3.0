/**
 * The Task Watch wake engine on a fake clock: real rules, real wake file on a redirected
 * disk, fake snapshot/memory source, fake parent and a recording deliverer. Proves the
 * engine is event-driven (no periodic timer), batches bursts, never repeats an event,
 * waits for a receivable parent without retrying on its own, and reconciles after restart.
 */

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { rmSync } from "node:fs";

const home = vi.hoisted(() => require("node:fs").mkdtempSync(`${require("node:os").tmpdir()}/dev3-wake-engine-`) as string);
vi.mock("../paths", () => ({ DEV3_HOME: home, OPS_DIR: `${home}/ops`, SANDBOX_DIR: `${home}/sandbox` }));
vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));

import { NEXT_CHECK_EVENT_ID, WAKE_GRACE_MS, WAKE_MIN_GAP_MS, type WakeCondition, type WakeParentState, type WakeTargetInput } from "../../shared/task-watch-wake";
import { readWakeFile, setWakeOptIn, taskWatchDir, updateWakeFile } from "../task-watch-wake-store";
import { TaskWatchWakeEngine, WAKE_MAX_RETRIES, WAKE_MAX_WAIT_MS, WAKE_QUIET_MS, WAKE_RETRY_MS, WAKE_TIMER_CHUNK_MS, type WakeClock, type WakeDeliveryResult } from "../task-watch-wake";

const PARENT = "9c9f7117-0000-4000-8000-000000000001";
const PROJECT = "a1c9fe4e-8389-4214-9018-4a2580c261f0";
const T0 = Date.parse("2026-12-21T12:00:00.000Z");

class FakeClock implements WakeClock {
	t = T0;
	private seq = 0;
	timers = new Map<number, { at: number; fn: () => void }>();
	now = () => this.t;
	setTimeout = (fn: () => void, ms: number) => {
		const id = ++this.seq;
		this.timers.set(id, { at: this.t + ms, fn });
		return id;
	};
	clearTimeout = (handle: unknown) => {
		this.timers.delete(handle as number);
	};
	/** Move time forward, firing due timers in order. */
	async advance(ms: number, engine: TaskWatchWakeEngine): Promise<void> {
		const end = this.t + ms;
		for (;;) {
			const next = [...this.timers.entries()].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
			if (!next) break;
			this.timers.delete(next[0]);
			this.t = next[1].at;
			next[1].fn();
			await engine.idle();
		}
		this.t = end;
		await engine.idle();
	}
}

interface Child {
	key: string;
	ref: string;
	closed?: boolean;
	status?: string;
	reviewTask?: boolean;
	manualCompletion?: boolean;
	lastReportAt?: string | null;
	prNumber?: number | null;
	conditions: WakeCondition[];
	memory?: Partial<WakeTargetInput["memory"]>;
}

function harness() {
	const clock = new FakeClock();
	const state = { parent: "receivable" as WakeParentState, children: [] as Child[], watchedPrs: new Set<number>(), fail: false };
	const sent: Array<{ text: string; subject: string; drop: (why: string) => void }> = [];
	const deliverResult: { current: WakeDeliveryResult } = { current: { status: "delivered", messageId: "m", durable: true } };
	const make = (bootId: string) => new TaskWatchWakeEngine({
		clock,
		bootId,
		listOptedIn: async () => [{ parentTaskId: PARENT, projectId: PROJECT }],
		parent: async () => ({ state: state.parent, watchedPrs: state.watchedPrs }),
		targets: async () => state.children.map((child) => ({
			key: child.key, ref: child.ref, closed: child.closed ?? false, status: child.status ?? "in-progress", reviewTask: child.reviewTask ?? false, manualCompletion: child.manualCompletion ?? false,
			lastReportAt: child.lastReportAt ?? null, prNumber: child.prNumber ?? null, conditions: child.conditions,
			memory: { hold: false, holdOnUser: false, snoozed: false, snoozeUntil: null, nextCheck: null, acked: new Set(), muted: false, ...child.memory },
		})),
		deliver: async (_ref, text, subject, attempt) => {
			if (state.fail) throw new Error("pane-absent");
			sent.push({ text, subject, drop: attempt.onDropped });
			return { ...deliverResult.current, messageId: `m${sent.length}` };
		},
	});
	return { clock, state, sent, deliverResult, make };
}

const iso = (ms: number) => new Date(ms).toISOString();
const exited = (at: number): WakeCondition => ({ id: "agent-exited", version: iso(at), kind: "agent-exited", actionable: true, since: iso(at) });
const review = (at: number): WakeCondition => ({ id: "review-ready", version: iso(at), kind: "review-ready", actionable: true, since: iso(at) });
const merged = (pr: number, at: number): WakeCondition => ({ id: `pr-merged-open:${pr}`, version: "1", kind: "pr-merged-open", actionable: true, since: iso(at) });
const child = (n: number, conditions: WakeCondition[], extra: Partial<Child> = {}): Child => ({ key: `${PROJECT}:child-${n}`, ref: `seq:${n}`, conditions, ...extra });

async function changeAndSettle(engine: TaskWatchWakeEngine, clock: FakeClock): Promise<void> {
	engine.noteChange();
	await clock.advance(WAKE_QUIET_MS, engine);
}

beforeEach(async () => {
	rmSync(taskWatchDir(), { recursive: true, force: true });
	await setWakeOptIn(PARENT, PROJECT, true, new Date(T0 - 60_000));
});

afterAll(() => rmSync(home, { recursive: true, force: true }));

describe("Task Watch wake engine", () => {
	it("stays silent for a parent that did not opt in, and keeps no timer", async () => {
		const h = harness();
		await setWakeOptIn(PARENT, PROJECT, false, new Date(T0));
		h.state.children = [child(1, [exited(T0 - 1000)])];
		const engine = h.make("boot-a");
		await engine.start();
		await changeAndSettle(engine, h.clock);
		expect(h.sent).toHaveLength(0);
		expect(engine.pendingTimers()).toEqual({ debounce: false, dueAt: null });
	});

	it("wakes once for an exited agent, never again on unchanged state, again for a new exit", async () => {
		const h = harness();
		h.state.children = [child(3088, [exited(T0 - 5_000)])];
		const engine = h.make("boot-a");
		await engine.start();
		expect(h.sent).toHaveLength(1);
		expect(h.sent[0].text).toContain(`- <seq:3088> its agent exited while the task is still open [agent-exited@${iso(T0 - 5_000)}]`);
		expect(h.sent[0].subject).toBe("Task Watch: <seq:3088> agent-exited");

		for (let i = 0; i < 5; i++) await changeAndSettle(engine, h.clock);
		expect(h.sent).toHaveLength(1);
		expect(engine.pendingTimers()).toEqual({ debounce: false, dueAt: null });

		await h.clock.advance(WAKE_MIN_GAP_MS, engine);
		h.state.children = [child(3088, [exited(h.clock.now())])];
		await changeAndSettle(engine, h.clock);
		expect(h.sent).toHaveLength(2);
	});

	it("turns a burst of board saves into one evaluation and one message", async () => {
		const h = harness();
		const engine = h.make("boot-a");
		await engine.start();
		h.state.children = [child(1, [exited(T0)]), child(2, [exited(T0)]), child(3, [merged(77, T0 - WAKE_GRACE_MS["pr-merged-open"])])];
		// A save every second keeps the quiet window open; the ceiling still fires.
		for (let i = 0; i < 30; i++) {
			engine.noteChange();
			await h.clock.advance(1_000, engine);
		}
		expect(h.sent).toHaveLength(1);
		expect(h.clock.now() - T0).toBeGreaterThanOrEqual(WAKE_MAX_WAIT_MS);
		expect(h.sent[0].subject).toBe("Task Watch: 3 events");
		expect(h.sent[0].text.split("\n").filter((line) => line.startsWith("- "))).toHaveLength(3);
		expect(h.sent[0].text).toContain("PR #77 merged, the task is still open [pr-merged-open:77@1]");
	});

	it("waits out the review grace on one timer, and skips a review that was reported", async () => {
		const h = harness();
		h.state.children = [child(10, [review(T0)]), child(11, [review(T0)], { lastReportAt: iso(T0 + 1_000) })];
		const engine = h.make("boot-a");
		await engine.start();
		expect(h.sent).toHaveLength(0);
		expect(engine.pendingTimers().dueAt).toBe(T0 + WAKE_GRACE_MS["review-ready"]);
		await h.clock.advance(WAKE_GRACE_MS["review-ready"], engine);
		expect(h.sent).toHaveLength(1);
		expect(h.sent[0].text).toContain("<seq:10>");
		expect(h.sent[0].text).not.toContain("<seq:11>");
		expect(engine.pendingTimers()).toEqual({ debounce: false, dueAt: null });
	});

	it("never speaks to a hibernated, absent or questioning parent, and does not retry by itself", async () => {
		const h = harness();
		h.state.children = [child(5, [exited(T0)])];
		for (const parent of ["hibernated", "waiting-on-user", "no-live-agent", "closed", "not-coordinator", "unknown"] as const) {
			h.state.parent = parent;
			const engine = h.make("boot-a");
			await engine.start();
			await changeAndSettle(engine, h.clock);
			expect(h.sent).toHaveLength(0);
			expect(engine.status(PARENT)?.blocked).toBe(parent);
			expect(engine.pendingTimers()).toEqual({ debounce: false, dueAt: null });
			engine.stop();
		}
		// The parent waking up is a board save: that change, not a timer, delivers what waited.
		h.state.parent = "receivable";
		const engine = h.make("boot-a");
		await changeAndSettle(engine, h.clock);
		expect(h.sent).toHaveLength(1);
	});

	it("defers a second wake to the per-parent gap instead of sending two in a row", async () => {
		const h = harness();
		h.state.children = [child(1, [exited(T0)])];
		const engine = h.make("boot-a");
		await engine.start();
		expect(h.sent).toHaveLength(1);
		h.state.children.push(child(2, [exited(h.clock.now())]));
		await changeAndSettle(engine, h.clock);
		expect(h.sent).toHaveLength(1);
		expect(engine.status(PARENT)?.blocked).toBe("min-gap");
		await h.clock.advance(WAKE_MIN_GAP_MS, engine);
		expect(h.sent).toHaveLength(2);
		expect(h.sent[1].text).toContain("<seq:2>");
		expect(h.sent[1].text).not.toContain("<seq:1>");
	});

	it("fires a next check at its time, once per date", async () => {
		const h = harness();
		const at = T0 + 30 * 60_000;
		h.state.children = [child(7, [], { memory: { nextCheck: iso(at) } })];
		const engine = h.make("boot-a");
		await engine.start();
		expect(engine.pendingTimers().dueAt).toBe(at);
		await h.clock.advance(at - T0, engine);
		expect(h.sent).toHaveLength(1);
		expect(h.sent[0].text).toContain(`[${NEXT_CHECK_EVENT_ID}@${iso(at)}]`);
		await changeAndSettle(engine, h.clock);
		expect(h.sent).toHaveLength(1);
		const later = h.clock.now() + 10 * 60_000;
		h.state.children = [child(7, [], { memory: { nextCheck: iso(later) } })];
		await changeAndSettle(engine, h.clock);
		await h.clock.advance(later - h.clock.now(), engine);
		expect(h.sent).toHaveLength(2);
	});

	it("respects snooze, ack, hold, closed, muted, manual completion and the parent's own PR watch", async () => {
		const h = harness();
		const old = T0 - 10 * 60_000;
		h.state.watchedPrs = new Set([200]);
		h.state.children = [
			child(1, [exited(old)], { memory: { snoozed: true, snoozeUntil: iso(T0 + 60 * 60_000) } }),
			child(2, [exited(old)], { memory: { acked: new Set([`agent-exited@${iso(old)}`]) } }),
			child(3, [exited(old)], { memory: { hold: true } }),
			child(4, [exited(old)], { closed: true }),
			child(5, [exited(old)], { memory: { muted: true } }),
			child(6, [merged(100, old)], { manualCompletion: true, prNumber: 100 }),
			child(7, [merged(200, old)], { prNumber: 200 }),
			child(8, [{ id: "approval:complete", version: "r1", kind: "approval-pending", actionable: true, since: iso(old) }]),
			child(9, [{ id: "activity-unknown", version: "1", kind: "activity-unknown", actionable: false, since: null }]),
		];
		const engine = h.make("boot-a");
		await engine.start();
		await changeAndSettle(engine, h.clock);
		expect(h.sent).toHaveLength(0);
		// Only the timed snooze arms a timer; nothing else is polled.
		expect(engine.pendingTimers().dueAt).toBe(T0 + 60 * 60_000);
	});

	it("a due check waits for the snooze to end and for the user's answer; a hold on someone else silences only events", async () => {
		const h = harness();
		const at = T0 + 5 * 60_000;
		h.state.children = [
			child(1, [exited(T0)], { memory: { snoozed: true, snoozeUntil: iso(T0 + 60 * 60_000), nextCheck: iso(at) } }),
			child(2, [exited(T0)], { memory: { hold: true, nextCheck: iso(at) } }),
			child(3, [exited(T0)], { memory: { hold: true, holdOnUser: true, nextCheck: iso(at) } }),
		];
		const engine = h.make("boot-a");
		await engine.start();
		expect(h.sent).toHaveLength(0);
		await h.clock.advance(at - T0, engine);
		expect(h.sent).toHaveLength(1);
		const lines = h.sent[0].text.split("\n").filter((line) => line.startsWith("- <"));
		expect(lines).toEqual([expect.stringContaining(`<seq:2> the next check you set is due [next-check@${iso(at)}]`)]);

		// The snooze runs out: its check comes then, by the engine's own timer. The user's answer clears the other.
		expect(engine.pendingTimers().dueAt).toBe(T0 + 60 * 60_000);
		h.state.children[0].memory = { snoozed: false, nextCheck: iso(at), acked: new Set([`agent-exited@${iso(T0)}`]) };
		await h.clock.advance(60 * 60_000, engine);
		expect(h.sent).toHaveLength(2);
		expect(h.sent[1].text).toContain("<seq:1> the next check");
		h.state.children[2].memory = { nextCheck: iso(at), acked: new Set([`agent-exited@${iso(T0)}`]) };
		await h.clock.advance(WAKE_MIN_GAP_MS, engine);
		await changeAndSettle(engine, h.clock);
		expect(h.sent).toHaveLength(3);
		expect(h.sent[2].text).toContain("<seq:3> the next check");
	});

	it("a snooze that runs out delivers what arrived during it, on its own timer", async () => {
		const h = harness();
		const until = T0 + 15 * 60_000;
		h.state.children = [child(1, [exited(T0)], { memory: { snoozed: true, snoozeUntil: iso(until) } })];
		const engine = h.make("boot-a");
		await engine.start();
		expect(h.sent).toHaveLength(0);
		h.state.children = [child(1, [exited(T0)], { memory: { snoozed: false, snoozeUntil: iso(until) } })];
		await h.clock.advance(until - T0, engine);
		expect(h.sent).toHaveLength(1);
	});

	it("a failed delivery records nothing and goes out with the next change", async () => {
		const h = harness();
		h.state.children = [child(1, [exited(T0)])];
		h.state.fail = true;
		const engine = h.make("boot-a");
		await engine.start();
		expect(engine.status(PARENT)?.lastError).toContain("pane-absent");
		expect(engine.pendingTimers()).toEqual({ debounce: false, dueAt: T0 + WAKE_RETRY_MS });
		const read = await readWakeFile(PARENT);
		expect(read.kind === "ok" && read.file.delivered).toEqual({});
		h.state.fail = false;
		await changeAndSettle(engine, h.clock);
		expect(h.sent).toHaveLength(1);
	});

	const check = (n: number, at: number, memory: Partial<WakeTargetInput["memory"]> = {}) => child(n, [], { memory: { nextCheck: iso(at), ...memory } });

	it("wakes at the due moment, not a millisecond before, with no change on any board", async () => {
		const h = harness();
		const at = T0 + 7 * 60_000;
		h.state.children = [check(1, at)];
		const engine = h.make("boot-a");
		await engine.start();
		await h.clock.advance(at - T0 - 1, engine);
		expect(h.sent).toHaveLength(0);
		await h.clock.advance(1, engine);
		expect(h.sent).toHaveLength(1);
		await h.clock.advance(24 * 60 * 60_000, engine);
		expect(h.sent).toHaveLength(1);
		expect(engine.pendingTimers()).toEqual({ debounce: false, dueAt: null });
	});

	it("never sleeps longer than a chunk, so a check 60 days out neither fires early nor overflows the timer", async () => {
		const h = harness();
		const at = T0 + 60 * 24 * 60 * 60_000;
		h.state.children = [check(1, at)];
		const engine = h.make("boot-a");
		await engine.start();
		expect(engine.pendingTimers().dueAt).toBe(at);
		expect([...h.clock.timers.values()].every((timer) => timer.at - h.clock.t <= WAKE_TIMER_CHUNK_MS)).toBe(true);
		await h.clock.advance(at - T0 - 1, engine);
		expect(h.sent).toHaveLength(0);
		expect(engine.pendingTimers().dueAt).toBe(at);
		await h.clock.advance(1, engine);
		expect(h.sent).toHaveLength(1);
	});

	it("catches up right after the machine slept across the due moment", async () => {
		const h = harness();
		h.state.children = [check(1, T0 + 60 * 60_000)];
		const engine = h.make("boot-a");
		await engine.start();
		// The wall clock jumps; the pending timeout fires late, once.
		h.clock.t = T0 + 9 * 60 * 60_000;
		await h.clock.advance(0, engine);
		expect(h.sent).toHaveLength(1);
	});

	it("catches up a check that came due while dev3 was down, once; no restart after a delivery repeats it", async () => {
		const h = harness();
		h.state.children = [check(1, T0 + 60_000)];
		const first = h.make("boot-a");
		await first.start();
		first.stop();
		await h.clock.advance(3 * 60 * 60_000, first);
		expect(h.sent).toHaveLength(0);
		for (const boot of ["boot-b", "boot-c", "boot-d"]) {
			const next = h.make(boot);
			await next.start();
			await h.clock.advance(WAKE_MIN_GAP_MS * 2, next);
			next.stop();
			expect(h.sent).toHaveLength(1);
		}
	});

	it("25 checks due at the same moment arrive in full, eight at a time and each once, though urgent events keep coming", async () => {
		const h = harness();
		const at = T0 + 60_000;
		const checks = Array.from({ length: 25 }, (_, n) => check(100 + n, at));
		h.state.children = [...checks];
		const engine = h.make("boot-a");
		await engine.start();
		await h.clock.advance(60_000, engine);
		expect(h.sent).toHaveLength(1);
		for (let round = 0; round < 3; round++) {
			// Eight fresh exits every minute would fill every notice if urgency alone chose.
			h.state.children = [...h.state.children, ...Array.from({ length: 8 }, (_, n) => child(200 + round * 8 + n, [exited(h.clock.t + 1)]))];
			await h.clock.advance(WAKE_MIN_GAP_MS, engine);
		}
		expect(h.sent).toHaveLength(4);
		const named = h.sent.flatMap(({ text }) => [...text.matchAll(/^- <(seq:\d+)> the next check/gm)].map((m) => m[1]));
		expect(named).toHaveLength(25);
		expect(new Set(named).size).toBe(25);
		for (const { text } of h.sent) expect(text.split("\n").filter((line) => line.startsWith("- <")).length).toBeLessThanOrEqual(8);
		await h.clock.advance(30 * 60_000, engine);
		const all = h.sent.flatMap(({ text }) => [...text.matchAll(/^- <(seq:\d+)> /gm)].map((m) => m[1]));
		expect(all).toHaveLength(25 + 24);
		expect(new Set(all).size).toBe(25 + 24);
	});

	it("a check due while the coordinator works goes out when its turn ends, with no other change", async () => {
		const h = harness();
		h.state.children = [check(1, T0 + 60_000)];
		h.state.parent = "busy";
		const engine = h.make("boot-a");
		await engine.start();
		await h.clock.advance(10 * 60_000, engine);
		expect(h.sent).toHaveLength(0);
		h.state.parent = "receivable";
		// What `onAgentTurnEnded` calls.
		await changeAndSettle(engine, h.clock);
		expect(h.sent).toHaveLength(1);
	});

	it.each(["hibernated", "waiting-on-user", "closed", "not-coordinator", "no-live-agent"] as const)("a due check reaches no %s parent", async (parent) => {
		const h = harness();
		h.state.children = [check(1, T0 - 1)];
		h.state.parent = parent;
		const engine = h.make("boot-a");
		await engine.start();
		await h.clock.advance(60 * 60_000, engine);
		expect(h.sent).toHaveLength(0);
		expect(engine.pendingTimers().dueAt).toBeNull();
	});

	it("a due check of a closed, muted or acknowledged task is silent, and notices turned off silence all", async () => {
		const h = harness();
		const at = T0 - 1;
		h.state.children = [
			child(1, [], { closed: true, memory: { nextCheck: iso(at) } }),
			check(2, at, { muted: true }),
			check(3, at, { acked: new Set([`${NEXT_CHECK_EVENT_ID}@${iso(at)}`]) }),
		];
		const engine = h.make("boot-a");
		await engine.start();
		expect(h.sent).toHaveLength(0);
		h.state.children = [check(4, T0 + 60_000)];
		await changeAndSettle(engine, h.clock);
		await setWakeOptIn(PARENT, PROJECT, false, new Date(h.clock.t));
		await h.clock.advance(60 * 60_000, engine);
		expect(h.sent).toHaveLength(0);
	});

	it("retries a failed hand-over a few spaced times, then waits for a change or the next due moment", async () => {
		const h = harness();
		const later = T0 + 5 * 60 * 60_000;
		h.state.children = [check(1, T0 - 1), check(2, later)];
		h.state.fail = true;
		let attempts = 0;
		const engine = h.make("boot-a");
		const parentOf = engine["deps"].deliver;
		engine["deps"].deliver = (...args) => (attempts++, parentOf(...args));
		await engine.start();
		await h.clock.advance(60 * 60_000, engine);
		expect(attempts).toBe(1 + WAKE_MAX_RETRIES);
		expect(engine.pendingTimers().dueAt).toBe(later);
		h.state.fail = false;
		await h.clock.advance(later - h.clock.t, engine);
		expect(h.sent).toHaveLength(1);
		expect(h.sent[0].text).toContain("<seq:1>");
		expect(h.sent[0].text).toContain("<seq:2>");
	});

	it("after a restart, re-sends a terminal-held wake once, a durable one never", async () => {
		const h = harness();
		h.state.children = [child(1, [exited(T0)])];
		h.deliverResult.current = { status: "held", messageId: null, durable: false };
		const first = h.make("boot-a");
		await first.start();
		expect(h.sent).toHaveLength(1);
		first.stop();

		await h.clock.advance(WAKE_MIN_GAP_MS, first);
		h.deliverResult.current = { status: "held", messageId: null, durable: false };
		const second = h.make("boot-b");
		await second.start();
		expect(h.sent).toHaveLength(2);
		second.stop();

		await h.clock.advance(WAKE_MIN_GAP_MS, second);
		const third = h.make("boot-c");
		await third.start();
		expect(h.sent).toHaveLength(2);
		third.stop();

		// A conversation's inbox is on disk: a restart never re-sends it.
		await updateWakeFile(PARENT, PROJECT, (file) => { file.delivered = {}; file.lastDeliveryAt = null; });
		h.state.children = [child(2, [exited(h.clock.now())])];
		h.deliverResult.current = { status: "held", messageId: null, durable: true };
		const fourth = h.make("boot-d");
		await fourth.start();
		fourth.stop();
		await h.clock.advance(WAKE_MIN_GAP_MS, fourth);
		const fifth = h.make("boot-e");
		await fifth.start();
		expect(h.sent).toHaveLength(3);
	});

	it("an exit wakes only for unfinished work: never in a review column, Has Questions or a PR-review task", async () => {
		const h = harness();
		h.state.children = [
			child(1, [exited(T0)], { status: "review-by-user" }),
			child(2, [exited(T0)], { status: "review-by-ai" }),
			child(3, [exited(T0)], { status: "review-by-colleague" }),
			child(4, [exited(T0)], { status: "user-questions" }),
			child(5, [exited(T0)], { reviewTask: true }),
			child(6, [exited(T0)]),
		];
		const engine = h.make("boot-a");
		await engine.start();
		expect(h.sent).toHaveLength(1);
		expect(h.sent[0].text.split("\n").filter((line) => line.startsWith("- "))).toEqual([expect.stringContaining("<seq:6>")]);
		expect(h.sent[0].text).not.toMatch(/crash/i);
	});

	it("more than eight at once: lists eight, records only those, sends the rest one gap later", async () => {
		const h = harness();
		h.state.children = Array.from({ length: 11 }, (_, i) => child(100 + i, [exited(T0 - (11 - i) * 1000)]));
		const engine = h.make("boot-a");
		await engine.start();
		expect(h.sent).toHaveLength(1);
		const listed = (text: string) => text.split("\n").filter((line) => line.startsWith("- <"));
		expect(listed(h.sent[0].text)).toHaveLength(8);
		expect(h.sent[0].text).toContain("- 3 more come in the next notice");
		const read = await readWakeFile(PARENT);
		expect(read.kind === "ok" && Object.keys(read.file.delivered)).toHaveLength(8);
		expect(engine.pendingTimers().dueAt).toBe(T0 + WAKE_MIN_GAP_MS);

		await h.clock.advance(WAKE_MIN_GAP_MS, engine);
		expect(h.sent).toHaveLength(2);
		expect(listed(h.sent[1].text)).toHaveLength(3);
		expect(h.sent[1].text).not.toContain("more come");
		const all = new Set([...listed(h.sent[0].text), ...listed(h.sent[1].text)].map((line) => line.split(" ")[1]));
		expect(all.size).toBe(11);
		await changeAndSettle(engine, h.clock);
		expect(h.sent).toHaveLength(2);
	});

	it("keeps one id@version apart for different tasks", async () => {
		const h = harness();
		h.state.children = [child(1, [merged(5, T0 - 10 * 60_000)], { prNumber: 5 }), child(2, [merged(5, T0 - 10 * 60_000)], { prNumber: 5 }), child(3, [exited(T0)]), child(4, [exited(T0)])];
		const engine = h.make("boot-a");
		await engine.start();
		expect(h.sent[0].text.split("\n").filter((line) => line.startsWith("- <"))).toHaveLength(4);
		const read = await readWakeFile(PARENT);
		if (read.kind !== "ok") throw new Error("no wake file");
		expect(Object.keys(read.file.delivered).sort()).toEqual([1, 2, 3, 4].map((n) => `${PROJECT}:child-${n}`).sort());
		// A new exit on ONE of them wakes for that one only.
		await h.clock.advance(WAKE_MIN_GAP_MS, engine);
		h.state.children[3] = child(4, [exited(h.clock.now())]);
		await changeAndSettle(engine, h.clock);
		expect(h.sent).toHaveLength(2);
		expect(h.sent[1].text.split("\n").filter((line) => line.startsWith("- <"))).toEqual([expect.stringContaining("<seq:4>")]);
	});

	it("a held wake dropped before it was typed is undone and judged again", async () => {
		const h = harness();
		h.state.children = [child(1, [exited(T0)])];
		h.deliverResult.current = { status: "held", messageId: null, durable: false };
		const engine = h.make("boot-a");
		await engine.start();
		expect(h.sent).toHaveLength(1);
		h.sent[0].drop("the addressed agent moved to pane %9");
		await engine.idle();
		await h.clock.advance(WAKE_QUIET_MS, engine);
		const read = await readWakeFile(PARENT);
		expect(read.kind === "ok" && read.file.delivered).toEqual({});
		// The per-parent gap still applies, then it goes to whoever the coordinator's agent is now.
		await h.clock.advance(WAKE_MIN_GAP_MS, engine);
		expect(h.sent).toHaveLength(2);
		// A second drop report of the first wake changes nothing.
		h.sent[0].drop("late duplicate");
		await h.clock.advance(WAKE_QUIET_MS, engine);
		const after = await readWakeFile(PARENT);
		expect(after.kind === "ok" && Object.keys(after.file.delivered)).toHaveLength(1);
	});

	it("a wake written as sending by a boot that died is sent once more, never twice", async () => {
		const h = harness();
		h.state.children = [child(1, [exited(T0)])];
		await updateWakeFile(PARENT, PROJECT, (file) => {
			file.delivered[`${PROJECT}:child-1`] = { "agent-exited": {
				version: iso(T0), at: iso(T0 - 120_000), wakeId: "w-old", messageId: null, status: "sending", durable: false, bootId: "boot-dead", seenAt: iso(T0 - 120_000),
			} };
			file.lastDeliveryAt = iso(T0 - 120_000);
		});
		const engine = h.make("boot-a");
		await engine.start();
		expect(h.sent).toHaveLength(1);
		const read = await readWakeFile(PARENT);
		expect(read.kind === "ok" && read.file.delivered[`${PROJECT}:child-1`]["agent-exited"]).toMatchObject({ redelivered: true, status: "delivered" });
		engine.stop();
		const next = h.make("boot-b");
		await next.start();
		expect(h.sent).toHaveLength(1);
	});

	it("startup reconcile delivers what changed while dev3 was down, without any change event", async () => {
		const h = harness();
		h.state.children = [child(1, [exited(T0 - 3 * 60 * 60_000)])];
		const engine = h.make("boot-a");
		await engine.start();
		expect(h.sent).toHaveLength(1);
	});
});
