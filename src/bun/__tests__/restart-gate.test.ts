import { afterEach, describe, expect, it, vi } from "vitest";
import { RESTART_TYPING_QUIET_MS, RestartGate } from "../restart-gate";
import type { RestartWaitState } from "../../shared/restart-wait";

vi.mock("../logger", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));

function gate(stuckMs = 60_000) {
	let now = 1_000;
	const g = new RestartGate({ now: () => now, stuckMs });
	const states: RestartWaitState[] = [];
	g.subscribe((state) => states.push(state));
	return { g, states, tick: (ms: number) => (now += ms) };
}

const restarted = () => vi.fn(async () => ({ restarting: true }));

afterEach(() => vi.useRealTimers());

describe("restart gate", () => {
	it("waits for every lease, counts conversations not leases, and runs exactly once after the last one", async () => {
		const { g, states } = gate();
		const a1 = g.admit("harness:p1:t1")!;
		const a2 = g.admit("harness:p1:t1")!; // the same conversation's drain inside its turn
		const b = g.admit("harness:p2:t2")!;
		const perform = restarted();
		expect(g.requestRestart({ source: "update", perform })).toEqual({ state: "deferred", working: 2 });
		expect(g.state()).toMatchObject({ phase: "waiting", working: 2, source: "update", since: 1_000 });
		a1.release();
		a1.release(); // idempotent
		expect(g.working()).toBe(2);
		a2.release();
		expect(g.working()).toBe(1);
		expect(states[states.length - 1]).toMatchObject({ phase: "waiting", working: 1 });
		expect(perform).not.toHaveBeenCalled();
		b.release();
		expect(g.isSealed()).toBe(true);
		await vi.waitFor(() => expect(perform).toHaveBeenCalledOnce());
		expect(g.state().phase).toBe("restarting");
	});

	it("joins a second request instead of restarting twice", async () => {
		const { g } = gate();
		const a = g.admit("harness:p1:t1")!;
		const first = restarted();
		const second = restarted();
		g.requestRestart({ source: "update", perform: first });
		expect(g.requestRestart({ source: "update-cli", perform: second })).toEqual({ state: "joined", working: 1, phase: "waiting" });
		a.release();
		await vi.waitFor(() => expect(first).toHaveBeenCalledOnce());
		expect(g.requestRestart({ source: "update", perform: second })).toMatchObject({ state: "joined", phase: "restarting" });
		expect(second).not.toHaveBeenCalled();
	});

	it("cancels a waiting restart, which then never runs; cannot cancel one already running", async () => {
		const { g } = gate();
		const a = g.admit("harness:p1:t1")!;
		const perform = restarted();
		g.requestRestart({ source: "update", perform });
		expect(g.cancel()).toBe(true);
		expect(g.state().phase).toBe("idle");
		a.release();
		await Promise.resolve();
		expect(perform).not.toHaveBeenCalled();
		expect(g.isSealed()).toBe(false);
		let finish!: () => void;
		g.requestRestart({ source: "update", perform: () => new Promise<{ restarting: boolean }>((resolve) => (finish = () => resolve({ restarting: true }))) });
		expect(g.cancel()).toBe(false);
		finish();
	});

	it("a deferred restart that fails opens the gate again, reports it, and resumes what it held off", async () => {
		const { g, states } = gate();
		const a = g.admit("harness:p1:t1")!;
		g.requestRestart({ source: "update", perform: async () => { throw new Error("swap failed"); } });
		const resumed = vi.fn();
		a.release();
		expect(g.admit("harness:p1:t1")).toBeNull();
		g.whenReopened("harness:p1:t1", resumed);
		await vi.waitFor(() => expect(g.isSealed()).toBe(false));
		expect(resumed).toHaveBeenCalledOnce();
		expect(g.state()).toMatchObject({ phase: "idle", failure: { message: "swap failed" } });
		expect(states.some((state) => state.phase === "restarting")).toBe(true);
		expect(g.admit("harness:p1:t1")).not.toBeNull();
	});

	it("hold() is never refused: a turn's last write still lands while the restart runs", () => {
		const { g } = gate();
		g.requestRestart({ source: "update", perform: () => new Promise<{ restarting: boolean }>(() => {}) });
		expect(g.admit("k")).toBeNull();
		const held = g.hold("k");
		expect(g.working()).toBe(1);
		held.release();
		expect(g.working()).toBe(0);
		expect(g.isSealed()).toBe(true);
	});
});

/** A fake clock and a user who types: `untilQuiet` is what the host reads off the windows' heartbeats. */
function typingGate() {
	vi.useFakeTimers({ now: 1_000 });
	let typedAt: number | null = null;
	const g = new RestartGate({
		now: () => Date.now(),
		stuckMs: 10 * 60_000,
		// As the host reads it: only input after `since` counts, so the click that asked is not typing against it.
		untilQuiet: (now, since) => (typedAt === null || typedAt <= since ? 0 : Math.max(0, typedAt + RESTART_TYPING_QUIET_MS - now)),
	});
	return { g, type: () => (typedAt = Date.now()) };
}

describe("restart gate: the 30 s typing guard", () => {
	it("someone typing when the last agent finishes holds the restart; quiet with no work then restarts exactly once", async () => {
		const { g, type } = typingGate();
		const turn = g.admit("harness:p1:t1")!;
		const perform = restarted();
		expect(g.requestRestart({ source: "update", perform }).state).toBe("deferred");

		await vi.advanceTimersByTimeAsync(10_000);
		type();
		turn.release();
		expect(perform).not.toHaveBeenCalled();
		expect(g.isSealed()).toBe(false);
		expect(g.state()).toMatchObject({ phase: "waiting", working: 0, typing: true });

		await vi.advanceTimersByTimeAsync(20_000);
		type(); // still typing: the window starts again
		await vi.advanceTimersByTimeAsync(29_000);
		expect(perform).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1_000);
		expect(perform).toHaveBeenCalledOnce();
		expect(g.state()).toMatchObject({ phase: "restarting", typing: false });
		await vi.advanceTimersByTimeAsync(5 * 60_000);
		expect(perform).toHaveBeenCalledOnce();
	});
});
