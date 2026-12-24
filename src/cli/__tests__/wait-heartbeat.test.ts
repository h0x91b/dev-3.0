import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BASE_TIMEOUT_MS, IDLE_HINT_AFTER_MS, WAIT_HEARTBEAT_MS, withWaitHeartbeat } from "../launch-approval";
import { LAUNCH_DIALOG_ABSOLUTE_MAX_WAIT_MS } from "../../shared/agent-approval";

describe("withWaitHeartbeat", () => {
	let stderr: ReturnType<typeof vi.spyOn>;
	beforeEach(() => {
		vi.useFakeTimers();
		stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
	});
	afterEach(() => {
		stderr.mockRestore();
		vi.useRealTimers();
	});

	it("prints a line every minute, well inside Gemini CLI's 300 s silence limit", async () => {
		let settle!: (value: string) => void;
		const wait = withWaitHeartbeat(new Promise<string>((r) => { settle = r; }));
		expect(WAIT_HEARTBEAT_MS).toBeLessThan(300_000);
		await vi.advanceTimersByTimeAsync(WAIT_HEARTBEAT_MS * 3);
		const lines = stderr.mock.calls.map((call: unknown[]) => String(call[0]));
		expect(lines.filter((line: string) => line.startsWith("Still waiting"))).toHaveLength(3);
		expect(lines.at(-1)).toContain("Still waiting for the user's answer in the dev-3.0 app (3 min)");
		settle("approved");
		await expect(wait).resolves.toBe("approved");
	});

	it("says once, early, that the dialog waits until nobody is typing in the app", async () => {
		const wait = withWaitHeartbeat(new Promise<string>(() => {}));
		await vi.advanceTimersByTimeAsync(IDLE_HINT_AFTER_MS - 1);
		expect(stderr).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		expect(stderr).toHaveBeenCalledTimes(1);
		expect(String(stderr.mock.calls[0]![0])).toBe("The app shows the dialog once nobody has typed, clicked or held a key in it for 15 seconds (a launch: a 2-second pause once it has waited that long, and at 45 seconds regardless unless you hold Option; it waits 15 seconds after you let go of Option held for 3 seconds or more, and a launch at the head of the queue opens by 9 minutes) and no full-screen image or artifact viewer is open.\n");
		await vi.advanceTimersByTimeAsync(WAIT_HEARTBEAT_MS - IDLE_HINT_AFTER_MS);
		expect(stderr.mock.calls.filter((call: unknown[]) => String(call[0]).startsWith("The app shows"))).toHaveLength(1);
		void wait;
	});

	it("keeps the app's launch bound under the CLI's own wait, so the dialog shows before the caller gives up", () => {
		expect(LAUNCH_DIALOG_ABSOLUTE_MAX_WAIT_MS).toBeLessThan(BASE_TIMEOUT_MS);
	});

	it("stops once the wait ends, whether it settles or throws", async () => {
		await expect(withWaitHeartbeat(Promise.reject(new Error("gone")))).rejects.toThrow("gone");
		await expect(withWaitHeartbeat(Promise.resolve(1))).resolves.toBe(1);
		await vi.advanceTimersByTimeAsync(WAIT_HEARTBEAT_MS * 5);
		expect(stderr).not.toHaveBeenCalled();
	});
});
