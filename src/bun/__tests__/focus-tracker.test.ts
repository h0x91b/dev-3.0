import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
// The module imports these at load; the tests inject their own deps, so the reals
// are never called — mock them only to keep the import graph light and hermetic.
vi.mock("../data", () => ({ getProject: vi.fn(), addTaskFocusMs: vi.fn() }));
vi.mock("../user-activity", () => ({ getUserIdleSeconds: vi.fn() }));

import {
	type ClientSample,
	FocusTracker,
	type FocusTrackerDeps,
	forgetClientBeat,
	msUntilClientsQuiet,
	recordClientBeat,
	resetClientBeats,
	sampleClients,
	shouldCreditFocus,
} from "../focus-tracker";

const desktop: ClientSample = { focused: true, desktop: true, inputIdleSeconds: 0, artifactInputIdleSeconds: null, projectId: "p1", taskId: "t1" };
const remote: ClientSample = { focused: true, desktop: false, inputIdleSeconds: 0, artifactInputIdleSeconds: null, projectId: "p2", taskId: "t2" };

describe("shouldCreditFocus", () => {
	it("credits a focused desktop window with a task, not idle past the threshold, idle unknown included", () => {
		expect(shouldCreditFocus({ hostIdleSeconds: 0, clients: [desktop] }, 60), "active").toEqual({ taskId: "t1", projectId: "p1" });
		expect(shouldCreditFocus({ hostIdleSeconds: null, clients: [{ ...desktop, inputIdleSeconds: null }] }, 60), "idle unknown")
			.toEqual({ taskId: "t1", projectId: "p1" });
		expect(shouldCreditFocus({ hostIdleSeconds: 60, clients: [{ ...desktop, inputIdleSeconds: 60 }] }, 60), "at threshold")
			.toEqual({ taskId: "t1", projectId: "p1" });
	});

	it("does not credit when unfocused, with no project on screen, idle past the threshold, or with no client", () => {
		const idle = { hostIdleSeconds: 0 };
		expect(shouldCreditFocus({ ...idle, clients: [{ ...desktop, focused: false }] }, 60), "unfocused").toBeNull();
		expect(shouldCreditFocus({ ...idle, clients: [{ ...desktop, projectId: null, taskId: null }] }, 60), "no project").toBeNull();
		expect(shouldCreditFocus({ hostIdleSeconds: 120, clients: [{ ...desktop, inputIdleSeconds: 120 }] }, 60), "idle").toBeNull();
		expect(shouldCreditFocus({ ...idle, clients: [] }, 60), "no client").toBeNull();
	});

	it("credits board time to the project when no task is open", () => {
		expect(shouldCreditFocus({ hostIdleSeconds: 0, clients: [{ ...desktop, taskId: null }] }, 60)).toEqual({ taskId: null, projectId: "p1" });
	});

	it("keeps crediting a reader who has not touched anything for two minutes by default", () => {
		const reading = { hostIdleSeconds: 120, clients: [{ ...desktop, inputIdleSeconds: 120 }] };
		expect(shouldCreditFocus(reading)).toEqual({ taskId: "t1", projectId: "p1" });
		expect(shouldCreditFocus({ hostIdleSeconds: 181, clients: [{ ...desktop, inputIdleSeconds: 181 }] })).toBeNull();
	});

	it("a desktop window is idle for the less of host HID and its own input", () => {
		// Host keyboard untouched, but the page saw input (e.g. synthetic or HID-less input).
		expect(shouldCreditFocus({ hostIdleSeconds: 300, clients: [{ ...desktop, inputIdleSeconds: 5 }] }, 60)).toEqual({ taskId: "t1", projectId: "p1" });
		// No DOM input reached the page, but the host's HID is fresh (a native menu shortcut, a gesture).
		expect(shouldCreditFocus({ hostIdleSeconds: 5, clients: [{ ...desktop, inputIdleSeconds: 300 }] }, 60)).toEqual({ taskId: "t1", projectId: "p1" });
	});

	it("ignores artifact-frame input on a desktop window whose host HID idle is known — the artifact can forge it", () => {
		const forged = { ...desktop, inputIdleSeconds: 300, artifactInputIdleSeconds: 1 };
		expect(shouldCreditFocus({ hostIdleSeconds: 300, clients: [forged] }, 60)).toBeNull();
	});

	it("takes artifact-frame input where host idle is unknown: a remote tab, or a desktop window off macOS", () => {
		const reading = { inputIdleSeconds: 300, artifactInputIdleSeconds: 2 };
		expect(shouldCreditFocus({ hostIdleSeconds: 0, clients: [{ ...remote, ...reading }] }, 60)).toEqual({ taskId: "t2", projectId: "p2" });
		expect(shouldCreditFocus({ hostIdleSeconds: null, clients: [{ ...desktop, ...reading }] }, 60)).toEqual({ taskId: "t1", projectId: "p1" });
	});

	it("credits a remote web tab with recent input even though the host's HID is idle", () => {
		expect(shouldCreditFocus({ hostIdleSeconds: 900, clients: [{ ...remote, inputIdleSeconds: 3 }] }, 60)).toEqual({ taskId: "t2", projectId: "p2" });
	});

	it("does not let the host's HID vouch for a remote tab nobody is touching", () => {
		expect(shouldCreditFocus({ hostIdleSeconds: 0, clients: [{ ...remote, inputIdleSeconds: 300 }] }, 60)).toBeNull();
	});

	it("credits the focused remote tab when the desktop window is unfocused — no last-writer-wins", () => {
		const clients = [{ ...remote, inputIdleSeconds: 2 }, { ...desktop, focused: false }];
		expect(shouldCreditFocus({ hostIdleSeconds: 900, clients }, 60)).toEqual({ taskId: "t2", projectId: "p2" });
		// And the other way round: a remote tab that blurred does not hide the desktop window.
		const reversed = [{ ...desktop, inputIdleSeconds: 1 }, { ...remote, focused: false }];
		expect(shouldCreditFocus({ hostIdleSeconds: 1, clients: reversed }, 60)).toEqual({ taskId: "t1", projectId: "p1" });
	});

	it("credits only the most recently used client when several are focused", () => {
		const clients = [{ ...desktop, inputIdleSeconds: 40 }, { ...remote, inputIdleSeconds: 4 }];
		expect(shouldCreditFocus({ hostIdleSeconds: 40, clients }, 60)).toEqual({ taskId: "t2", projectId: "p2" });
	});
});

describe("client beats", () => {
	beforeEach(() => resetClientBeats());

	const beat = { clientId: "tab", visible: true, desktop: false, focused: true, inputIdleMs: 4_000, projectId: "p2", taskId: "t2" };

	it("ages a beat's input idle to the sampling time", () => {
		recordClientBeat({ ...beat, artifactInputIdleMs: 1_000 }, 10_000);
		expect(sampleClients(13_000)).toEqual([
			{ focused: true, desktop: false, inputIdleSeconds: 7, artifactInputIdleSeconds: 4, projectId: "p2", taskId: "t2" },
		]);
	});

	it("counts a hidden page as unfocused, whatever document.hasFocus() said", () => {
		recordClientBeat({ ...beat, visible: false }, 10_000);
		expect(sampleClients(10_000)[0].focused).toBe(false);
	});

	it("treats a missing or non-finite input idle as unknown", () => {
		recordClientBeat({ ...beat, clientId: "old", inputIdleMs: undefined }, 10_000);
		recordClientBeat({ ...beat, clientId: "bad", inputIdleMs: Number.NaN, artifactInputIdleMs: Number.POSITIVE_INFINITY }, 10_000);
		expect(sampleClients(10_000).map((c) => [c.inputIdleSeconds, c.artifactInputIdleSeconds])).toEqual([[null, null], [null, null]]);
	});

	it("drops ids that are not strings — a remote tab is untrusted input", () => {
		recordClientBeat({ ...beat, projectId: 42 as unknown as string, taskId: { id: "t2" } as unknown as string }, 10_000);
		expect(sampleClients(10_000)[0]).toMatchObject({ projectId: null, taskId: null });
	});

	it("drops a client that stopped beating, and one that said goodbye", () => {
		recordClientBeat(beat, 10_000);
		recordClientBeat({ ...beat, clientId: "closed" }, 10_000);
		forgetClientBeat("closed");
		expect(sampleClients(20_000)).toHaveLength(1);
		expect(sampleClients(20_001)).toEqual([]);
		// Gone for good, not just filtered: a later beat from another client stands alone.
		recordClientBeat({ ...beat, clientId: "next" }, 30_000);
		expect(sampleClients(30_000)).toHaveLength(1);
	});
});

describe("FocusTracker", () => {
	function makeTracker(over: Partial<FocusTrackerDeps> = {}) {
		const state = {
			nowMs: 1000,
			idle: 0 as number | null,
			clients: [{ ...desktop }] as ClientSample[],
		};
		const addFocusMs = vi.fn(async (_projectId: string, _taskId: string | null, _ms: number, _byHour: Record<string, number>) => {});
		const deps: FocusTrackerDeps = {
			now: () => state.nowMs,
			getClients: () => state.clients,
			getIdleSeconds: async () => state.idle,
			addFocusMs,
			tickMs: 1000,
			idleThresholdSec: 60,
			flushEveryTicks: 2,
			maxCreditPerTickMs: 5000,
			...over,
		};
		return { tracker: new FocusTracker(deps), state, addFocusMs };
	}

	it("credits elapsed attention and flushes on the flush cadence", async () => {
		const { tracker, state, addFocusMs } = makeTracker();
		await tracker.tick(); // baseline — elapsed 0
		state.nowMs = 2000;
		await tracker.tick(); // +1000ms credited to t1; 2nd tick → flush
		expect(addFocusMs).toHaveBeenCalledWith("p1", "t1", 1000, { "0": 1000 });
	});

	it("accumulates across ticks before flushing", async () => {
		const { tracker, state, addFocusMs } = makeTracker({ flushEveryTicks: 3 });
		await tracker.tick(); // baseline
		state.nowMs = 2000;
		await tracker.tick(); // +1000
		state.nowMs = 3500;
		await tracker.tick(); // +1500 → 3rd tick flushes 2500 total
		expect(addFocusMs).toHaveBeenCalledTimes(1);
		expect(addFocusMs).toHaveBeenCalledWith("p1", "t1", 2500, { "0": 2500 });
	});

	it("does not credit while backgrounded or idle past the threshold", async () => {
		const cases = [
			["backgrounded", (s: { clients: ClientSample[] }) => { s.clients = [{ ...desktop, focused: false }]; }],
			["idle", (s: { idle: number | null; clients: ClientSample[] }) => { s.idle = 300; s.clients = [{ ...desktop, inputIdleSeconds: 300 }]; }],
		] as const;
		for (const [name, apply] of cases) {
			const { tracker, state, addFocusMs } = makeTracker({ flushEveryTicks: 1 });
			apply(state);
			await tracker.tick();
			state.nowMs = 2000;
			await tracker.tick();
			await tracker.flush();
			expect(addFocusMs, name).not.toHaveBeenCalled();
		}
	});

	it("clamps a single tick's credit (sleep/blocked event loop guard)", async () => {
		const { tracker, state, addFocusMs } = makeTracker({ flushEveryTicks: 1 });
		await tracker.tick(); // baseline @ 1000
		state.nowMs = 1_000_000; // huge gap
		await tracker.tick(); // clamped to maxCreditPerTickMs = 5000
		expect(addFocusMs).toHaveBeenCalledWith("p1", "t1", 5000, { "0": 5000 });
	});

	it("attributes credit to whichever task is on-screen at the tick", async () => {
		const { tracker, state, addFocusMs } = makeTracker({ flushEveryTicks: 4 });
		await tracker.tick(); // baseline
		state.nowMs = 2000;
		await tracker.tick(); // +1000 → t1
		state.clients = [{ ...desktop, projectId: "p2", taskId: "t2" }];
		state.nowMs = 3000;
		await tracker.tick(); // +1000 → t2
		state.nowMs = 4000;
		await tracker.tick(); // +1000 → t2 ; 4th tick flushes
		const calls = addFocusMs.mock.calls.map((c) => c.slice(0, 3).join(":")).sort();
		expect(calls).toEqual(["p1:t1:1000", "p2:t2:2000"]);
	});

	it("flushes board time per project, apart from the same project's task time", async () => {
		const { tracker, state, addFocusMs } = makeTracker({ flushEveryTicks: 3 });
		await tracker.tick(); // baseline
		state.nowMs = 2000;
		await tracker.tick(); // +1000 → t1
		state.clients = [{ ...desktop, taskId: null }];
		state.nowMs = 3000;
		await tracker.tick(); // +1000 → p1's board; flush
		const calls = addFocusMs.mock.calls.map((c) => c.slice(0, 3).join(":")).sort();
		expect(calls).toEqual(["p1::1000", "p1:t1:1000"]);
	});

	it("credits a remote web tab's task while the host is untouched and its desktop window unfocused", async () => {
		const { tracker, state, addFocusMs } = makeTracker({ flushEveryTicks: 1 });
		state.idle = 900;
		state.clients = [{ ...desktop, focused: false }, { ...remote, inputIdleSeconds: 3 }];
		await tracker.tick(); // baseline
		state.nowMs = 2000;
		await tracker.tick();
		expect(addFocusMs).toHaveBeenCalledTimes(1);
		expect(addFocusMs).toHaveBeenCalledWith("p2", "t2", 1000, { "0": 1000 });
	});

	it("reads clients aged to the tick's own clock", async () => {
		const getClients = vi.fn(() => [] as ClientSample[]);
		const { tracker, state } = makeTracker({ getClients });
		await tracker.tick(); // baseline — no sample taken
		state.nowMs = 2000;
		await tracker.tick();
		expect(getClients).toHaveBeenCalledWith(2000);
	});

	it("splits a tick that crosses an hour boundary into both hours exactly", async () => {
		const HOUR = 3_600_000;
		const { tracker, state, addFocusMs } = makeTracker({ flushEveryTicks: 3 });
		state.nowMs = 10 * HOUR - 3000;
		await tracker.tick(); // baseline 3s before the 10th hour starts
		state.nowMs = 10 * HOUR + 1000;
		await tracker.tick(); // +4000: 3000 in hour 9, 1000 in hour 10
		state.nowMs = 10 * HOUR + 2000;
		await tracker.tick(); // +1000 in hour 10; flush
		expect(addFocusMs).toHaveBeenCalledWith("p1", "t1", 5000, { "9": 3000, "10": 2000 });
	});

	it("flush is a no-op with nothing pending and clears the buffer after flushing", async () => {
		const { tracker, state, addFocusMs } = makeTracker({ flushEveryTicks: 100 });
		await tracker.flush(); // empty
		expect(addFocusMs).not.toHaveBeenCalled();
		await tracker.tick(); // baseline
		state.nowMs = 2000;
		await tracker.tick(); // +1000 pending
		await tracker.flush(); // manual flush
		expect(addFocusMs).toHaveBeenCalledTimes(1);
		await tracker.flush(); // buffer cleared → no further writes
		expect(addFocusMs).toHaveBeenCalledTimes(1);
	});

	it("stop() settles only after pending attention is written, so a shutdown can wait for it", async () => {
		let release: () => void = () => {};
		const addFocusMs = vi.fn(() => new Promise<void>((resolve) => { release = resolve; }));
		const { tracker, state } = makeTracker({ flushEveryTicks: 100, addFocusMs });
		await tracker.tick();
		state.nowMs = 2000;
		await tracker.tick();
		let settled = false;
		const stopped = tracker.stop().then(() => { settled = true; });
		await Promise.resolve();
		expect(addFocusMs).toHaveBeenCalledTimes(1);
		expect(settled).toBe(false);
		release();
		await stopped;
		expect(settled).toBe(true);
	});
});

describe("msUntilClientsQuiet", () => {
	beforeEach(() => resetClientBeats());
	const beat = { clientId: "win", visible: true, desktop: true, focused: true, inputIdleMs: 0, projectId: null, taskId: null };

	it("is quiet with no window, and with windows that cannot say or were never touched", () => {
		expect(msUntilClientsQuiet(30_000, 10_000)).toBe(0);
		recordClientBeat({ ...beat, clientId: "old" }, 10_000);
		recordClientBeat({ ...beat, clientId: "untouched", typingIdleMs: null }, 10_000);
		recordClientBeat({ ...beat, clientId: "bad", typingIdleMs: Number.NaN }, 10_000);
		expect(msUntilClientsQuiet(30_000, 10_000)).toBe(0);
	});

	it("ages each beat to now and waits for the window that typed last", () => {
		recordClientBeat({ ...beat, clientId: "desk", typingIdleMs: 20_000 }, 10_000);
		recordClientBeat({ ...beat, clientId: "tab", desktop: false, typingIdleMs: 5_000 }, 10_000);
		expect(msUntilClientsQuiet(30_000, 10_000)).toBe(25_000);
		expect(msUntilClientsQuiet(30_000, 14_000)).toBe(21_000);
		// A held key is reported as 0 on every beat, so the wait never runs out while it is down.
		recordClientBeat({ ...beat, clientId: "desk", typingIdleMs: 0 }, 16_000);
		expect(msUntilClientsQuiet(30_000, 16_000)).toBe(30_000);
	});

	it("drops a window that stopped beating", () => {
		recordClientBeat({ ...beat, typingIdleMs: 0 }, 10_000);
		expect(msUntilClientsQuiet(30_000, 25_000)).toBe(0);
	});
});
