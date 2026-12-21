import { afterEach, describe, expect, it, vi } from "vitest";
import { RestartGate, restartWhenIdle } from "../restart-gate";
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
	it("restarts at once when no dev3 Agent work holds it, and seals before the restart runs", async () => {
		const { g } = gate();
		let sealedDuringPerform = false;
		const decision = g.requestRestart({ source: "update", perform: async () => ((sealedDuringPerform = g.isSealed()), { restarting: true }) });
		expect(decision.state).toBe("now");
		await (decision as { result: Promise<unknown> }).result;
		expect(sealedDuringPerform).toBe(true);
		expect(g.admit("harness:p1:t1")).toBeNull();
	});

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

	it("new work while waiting extends the wait", async () => {
		const { g } = gate();
		const a = g.admit("harness:p1:t1")!;
		const perform = restarted();
		g.requestRestart({ source: "update-auto", perform });
		const b = g.admit("harness:p2:t2");
		expect(b).not.toBeNull();
		a.release();
		expect(perform).not.toHaveBeenCalled();
		b!.release();
		await vi.waitFor(() => expect(perform).toHaveBeenCalledOnce());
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
		g.whenUnsealed("harness:p1:t1", resumed);
		await vi.waitFor(() => expect(g.isSealed()).toBe(false));
		expect(resumed).toHaveBeenCalledOnce();
		expect(g.state()).toMatchObject({ phase: "idle", failure: { message: "swap failed" } });
		expect(states.some((state) => state.phase === "restarting")).toBe(true);
		expect(g.admit("harness:p1:t1")).not.toBeNull();
	});

	it("a restart run now that fails throws to its caller and opens the gate without a pushed failure", async () => {
		const { g } = gate();
		const decision = g.requestRestart({ source: "update", perform: async () => { throw new Error("no"); } });
		await expect((decision as { result: Promise<unknown> }).result).rejects.toThrow("no");
		expect(g.state()).toMatchObject({ phase: "idle", failure: null });
		expect(g.isSealed()).toBe(false);
	});

	it("a deferred restart that installed but cannot restart reports why; one with nothing to install does not", async () => {
		const { g } = gate();
		let a = g.admit("k")!;
		g.requestRestart({ source: "update-cli", perform: async () => ({ ok: true, restarting: false, message: "Already up to date" }) });
		a.release();
		await vi.waitFor(() => expect(g.isSealed()).toBe(false));
		expect(g.state().failure).toBeNull();
		a = g.admit("k")!;
		g.requestRestart({ source: "update", perform: async () => ({ restarting: false, message: "restart it by hand" }) });
		a.release();
		await vi.waitFor(() => expect(g.state().failure?.message).toBe("restart it by hand"));
	});

	it("never times out the wait itself, and opens again when a restart that reported success left dev3 alive", async () => {
		vi.useFakeTimers();
		const { g } = gate(5_000);
		const a = g.admit("k")!;
		const perform = restarted();
		g.requestRestart({ source: "update", perform });
		await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
		expect(perform).not.toHaveBeenCalled();
		expect(g.state().phase).toBe("waiting");
		a.release();
		await vi.advanceTimersByTimeAsync(0);
		expect(perform).toHaveBeenCalledOnce();
		expect(g.isSealed()).toBe(true);
		await vi.advanceTimersByTimeAsync(5_000);
		expect(g.isSealed()).toBe(false);
		expect(g.state().failure?.message).toBe("dev3 did not restart");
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

	it("restartWhenIdle hands the caller the result or the count it waits for", async () => {
		const { g } = gate();
		expect(await restartWhenIdle("update", async () => ({ restarting: false, message: "x", ok: true }), g)).toEqual({ result: { restarting: false, message: "x", ok: true } });
		const a = g.admit("k")!;
		expect(await restartWhenIdle("update", restarted(), g)).toEqual({ waiting: 1 });
		expect(await restartWhenIdle("update", restarted(), g)).toEqual({ waiting: 1 });
		a.release();
	});
});
