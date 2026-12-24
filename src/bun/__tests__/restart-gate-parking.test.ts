/**
 * A restart a person asked for against chats at work, on a synthetic clock with the host's real heartbeat reading.
 * A chat is its loop only: a model request, then a tool batch that completes `everyMs` later and asks the gate to pause.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../logger", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../data", () => ({ getProject: vi.fn(), addTaskFocusMs: vi.fn() }));
vi.mock("../user-activity", () => ({ getUserIdleSeconds: vi.fn() }));

import { msUntilClientsQuiet, pagesHoldingDrafts, recordClientBeat, resetClientBeats } from "../focus-tracker";
import { type Lease, RESTART_TYPING_QUIET_MS, RestartGate } from "../restart-gate";
import type { RestartSource } from "../../shared/restart-wait";

const MIN = 60_000;
let pages: Map<string, { typedAt: number | null; draft: boolean }>;

function beat(id: string): void {
	const page = pages.get(id)!;
	const now = Date.now();
	recordClientBeat({ clientId: id, visible: true, desktop: true, focused: true, inputIdleMs: 0, typingIdleMs: page.typedAt === null ? null : now - page.typedAt, unsentDraft: page.draft }, now);
}

function act(id: string, draft = pages.get(id)?.draft ?? false): void {
	pages.set(id, { typedAt: Date.now(), draft });
	beat(id);
}

/** Time passes; every page beats each 2 s and "desk" is clicked every `clickMs`. */
async function wait(ms: number, clickMs = 0): Promise<void> {
	for (let at = 1_000; at <= ms; at += 1_000) {
		await vi.advanceTimersByTimeAsync(1_000);
		if (clickMs && at % clickMs === 0) act("desk");
		if (at % 2_000 === 0) for (const id of pages.keys()) beat(id);
	}
}

function hostGate(): RestartGate {
	return new RestartGate({
		now: () => Date.now(),
		stuckMs: 60 * MIN,
		untilQuiet: (now, since, by) => msUntilClientsQuiet(RESTART_TYPING_QUIET_MS, now, since, by),
		draftsHeld: pagesHoldingDrafts,
	});
}

function chat(gate: RestartGate, key: string, everyMs: number) {
	const it = { requests: 0, batches: 0, thaws: 0, commits: 0, parkedAt: null as number | null };
	let lease: Lease = gate.admitTurn(key)!;
	const request = () => {
		it.requests++;
		setTimeout(() => {
			it.batches++;
			const paused = gate.pauseBatch(lease, () => void it.commits++, () => {
				it.thaws++;
				it.parkedAt = null;
				lease = gate.hold(key);
				request();
			});
			if (paused) it.parkedAt = Date.now();
			else request();
		}, everyMs);
	};
	request();
	return it;
}

const restarted = () => vi.fn(async () => ({ restarting: true }));

beforeEach(() => {
	vi.useFakeTimers({ now: 1_000_000 });
	resetClientBeats();
	pages = new Map();
	act("desk");
	act("other");
});

afterEach(() => vi.useRealTimers());

/** Two chats at 20 s and 45 s boundaries, a click every 25 s and a draft forgotten in the other window. */
async function busyDesk(source: RestartSource) {
	const gate = hostGate();
	const start = Date.now();
	const fast = chat(gate, "harness:p1:t1", 20_000);
	const slow = chat(gate, "harness:p2:t2", 45_000);
	act("other", true);
	const perform = restarted();
	expect(gate.requestRestart({ source, perform })).toEqual({ state: "deferred", working: 2 });
	return { gate, start, fast, slow, perform };
}

describe("a restart a person asked for pauses the agents and waits for the person", () => {
	it.each(["update", "update-cli", "move-to-applications"] as const)("%s: each chat stops at its first batch; clicks and a forgotten draft hold only the restart", async (source) => {
		const { gate, start, fast, slow, perform } = await busyDesk(source);
		await wait(45_000, 25_000);
		expect([fast.parkedAt! - start, slow.parkedAt! - start]).toEqual([20_000, 45_000]);

		await wait(15 * MIN, 25_000);
		expect(fast).toMatchObject({ requests: 1, batches: 1, thaws: 0, commits: 0 });
		expect(slow).toMatchObject({ requests: 1, batches: 1, thaws: 0, commits: 0 });
		expect(perform).not.toHaveBeenCalled();
		expect(gate.state()).toMatchObject({ phase: "waiting", working: 0, typing: true });

		await wait(RESTART_TYPING_QUIET_MS + 2_000);
		expect(gate.state()).toMatchObject({ typing: false, drafts: 1 });
		await wait(10 * MIN);
		expect(perform).not.toHaveBeenCalled();

		act("other", false);
		await wait(RESTART_TYPING_QUIET_MS - 2_000);
		expect(perform).not.toHaveBeenCalled();
		await wait(4_000);
		expect(perform).toHaveBeenCalledOnce();
		expect(gate.isSealed()).toBe(true);
		await wait(5 * MIN);
		for (const each of [fast, slow]) expect(each).toMatchObject({ requests: 1, batches: 1, thaws: 0, commits: 1 });
	});

	it("cancel lets each chat go on once, from where it stopped", async () => {
		const { gate, fast, slow, perform } = await busyDesk("update");
		await wait(MIN, 25_000);
		expect(gate.cancel()).toBe(true);
		expect(gate.cancel()).toBe(false);
		for (const each of [fast, slow]) expect(each).toMatchObject({ requests: 2, batches: 1, thaws: 1, commits: 0 });
		await wait(10 * MIN, 25_000);
		for (const each of [fast, slow]) expect(each.thaws).toBe(1);
		expect(fast.batches).toBeGreaterThan(20);
		expect(perform).not.toHaveBeenCalled();
	});

	it("a failed update lets each chat go on once and keeps none paused", async () => {
		const gate = hostGate();
		const fast = chat(gate, "harness:p1:t1", 20_000);
		const slow = chat(gate, "harness:p2:t2", 45_000);
		const perform = vi.fn(async () => { throw new Error("swap failed"); });
		gate.requestRestart({ source: "update", perform });
		await wait(5_000);
		act("desk");
		await wait(45_000);
		expect(perform).toHaveBeenCalledOnce();
		expect(gate.state()).toMatchObject({ phase: "idle", working: 2, failure: { message: "swap failed" } });
		for (const each of [fast, slow]) expect(each).toMatchObject({ thaws: 1, commits: 1, requests: 2 });
		await wait(5 * MIN);
		for (const each of [fast, slow]) expect(each.thaws).toBe(1);
		expect(perform).toHaveBeenCalledOnce();
	});

	it("starts no turn while it waits, but lets work inside a running batch take its hold; what waited runs once after a cancel", async () => {
		const { gate, fast } = await busyDesk("update");
		await wait(20_000);
		expect(fast.parkedAt).not.toBeNull();
		expect(gate.refusesTurns()).toBe(true);
		expect(gate.admitTurn("harness:p3:t3")).toBeNull();
		const child = gate.admit("harness:p2:t2");
		expect(child).not.toBeNull();
		child!.release();
		const queued = vi.fn(() => expect(gate.admitTurn("harness:p3:t3")).not.toBeNull());
		gate.whenReopened("harness:p3:t3", queued);
		gate.cancel();
		expect(queued).toHaveBeenCalledOnce();
	});

	it("with no chat at work it restarts at once, and a held one starts nothing new meanwhile", async () => {
		const idle = hostGate();
		const now = restarted();
		expect(idle.requestRestart({ source: "update", perform: now }).state).toBe("now");
		expect(now).toHaveBeenCalledOnce();

		const held = hostGate();
		act("other", true);
		const perform = restarted();
		expect(held.requestRestart({ source: "update", perform })).toEqual({ state: "deferred", working: 0 });
		expect(held.admitTurn("harness:p1:t1")).toBeNull();
		act("other", false);
		await wait(RESTART_TYPING_QUIET_MS + 2_000);
		expect(perform).toHaveBeenCalledOnce();
	});
});

describe("an automatic restart still gives way to the person", () => {
	it.each(["update-auto", "update-silent"] as const)("%s: chats work on under clicks and a draft, and new turns start", async (source) => {
		const { gate, fast, slow, perform } = await busyDesk(source);
		await wait(15 * MIN, 25_000);
		expect(fast.requests).toBeGreaterThan(40);
		expect(slow.requests).toBeGreaterThan(15);
		expect(gate.refusesTurns()).toBe(false);
		expect(gate.admitTurn("harness:p3:t3")).not.toBeNull();
		expect(perform).not.toHaveBeenCalled();
	});

	it("lets a paused chat go on when typing begins", async () => {
		const gate = hostGate();
		await wait(RESTART_TYPING_QUIET_MS);
		const fast = chat(gate, "harness:p1:t1", 20_000);
		chat(gate, "harness:p2:t2", 45_000);
		gate.requestRestart({ source: "update-auto", perform: restarted() });
		await wait(20_000);
		expect(fast.parkedAt).not.toBeNull();
		act("desk");
		await wait(1_000);
		expect(fast).toMatchObject({ parkedAt: null, thaws: 1, requests: 2 });
	});

	it.each(["click", "agreement"] as const)("a %s on it makes it the person's: chats pause from then on", async (by) => {
		const { gate, fast, slow, perform } = await busyDesk("update-auto");
		await wait(2 * MIN, 25_000);
		if (by === "click") expect(gate.requestRestart({ source: "update", perform: restarted() })).toMatchObject({ state: "joined" });
		else expect(gate.discardDrafts("desk")).toBe(true);
		const [f, s] = [fast.requests, slow.requests];
		await wait(10 * MIN, 25_000);
		expect([fast.requests, slow.requests]).toEqual([f, s]);
		expect([fast.thaws, slow.thaws]).toEqual([0, 0]);
		// The agreement covers the draft, and nobody clicked between it and the last batch.
		expect(perform).toHaveBeenCalledTimes(by === "agreement" ? 1 : 0);
		// An automatic request that joins later does not hand it back.
		gate.requestRestart({ source: "update-auto", perform: restarted() });
		expect(gate.refusesTurns()).toBe(true);
	});
});
