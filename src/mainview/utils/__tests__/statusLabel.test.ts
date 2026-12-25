import { describe, it, expect, vi } from "vitest";
import { getStatusLabel } from "../statusLabel";
import type { TFunction } from "../../i18n";

function makeMockT(): TFunction {
	const fn = vi.fn((key: string) => {
		const map: Record<string, string> = {
			"status.todo": "To Do",
			"status.inProgress": "Agent is Working",
			"status.userQuestions": "Has Questions",
			"status.reviewByUser": "Your Review",
			"status.completed": "Completed",
			"status.cancelled": "Cancelled",
			"status.reviewByAi": "AI Review",
			"status.reviewByColleague": "PR Review",
		};
		return map[key] ?? key;
	}) as unknown as TFunction;
	(fn as unknown as Record<string, unknown>).plural = vi.fn();
	return fn;
}

describe("getStatusLabel", () => {
	it("returns custom label when project has customStatusLabels for the status", () => {
		const t = makeMockT();
		const project = { customStatusLabels: { todo: "Backlog", "in-progress": "Working" } };
		expect(getStatusLabel("todo", t, project)).toBe("Backlog");
		expect(getStatusLabel("in-progress", t, project)).toBe("Working");
	});
});
