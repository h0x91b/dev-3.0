import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetQuitConfirmedForTests, ackQuitDialog, armQuitDialogWatchdog, QUIT_DIALOG_ACK_TIMEOUT_MS, holdQuitForCardMoves, isQuitConfirmed, markQuitConfirmed } from "../quit-manager";
import { trackCardMove } from "../pending-card-moves";

describe("quit-manager", () => {
	beforeEach(() => __resetQuitConfirmedForTests());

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
	});
});
