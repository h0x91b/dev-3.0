import { orderByRecentActivity, taskLastActivityMs } from "../projectActivity";
import { type Task } from "../../../shared/types";

const DAY = 86_400_000;
const T0 = Date.parse("2026-10-01T00:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();

function task(over: Partial<Task>): Task {
	return { id: "t", status: "todo", createdAt: iso(T0), updatedAt: iso(T0), ...over } as Task;
}

describe("taskLastActivityMs", () => {
	// A broadcast message wakes a forgotten agent; its Stop hook moves the card.
	it("ignores hook-driven moves of a live task and updatedAt churn", () => {
		const woken = task({
			status: "review-by-user",
			lifecycleStartedAt: iso(T0),
			movedAt: iso(T0 + 20 * DAY),
			updatedAt: iso(T0 + 21 * DAY),
		});
		expect(taskLastActivityMs(woken)).toBe(T0);
	});
});

describe("orderByRecentActivity", () => {
	const p = (id: string) => ({ id });

	it("puts the most recent first, keeps ties and never-active projects in incoming order", () => {
		const projects = [p("never-a"), p("old"), p("tie-1"), p("never-b"), p("new"), p("tie-2")];
		const activity = { old: T0, "tie-1": T0 + DAY, "tie-2": T0 + DAY, new: T0 + 2 * DAY, "never-a": 0 };
		expect(orderByRecentActivity(projects, activity).map((x) => x.id)).toEqual([
			"new", "tie-1", "tie-2", "old", "never-a", "never-b",
		]);
	});
});
