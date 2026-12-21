import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentClosedTaskPayload } from "../../shared/agent-closed-task";
import { CLOSED_TASK_BATCH_MAX_MS, CLOSED_TASK_BATCH_QUIET_MS, closedTaskToast, createClosedTaskBatcher } from "../agent-closed-task-toast";
import type { TFunction } from "../i18n";

const t = Object.assign(
	(key: string, vars?: Record<string, unknown>) => (vars ? `${key} ${JSON.stringify(vars)}` : key),
	{ plural: (key: string, count: number, vars?: Record<string, unknown>) => `${key}#${count}${vars ? ` ${JSON.stringify(vars)}` : ""}` },
) as unknown as TFunction;

function closed(overrides: Partial<AgentClosedTaskPayload> = {}): AgentClosedTaskPayload {
	return { taskId: "t-1", projectId: "p1", seq: 1, title: "One", status: "completed", by: { kind: "self" }, ...overrides };
}

const deps = { t, projectName: () => "Alpha", openEnd: vi.fn() };

afterEach(() => {
	vi.useRealTimers();
});

describe("closedTaskToast", () => {
	it("is success for a completion and info for a cancellation, which is not a failure", () => {
		expect(closedTaskToast({ status: "completed", by: { kind: "self" }, tasks: [closed()] }, deps).variant).toBe("success");
		const cancelled = closedTaskToast({ status: "cancelled", by: { kind: "outside" }, tasks: [closed({ status: "cancelled" })] }, deps);
		expect(cancelled.variant).toBe("info");
		expect(cancelled.message).toBe("toast.taskClosed.cancelledOutside");
	});

	it("keeps a variant's -N on the task it names", () => {
		const { opts } = closedTaskToast({ status: "completed", by: { kind: "self" }, tasks: [closed({ seq: 5, variantIndex: 2 })] }, deps);
		expect(opts.context).toBe("#5-2 · Alpha · One");
	});
});

describe("createClosedTaskBatcher", () => {
	it("groups arrivals by closer and status once they go quiet", () => {
		vi.useFakeTimers();
		const flushed = vi.fn();
		const batcher = createClosedTaskBatcher(flushed);
		const coord = { kind: "task" as const, taskId: "t-c", projectId: "p1", seq: 9, title: "Coord" };
		batcher.add(closed({ taskId: "a", by: coord }));
		batcher.add(closed({ taskId: "b", by: coord }));
		batcher.add(closed({ taskId: "b", by: coord }));
		batcher.add(closed({ taskId: "c" }));

		vi.advanceTimersByTime(CLOSED_TASK_BATCH_QUIET_MS - 1);
		expect(flushed).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);

		const groups = flushed.mock.calls[0]![0] as Array<{ tasks: AgentClosedTaskPayload[] }>;
		expect(groups.map((g) => g.tasks.map((task) => task.taskId))).toEqual([["a", "b"], ["c"]]);
	});

	it("still flushes a steady trickle after the maximum wait", () => {
		vi.useFakeTimers();
		const flushed = vi.fn();
		const batcher = createClosedTaskBatcher(flushed);
		for (let elapsed = 0; elapsed < CLOSED_TASK_BATCH_MAX_MS; elapsed += 1000) {
			batcher.add(closed({ taskId: `t-${elapsed}` }));
			vi.advanceTimersByTime(1000);
		}
		expect(flushed).toHaveBeenCalledTimes(1);
	});
});
