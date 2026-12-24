import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	__resetQuitConfirmedForTests,
	ackQuitDialog,
	armQuitDialogWatchdog,
	QUIT_DIALOG_ACK_TIMEOUT_MS,
	QUIT_DIALOG_REOPEN_ACK_TIMEOUT_MS,
	consumeQuitDialogPending,
	holdQuitForCardMoves,
	installSignalQuitConfirmation,
	isQuitConfirmed,
	isUpdateRelaunch,
	markQuitConfirmed,
	markQuitDialogPending,
	quitDialogAckTimeoutMs,
} from "../quit-manager";
import { trackCardMove } from "../pending-card-moves";

describe("quit-manager", () => {
	beforeEach(() => __resetQuitConfirmedForTests());

	it("distinguishes update relaunch from an intentional quit", () => {
		markQuitConfirmed("update");
		expect(isUpdateRelaunch()).toBe(true);
		__resetQuitConfirmedForTests();
		expect(isUpdateRelaunch()).toBe(false);
		markQuitConfirmed();
		expect(isUpdateRelaunch()).toBe(false);
	});

	it("starts unconfirmed, confirms idempotently, and resets for tests", () => {
		expect(isQuitConfirmed()).toBe(false);
		markQuitConfirmed();
		markQuitConfirmed();
		expect(isQuitConfirmed()).toBe(true);
		__resetQuitConfirmedForTests();
		expect(isQuitConfirmed()).toBe(false);
	});

	it("holds a quit for card moves still under way, but never an update's restart, which waited already", async () => {
		let land!: () => void;
		void trackCardMove(new Promise<void>((resolve) => (land = resolve)));
		markQuitConfirmed("update");
		expect(holdQuitForCardMoves(vi.fn())).toBe(false);
		__resetQuitConfirmedForTests();
		const quitAgain = vi.fn(() => expect(isQuitConfirmed()).toBe(true));
		expect(holdQuitForCardMoves(quitAgain)).toBe(true);
		expect(isQuitConfirmed()).toBe(false);
		land();
		await vi.waitFor(() => expect(quitAgain).toHaveBeenCalledTimes(1));
	});

	describe("quit dialog pending flag", () => {
		it("starts not pending, returns true once after markQuitDialogPending, and is cleared by the test reset", () => {
			expect(consumeQuitDialogPending()).toBe(false);
			markQuitDialogPending();
			expect(consumeQuitDialogPending()).toBe(true);
			// Consumed — second read is false.
			expect(consumeQuitDialogPending()).toBe(false);
			markQuitDialogPending();
			__resetQuitConfirmedForTests();
			expect(consumeQuitDialogPending()).toBe(false);
		});
	});

	describe("signal quit confirmation (Ctrl+C in `bun run dev`)", () => {
		const makeProc = () => new EventEmitter() as unknown as NodeJS.Process;

		it.each(["SIGINT", "SIGTERM"])("marks quit confirmed only once %s is delivered", (signal) => {
			const proc = makeProc();
			installSignalQuitConfirmation(proc);
			expect(isQuitConfirmed()).toBe(false);
			(proc as unknown as EventEmitter).emit(signal);
			expect(isQuitConfirmed()).toBe(true);
		});

		it("runs before listeners registered earlier (Electrobun's quit handler)", () => {
			// Electrobun's runtime registers its SIGINT listener at import time,
			// before our code runs. That listener synchronously calls Utils.quit(),
			// which hits the before-quit gate — so the confirmed flag must already
			// be set by the time it fires. prependListener guarantees that.
			const proc = makeProc();
			let confirmedWhenQuitRan: boolean | null = null;
			(proc as unknown as EventEmitter).on("SIGINT", () => {
				confirmedWhenQuitRan = isQuitConfirmed();
			});
			installSignalQuitConfirmation(proc);
			(proc as unknown as EventEmitter).emit("SIGINT");
			expect(confirmedWhenQuitRan).toBe(true);
		});
	});

	describe("quit dialog watchdog (dead or stalled renderer)", () => {
		beforeEach(() => vi.useFakeTimers());
		afterEach(() => vi.useRealTimers());

		it("quits when no window shows the dialog in time", () => {
			const onUnanswered = vi.fn();
			armQuitDialogWatchdog(onUnanswered);
			vi.advanceTimersByTime(QUIT_DIALOG_ACK_TIMEOUT_MS - 1);
			expect(onUnanswered).not.toHaveBeenCalled();
			vi.advanceTimersByTime(1);
			expect(onUnanswered).toHaveBeenCalledTimes(1);
		});

		it("leaves the decision to the user once a window shows the dialog", () => {
			const onUnanswered = vi.fn();
			armQuitDialogWatchdog(onUnanswered);
			ackQuitDialog();
			vi.advanceTimersByTime(QUIT_DIALOG_ACK_TIMEOUT_MS * 10);
			expect(onUnanswered).not.toHaveBeenCalled();
		});

		it("counts a reopened window pulling the pending dialog as the ack", () => {
			const onUnanswered = vi.fn();
			markQuitDialogPending();
			armQuitDialogWatchdog(onUnanswered);
			expect(consumeQuitDialogPending()).toBe(true);
			vi.advanceTimersByTime(QUIT_DIALOG_ACK_TIMEOUT_MS * 2);
			expect(onUnanswered).not.toHaveBeenCalled();
		});

		it("gives a repeated quit attempt a full window and fires once", () => {
			const first = vi.fn();
			const second = vi.fn();
			armQuitDialogWatchdog(first);
			vi.advanceTimersByTime(QUIT_DIALOG_ACK_TIMEOUT_MS - 100);
			armQuitDialogWatchdog(second);
			vi.advanceTimersByTime(QUIT_DIALOG_ACK_TIMEOUT_MS - 1);
			expect(first).not.toHaveBeenCalled();
			expect(second).not.toHaveBeenCalled();
			vi.advanceTimersByTime(1);
			expect(first).not.toHaveBeenCalled();
			expect(second).toHaveBeenCalledTimes(1);
		});

		it("stands down once the quit is confirmed another way", () => {
			const onUnanswered = vi.fn();
			armQuitDialogWatchdog(onUnanswered);
			markQuitConfirmed();
			vi.advanceTimersByTime(QUIT_DIALOG_ACK_TIMEOUT_MS * 2);
			expect(onUnanswered).not.toHaveBeenCalled();
		});
	});

	describe("quit dialog ack timeout", () => {
		it("gives a focused window the short wait and a reopened one the long wait", () => {
			expect(quitDialogAckTimeoutMs(true)).toBe(QUIT_DIALOG_ACK_TIMEOUT_MS);
			expect(quitDialogAckTimeoutMs(false)).toBe(QUIT_DIALOG_REOPEN_ACK_TIMEOUT_MS);
		});

		it("keeps the long wait on a second quit while the reopened window still loads", () => {
			markQuitDialogPending();
			expect(quitDialogAckTimeoutMs(true)).toBe(QUIT_DIALOG_REOPEN_ACK_TIMEOUT_MS);
			consumeQuitDialogPending();
			expect(quitDialogAckTimeoutMs(true)).toBe(QUIT_DIALOG_ACK_TIMEOUT_MS);
		});
	});
});
