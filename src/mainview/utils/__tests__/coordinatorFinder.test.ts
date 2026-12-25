import { describe, expect, it } from "vitest";
import type { Task } from "../../../shared/types";
import { coordinatorCandidates, digitCoordinator } from "../coordinatorFinder";

function task(id: string, over: Partial<Task> = {}): Task {
	return {
		id,
		seq: Number(id.replace(/\D/g, "")) || 1,
		projectId: "p1",
		title: `Task ${id}`,
		status: "in-progress",
		taskType: "coordinator",
		worktreePath: `/tmp/${id}`,
		...over,
	} as Task;
}

describe("coordinatorCandidates", () => {
	it("selects by taskType, never by title text", () => {
		const tasks = [
			task("t1"),
			task("t2", { taskType: undefined, title: "Coordinator of everything" }),
			task("t3", { taskType: "pr-review", title: "Review the coordinator" }),
		];
		expect(coordinatorCandidates(tasks, null, []).map((c) => c.task.id)).toEqual(["t1"]);
	});

	it("labels state and sinks no-agent then hibernated below live", () => {
		const tasks = [
			task("t1", { hibernated: true }),
			task("t2", { runtimeState: { runtime: "idle" } as Task["runtimeState"] }),
			task("t3"),
			task("t4"),
		];
		const result = coordinatorCandidates(tasks, "t4", []);
		expect(result.map((c) => [c.task.id, c.state])).toEqual([
			["t4", "current"],
			["t3", "live"],
			["t2", "no-agent"],
			["t1", "hibernated"],
		]);
	});
});

describe("digitCoordinator", () => {
	it("picks the first candidate among the target's projects only", () => {
		const tasks = [task("t1", { projectId: "p1" }), task("t2", { projectId: "p2", hibernated: true }), task("t3", { projectId: "p2" })];
		expect(digitCoordinator(tasks, ["p2"], null, [])?.id).toBe("t3");
	});
});

