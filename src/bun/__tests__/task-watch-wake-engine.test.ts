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

import { WAKE_MIN_GAP_MS, type WakeCondition, type WakeParentState, type WakeTargetInput } from "../../shared/task-watch-wake";
import { readWakeFile, setWakeOptIn, taskWatchDir, updateWakeFile } from "../task-watch-wake-store";
import { TaskWatchWakeEngine, WAKE_QUIET_MS, WAKE_RETRY_MS, WAKE_TIMER_CHUNK_MS, type WakeClock, type WakeDeliveryResult } from "../task-watch-wake";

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
});
