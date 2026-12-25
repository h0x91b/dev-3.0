import { describe, expect, it, vi } from "vitest";
import type { Task } from "../../shared/types";

vi.mock("../data", () => ({ getTask: vi.fn() }));

import { preparationOutcomeOf } from "../cli-socket/launch-preparation";

function task(overrides: Partial<Task>): Task {
	return { id: "t1", status: "in-progress", ...overrides } as Task;
}

describe("preparationOutcomeOf", () => {
	it("carries the persisted error, and treats a task back in To Do without one as failed, never started", () => {
		expect(preparationOutcomeOf(task({ status: "todo", preparationError: "worktree missing" })))
			.toEqual({ state: "failed", error: "worktree missing" });
		expect(preparationOutcomeOf(task({ status: "todo" })).state).toBe("failed");
	});
});

