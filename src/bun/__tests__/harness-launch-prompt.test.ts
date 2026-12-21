import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

const enqueueHarnessPrompt = vi.fn();
vi.mock("../rpc-handlers/harness-conversation", () => ({
	enqueueHarnessPrompt: (...args: unknown[]) => enqueueHarnessPrompt(...args),
}));

const applyHarnessTurnChange = vi.fn();
vi.mock("../harness-turn-status", () => ({
	applyHarnessTurnChange: (...args: unknown[]) => applyHarnessTurnChange(...args),
}));

import type { Task } from "../../shared/types";
import { launchPromptSettledSince, queueHarnessLaunchPrompt } from "../harness-launch-prompt";

const task = (id: string, description: string) => ({ id, projectId: "p1", description }) as unknown as Task;

beforeEach(() => {
	vi.clearAllMocks();
	enqueueHarnessPrompt.mockResolvedValue(undefined);
	applyHarnessTurnChange.mockResolvedValue(undefined);
});

describe("launchPromptSettledSince", () => {
	it("is false for a task whose launch description step has not run", () => {
		expect(launchPromptSettledSince("never-ran", 0)).toBe(false);
	});

	it("is set once a description is queued, and false for a start after it", async () => {
		const before = Date.now();
		await queueHarnessLaunchPrompt(task("queued-1", "Do the thing"));
		expect(enqueueHarnessPrompt).toHaveBeenCalledTimes(1);
		expect(launchPromptSettledSince("queued-1", before)).toBe(true);
		expect(launchPromptSettledSince("queued-1", Date.now() + 60_000)).toBe(false);
	});

	it("is set when a blank or scratch-placeholder description sends nothing", async () => {
		const before = Date.now();
		await queueHarnessLaunchPrompt(task("scratch-1", "Scratch — 10:30"));
		await queueHarnessLaunchPrompt(task("blank-1", "  "));
		expect(enqueueHarnessPrompt).not.toHaveBeenCalled();
		expect(launchPromptSettledSince("scratch-1", before)).toBe(true);
		expect(launchPromptSettledSince("blank-1", before)).toBe(true);
	});

	it("is set when queueing the description fails", async () => {
		enqueueHarnessPrompt.mockRejectedValue(new Error("inbox unavailable"));
		const before = Date.now();
		await queueHarnessLaunchPrompt(task("failed-1", "Do the thing"));
		expect(applyHarnessTurnChange).toHaveBeenCalledTimes(1);
		expect(launchPromptSettledSince("failed-1", before)).toBe(true);
	});
});
