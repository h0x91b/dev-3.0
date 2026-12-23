import { afterEach, describe, expect, it, vi } from "vitest";
import { RESTART_TYPING_QUIET_MS, RestartGate, restartWhenIdle } from "../restart-gate";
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

	it("names the conversations it waits for, and holds for dev3's own jobs without counting them as chats", async () => {
		const { g } = gate();
		const own = g.admit("harness:p1:t1")!;
		const added = g.admit("harness:p2:t2_chat_c9")!;
		const delivery = g.hold("pane-turn:t3:%4");
		const perform = restarted();
		expect(g.requestRestart({ source: "update", perform })).toEqual({ state: "deferred", working: 2 });
		expect(g.state()).toMatchObject({
			working: 2,
			other: 1,
			chats: [{ projectId: "p1", taskId: "t1", chatId: null }, { projectId: "p2", taskId: "t2", chatId: "c9" }],
		});
		own.release();
		added.release();
		expect(g.state()).toMatchObject({ phase: "waiting", working: 0, chats: [], other: 1 });
		expect(perform).not.toHaveBeenCalled();
		delivery.release();
		await vi.waitFor(() => expect(perform).toHaveBeenCalledOnce());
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
		g.whenReopened("harness:p1:t1", resumed);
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
		const a = g.admit("harness:p1:t1")!;
		expect(await restartWhenIdle("update", restarted(), g)).toEqual({ waiting: 1, drafts: 0, typing: false, underWay: false });
		expect(await restartWhenIdle("update", restarted(), g)).toEqual({ waiting: 1, drafts: 0, typing: false, underWay: false });
		a.release();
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

	it("keeps taking turns while it waits for typing, and a turn that starts there is waited for again", async () => {
		const { g, type } = typingGate();
		const first = g.admit("harness:p1:t1")!;
		const perform = restarted();
		g.requestRestart({ source: "update-auto", perform });
		type();
		first.release();
		expect(g.state().typing).toBe(true);

		const second = g.admit("harness:p2:t2");
		expect(second).not.toBeNull();
		expect(g.state()).toMatchObject({ phase: "waiting", working: 1, typing: false });
		await vi.advanceTimersByTimeAsync(60_000);
		expect(perform).not.toHaveBeenCalled();

		second!.release();
		// Quiet by now: sealed in the same tick as the release, so no turn can start in between.
		expect(g.isSealed()).toBe(true);
		expect(g.admit("harness:p3:t3")).toBeNull();
		await vi.advanceTimersByTimeAsync(0);
		expect(perform).toHaveBeenCalledOnce();
	});

	it("cancel stays available while it waits for typing, and nothing runs afterwards", async () => {
		const { g, type } = typingGate();
		const turn = g.admit("k")!;
		const perform = restarted();
		g.requestRestart({ source: "update", perform });
		await vi.advanceTimersByTimeAsync(1_000);
		type();
		turn.release();
		expect(g.cancel()).toBe(true);
		expect(g.state()).toMatchObject({ phase: "idle", typing: false });
		await vi.advanceTimersByTimeAsync(5 * 60_000);
		expect(perform).not.toHaveBeenCalled();
		expect(g.admit("k")).not.toBeNull();
	});

	it("an unattended restart checks the typing even with no work, a click or dev3 update does not", async () => {
		const { g, type } = typingGate();
		type();
		const auto = restarted();
		expect(g.requestRestart({ source: "update-silent", perform: auto })).toEqual({ state: "deferred", working: 0 });
		expect(g.state()).toMatchObject({ phase: "waiting", working: 0, typing: true });
		expect(g.requestRestart({ source: "update", perform: restarted() })).toEqual({ state: "joined", working: 0, phase: "waiting" });
		await vi.advanceTimersByTimeAsync(RESTART_TYPING_QUIET_MS);
		expect(auto).toHaveBeenCalledOnce();

		const { g: other, type: typeOther } = typingGate();
		typeOther();
		const click = restarted();
		expect(other.requestRestart({ source: "update", perform: click }).state).toBe("now");
		expect(other.requestRestart({ source: "update-cli", perform: restarted() }).state).toBe("joined");
		await vi.advanceTimersByTimeAsync(0);
		expect(click).toHaveBeenCalledOnce();
	});

	it("a restart that fails after the typing wait reopens and can wait again", async () => {
		const { g, type } = typingGate();
		const turn = g.admit("k")!;
		g.requestRestart({ source: "update", perform: async () => { throw new Error("swap failed"); } });
		await vi.advanceTimersByTimeAsync(1_000);
		type();
		turn.release();
		await vi.advanceTimersByTimeAsync(RESTART_TYPING_QUIET_MS);
		expect(g.isSealed()).toBe(false);
		expect(g.state()).toMatchObject({ phase: "idle", typing: false, failure: { message: "swap failed" } });
		expect(g.admit("k")).not.toBeNull();
	});
});
