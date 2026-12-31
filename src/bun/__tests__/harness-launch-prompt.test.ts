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

import { takeAgentLaunchEvents } from "../agent-launch-events";
import type { Task } from "../../shared/types";
import { queueHarnessLaunchPrompt, takeLaunchPrompt } from "../harness-launch-prompt";

const task = (description: string) => ({ id: "task-1", projectId: "p1", description }) as unknown as Task;

beforeEach(() => {
	vi.clearAllMocks();
	enqueueHarnessPrompt.mockResolvedValue(undefined);
	applyHarnessTurnChange.mockResolvedValue(undefined);
});

describe("launch prompt outcome of a preparation run", () => {
	const settle = (runId: string, subject: Task = task("Do the thing"), withDescription = true) =>
		queueHarnessLaunchPrompt(subject, { runId, withDescription });

	it("is queued when the description is enqueued first, with no one waiting for it", async () => {
		await settle("queued-run");
		expect(enqueueHarnessPrompt).toHaveBeenCalledWith(expect.anything(), "Do the thing", { first: true });
		expect(takeLaunchPrompt("queued-run")).toBe("queued");
	});

	it("is failed when queueing throws, and the card says so", async () => {
		enqueueHarnessPrompt.mockRejectedValue(new Error("too long"));
		vi.stubEnv("DEV3_TELEMETRY", "on");
		vi.stubEnv("DO_NOT_TRACK", "");
		try {
			await settle("failed-run");
			expect(takeAgentLaunchEvents()).toEqual([]);
		} finally {
			vi.unstubAllEnvs();
		}
		await vi.waitFor(() => expect(applyHarnessTurnChange).toHaveBeenCalledTimes(1));
		expect(takeLaunchPrompt("failed-run")).toBe("failed");
	});
});
