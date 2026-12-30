import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatWorkKey } from "../../shared/restart-wait";
import { __resetQuitConfirmedForTests, ackQuitDialog, isQuitConfirmed } from "../quit-manager";
import { quitForSessionEnd, quitWhenIdle, requestQuit, SESSION_END_PARK_MS } from "../quit-request";
import { RestartGate } from "../restart-gate";

const chat = chatWorkKey("p", "t");
const nothing = async () => ({ chats: [], starts: [], terminalAgents: 0, commands: [], services: [] });

describe("quitting while agents work", () => {
	let gate: RestartGate;
	const quit = vi.fn();
	const ask = vi.fn();
	beforeEach(() => {
		vi.useFakeTimers();
		__resetQuitConfirmedForTests();
		quit.mockReset();
		ask.mockReset();
		gate = new RestartGate();
	});
	afterEach(() => {
		gate.resetForTests();
		vi.useRealTimers();
	});

	it("quits at once when nothing works, asks when something does", async () => {
		await requestQuit({ quit, ask, ackTimeoutMs: 100, gate, work: nothing });
		expect(quit).toHaveBeenCalledOnce();
		expect(isQuitConfirmed()).toBe(true);
		__resetQuitConfirmedForTests();
		await requestQuit({ quit, ask, ackTimeoutMs: 100, gate, work: async () => ({ chats: [], starts: [], terminalAgents: 1, commands: [], services: [] }) });
		expect(ask).toHaveBeenCalledOnce();
		expect(quit).toHaveBeenCalledOnce();
	});

	it("still quits when the window or the count hangs, and a repeated Cmd+Q buys no more time", async () => {
		gate.admit(chat);
		void requestQuit({ quit, ask, ackTimeoutMs: 15_000, gate, work: () => new Promise(() => {}) });
		await vi.advanceTimersByTimeAsync(10_000);
		expect(ask).toHaveBeenCalledOnce();
		void requestQuit({ quit, ask, ackTimeoutMs: 15_000, gate, work: () => new Promise(() => {}) });
		await vi.advanceTimersByTimeAsync(5_000);
		expect(quit).toHaveBeenCalledOnce();
	});

	it("waits for the step, then quits; a cancel keeps dev3 open; the quit replaces a restart that waits", async () => {
		const update = vi.fn(async () => ({ restarting: true }));
		const lease = gate.admit(chat)!;
		gate.requestRestart({ source: "update", perform: update });
		expect(await quitWhenIdle(quit, gate)).toEqual({ waiting: 1, drafts: 0 });
		expect(gate.state()).toMatchObject({ source: "quit", phase: "waiting" });
		expect(gate.cancel()).toBe(true);
		lease.release();
		expect(quit).not.toHaveBeenCalled();

		const again = gate.admit(chat)!;
		gate.requestRestart({ source: "update", perform: update });
		await quitWhenIdle(quit, gate);
		again.release();
		await vi.advanceTimersByTimeAsync(0);
		expect(quit).toHaveBeenCalledOnce();
		expect(update).not.toHaveBeenCalled();
	});

	it("never holds up a logout: it quits after a few seconds with a chat still at work", async () => {
		gate.admit(chat);
		quitForSessionEnd(quit, gate);
		await vi.advanceTimersByTimeAsync(SESSION_END_PARK_MS);
		expect(quit).toHaveBeenCalledOnce();
		expect(ask).not.toHaveBeenCalled();
		ackQuitDialog();
	});
});
