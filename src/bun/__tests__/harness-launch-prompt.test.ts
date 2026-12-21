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
import { armLaunchPrompt, queueHarnessLaunchPrompt, releaseLaunchPrompt, takeLaunchPrompt } from "../harness-launch-prompt";

const task = (description: string) => ({ id: "task-1", projectId: "p1", description }) as unknown as Task;

beforeEach(() => {
	vi.clearAllMocks();
	enqueueHarnessPrompt.mockResolvedValue(undefined);
	applyHarnessTurnChange.mockResolvedValue(undefined);
});

describe("launch prompt outcome of an armed run", () => {
	it("is pending until the description settles", () => {
		armLaunchPrompt("pending-run");
		expect(takeLaunchPrompt("pending-run")).toBeNull();
		expect(takeLaunchPrompt("pending-run"), "still pending, not consumed").toBeNull();
		releaseLaunchPrompt("pending-run");
	});

	it("is queued when the description is enqueued first", async () => {
		armLaunchPrompt("queued-run");
		await queueHarnessLaunchPrompt(task("Do the thing"), { runId: "queued-run", withDescription: true });
		expect(enqueueHarnessPrompt).toHaveBeenCalledWith(expect.anything(), "Do the thing", { first: true });
		expect(takeLaunchPrompt("queued-run")).toBe("queued");
	});

	it.each([
		["a start without a description", task("Do the thing"), false],
		["a blank description", task("  "), true],
		["a scratch placeholder", task("Scratch — 10:30"), true],
	])("is skipped for %s, sending nothing", async (_, subject, withDescription) => {
		armLaunchPrompt("skipped-run");
		await queueHarnessLaunchPrompt(subject, { runId: "skipped-run", withDescription });
		expect(enqueueHarnessPrompt).not.toHaveBeenCalled();
		expect(takeLaunchPrompt("skipped-run")).toBe("skipped");
	});

	it("is failed when queueing throws, and the card says so", async () => {
		enqueueHarnessPrompt.mockRejectedValue(new Error("too long"));
		armLaunchPrompt("failed-run");
		await queueHarnessLaunchPrompt(task("Do the thing"), { runId: "failed-run", withDescription: true });
		await vi.waitFor(() => expect(applyHarnessTurnChange).toHaveBeenCalledTimes(1));
		expect(takeLaunchPrompt("failed-run")).toBe("failed");
	});

	it("is failed even when marking the card also fails", async () => {
		enqueueHarnessPrompt.mockRejectedValue(new Error("too long"));
		applyHarnessTurnChange.mockRejectedValue(new Error("no status"));
		armLaunchPrompt("failed-run-2");
		await queueHarnessLaunchPrompt(task("Do the thing"), { runId: "failed-run-2", withDescription: true });
		expect(takeLaunchPrompt("failed-run-2")).toBe("failed");
	});

	it("is failed without waiting for the card move, which runs behind the lifecycle actor of this very effect", async () => {
		enqueueHarnessPrompt.mockRejectedValue(new Error("too long"));
		applyHarnessTurnChange.mockReturnValue(new Promise(() => {}));
		armLaunchPrompt("stuck-run");
		await queueHarnessLaunchPrompt(task("Do the thing"), { runId: "stuck-run", withDescription: true });
		expect(takeLaunchPrompt("stuck-run")).toBe("failed");
		await vi.waitFor(() => expect(applyHarnessTurnChange).toHaveBeenCalledTimes(1));
	});

	it("is consumed by take", async () => {
		armLaunchPrompt("taken-run");
		await queueHarnessLaunchPrompt(task("Do the thing"), { runId: "taken-run", withDescription: true });
		expect(takeLaunchPrompt("taken-run")).toBe("queued");
		expect(takeLaunchPrompt("taken-run")).toBeNull();
	});

	it("is dropped by release, so a later settle stores nothing", async () => {
		armLaunchPrompt("released-run");
		releaseLaunchPrompt("released-run");
		await queueHarnessLaunchPrompt(task("Do the thing"), { runId: "released-run", withDescription: true });
		expect(takeLaunchPrompt("released-run")).toBeNull();
	});

	it("is not stored for a run nobody armed", async () => {
		await queueHarnessLaunchPrompt(task("Do the thing"), { runId: "unarmed-run", withDescription: true });
		expect(takeLaunchPrompt("unarmed-run")).toBeNull();
		armLaunchPrompt("unarmed-run");
		expect(takeLaunchPrompt("unarmed-run"), "arming afterwards starts pending, not from the old settle").toBeNull();
		releaseLaunchPrompt("unarmed-run");
	});

	it("keeps arming idempotent: a settled run is not reset to pending", async () => {
		armLaunchPrompt("rearmed-run");
		await queueHarnessLaunchPrompt(task("Do the thing"), { runId: "rearmed-run", withDescription: true });
		armLaunchPrompt("rearmed-run");
		expect(takeLaunchPrompt("rearmed-run")).toBe("queued");
	});
});
