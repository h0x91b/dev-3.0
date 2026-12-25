import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentClosedTaskPayload } from "../../shared/agent-closed-task";
import { CLOSED_TASK_BATCH_QUIET_MS, createClosedTaskBatcher } from "../agent-closed-task-toast";


function closed(overrides: Partial<AgentClosedTaskPayload> = {}): AgentClosedTaskPayload {
	return { taskId: "t-1", projectId: "p1", seq: 1, title: "One", status: "completed", by: { kind: "self" }, ...overrides };
}

afterEach(() => {
	vi.useRealTimers();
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
});
