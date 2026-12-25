import { describe, expect, it } from "vitest";
import type { Task, TaskMovement, TaskStatus } from "../../shared/types";
import {
	projectTaskAt,
} from "../components/agent-traffic/task-history";

const at = (minutesAgo: number) =>
	new Date(Date.parse("2026-09-08T20:00:00.000Z") - minutesAgo * 60_000).toISOString();
const ms = (minutesAgo: number) => Date.parse(at(minutesAgo));

let ids = 0;
const created = (minutesAgo: number, to: TaskStatus): TaskMovement => ({
	id: `m${++ids}`, at: at(minutesAgo), kind: "created", to, toColumnId: null,
});
const moved = (minutesAgo: number, from: TaskStatus, to: TaskStatus, toColumnId: string | null = null): TaskMovement => ({
	id: `m${++ids}`, at: at(minutesAgo), kind: "status", from, to, fromColumnId: null, toColumnId,
});

const task = (overrides: Partial<Task> = {}): Task =>
	({ id: "t", projectId: "p", seq: 1, title: "Task", description: "", status: "in-progress", ...overrides }) as Task;

describe("projectTaskAt", () => {
	it("replays creation and every transition in order", () => {
		const subject = task({
			status: "completed",
			movements: [
				created(90, "todo"),
				moved(70, "todo", "in-progress"),
				moved(40, "in-progress", "review-by-user"),
				moved(20, "review-by-user", "completed"),
			],
		});
		expect(projectTaskAt(subject, ms(95))).toMatchObject({ present: false });
		expect(projectTaskAt(subject, ms(80))).toMatchObject({ present: true, status: "todo" });
		expect(projectTaskAt(subject, ms(50))).toMatchObject({ status: "in-progress" });
		expect(projectTaskAt(subject, ms(30))).toMatchObject({ status: "review-by-user" });
		expect(projectTaskAt(subject, ms(10))).toMatchObject({ status: "completed", confidence: "recorded" });
	});

	it("renders unknown rather than the live status when nothing was recorded", () => {
		const subject = task({ status: "completed" });
		// The card is completed NOW. Nothing about the past is known, so the status
		// is null — not "completed with a disclaimer", which reads as history to
		// anyone glancing at a green card. The card stays present because we cannot
		// know it did not exist.
		expect(projectTaskAt(subject, ms(600))).toEqual({
			present: true, status: null, columnId: null, confidence: "unrecorded",
		});
		expect(projectTaskAt(task({ status: "todo", movements: [] }), ms(600))).toEqual({
			present: true, status: null, columnId: null, confidence: "unrecorded",
		});
		// Live is not a reconstruction, so there the real status is the answer.
		expect(projectTaskAt(subject, null)).toMatchObject({ status: "completed", confidence: "recorded" });
	});

	it("keeps a task that no longer exists present and honestly unknown", () => {
		expect(projectTaskAt(undefined, ms(60))).toEqual({
			present: true, status: null, columnId: null, confidence: "unrecorded",
		});
		expect(projectTaskAt(undefined, null)).toMatchObject({ confidence: "unrecorded" });
	});
});
