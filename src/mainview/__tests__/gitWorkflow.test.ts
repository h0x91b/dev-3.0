import { describe, expect, it } from "vitest";
import { gitWorkflowSwitchBlocker, taskUsesWorktree } from "../../shared/types";

describe("taskUsesWorktree", () => {
	it("gives a gitless project's task a worktree only when it asked for one", () => {
		expect(taskUsesWorktree({ gitWorkflow: false }, {})).toBe(false);
		expect(taskUsesWorktree({ gitWorkflow: false }, { ownWorktree: true })).toBe(true);
	});
});

describe("gitWorkflowSwitchBlocker", () => {
	const idle = { status: "todo" as const, worktreePath: null };

	it("counts tasks that run, prepare or tear down", () => {
		const blocker = gitWorkflowSwitchBlocker({}, [
			{ status: "in-progress", worktreePath: "/wt/a" },
			{ status: "todo", worktreePath: null, preparing: true },
			{ status: "todo", worktreePath: null, runtimeState: { runtime: "tearing-down" } as never },
			idle,
		]);
		expect(blocker).toEqual({ reason: "live-tasks", count: 3 });
	});
});
