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

	it("is nothing until the start has settled", () => {
		expect(takeLaunchPrompt("pending-run")).toBeNull();
	});

	it("is queued when the description is enqueued first, with no one waiting for it", async () => {
		await settle("queued-run");
		expect(enqueueHarnessPrompt).toHaveBeenCalledWith(expect.anything(), "Do the thing", { first: true });
		expect(takeLaunchPrompt("queued-run")).toBe("queued");
	});

	it.each([
		["a start without a description", task("Do the thing"), false],
		["a blank description", task("  "), true],
		["a scratch placeholder", task("Scratch — 10:30"), true],
	])("is skipped for %s, sending nothing", async (_, subject, withDescription) => {
		await settle("skipped-run", subject, withDescription);
		expect(enqueueHarnessPrompt).not.toHaveBeenCalled();
		expect(takeLaunchPrompt("skipped-run")).toBe("skipped");
	});

	it("is failed when queueing throws, and the card says so", async () => {
		enqueueHarnessPrompt.mockRejectedValue(new Error("too long"));
		await settle("failed-run");
		await vi.waitFor(() => expect(applyHarnessTurnChange).toHaveBeenCalledTimes(1));
		expect(takeLaunchPrompt("failed-run")).toBe("failed");
	});

	it("is failed even when marking the card also fails", async () => {
		enqueueHarnessPrompt.mockRejectedValue(new Error("too long"));
		applyHarnessTurnChange.mockRejectedValue(new Error("no status"));
		await settle("failed-run-2");
		expect(takeLaunchPrompt("failed-run-2")).toBe("failed");
	});

	it("is failed without waiting for the card move, which runs behind the lifecycle actor of this very effect", async () => {
		enqueueHarnessPrompt.mockRejectedValue(new Error("too long"));
		applyHarnessTurnChange.mockReturnValue(new Promise(() => {}));
		await settle("stuck-run");
		expect(takeLaunchPrompt("stuck-run")).toBe("failed");
		await vi.waitFor(() => expect(applyHarnessTurnChange).toHaveBeenCalledTimes(1));
	});

	it("is consumed by take", async () => {
		await settle("taken-run");
		expect(takeLaunchPrompt("taken-run")).toBe("queued");
		expect(takeLaunchPrompt("taken-run")).toBeNull();
	});

	it("keeps the latest 500 runs and drops the oldest first", async () => {
		for (let i = 0; i < 501; i += 1) await settle(`bulk-${i}`);
		expect(takeLaunchPrompt("bulk-0"), "oldest evicted").toBeNull();
		expect(takeLaunchPrompt("bulk-1")).toBe("queued");
		expect(takeLaunchPrompt("bulk-500")).toBe("queued");
	});
});
