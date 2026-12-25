import { describe, expect, it } from "vitest";
import type { NotificationLogRow } from "../../shared/notification-log";
import { notificationEvents } from "../notification-event";

function notification(overrides: Partial<NotificationLogRow> = {}): NotificationLogRow {
	return {
		v: 1,
		at: "2026-09-07T10:00:00.000Z",
		mode: "toast",
		level: "info",
		message: "build green",
		taskId: "task-a",
		taskSeq: 11,
		taskTitle: "Task A as it was named then",
		projectId: "proj-1",
		sourceTaskId: "task-a",
		sourceSeq: 11,
		sourceProjectId: "proj-1",
		outcome: "delivered",
		...overrides,
	};
}

/** The reader returns newest first, so tests feed events in that order too. */
const newestFirst = (...rows: NotificationLogRow[]) => [...rows].reverse();

describe("notificationEvents", () => {
	it("keeps both ends when the notification was addressed at another task", () => {
		const [event] = notificationEvents([notification({
			taskId: "task-b", taskSeq: 22, taskTitle: "Task B",
			sourceTaskId: "task-a", sourceSeq: 11, sourceTitle: "Task A",
		})]);
		expect(event.target).toEqual({ projectId: "proj-1", taskId: "task-b", seq: 22, title: "Task B" });
		expect(event.origin).toEqual({ projectId: "proj-1", taskId: "task-a", seq: 11, title: "Task A" });
		expect(event.crossAddressed).toBe(true);
	});

	it("drops a row whose timestamp cannot be parsed instead of dating it to 1970", () => {
		const events = notificationEvents(newestFirst(
			notification({ at: "not a date", message: "broken" }),
			notification({ at: "2026-09-07T10:00:00.000Z", message: "real" }),
		));
		expect(events.map(event => event.row.message)).toEqual(["real"]);
	});

	describe("stable identity", () => {
		// The page arrives newest-first and is truncated at `limit` from the OLD end,
		// so every one of these is a different way for a key to move.
		const twin = notification({ message: "identical twin" });

		it("does not collapse two identical notifications into one", () => {
			const events = notificationEvents([twin, twin, twin]);
			expect(events).toHaveLength(3);
			expect(new Set(events.map(event => event.key)).size).toBe(3);
		});
	});
});

describe("a notification with no task and no project", () => {
	// Reported from combined QA as "the project allowlist drops project-less rows,
	// so a notification sent without a task is invisible". The reader disproves it
	// on disk (notification-log-read.test.ts: an allowlist always keeps a row with
	// no project, and an EMPTY allowlist keeps exactly those). This is the other
	// half: normalization must not drop it either, so whatever swallowed it lives
	// downstream of both.
	const rows = [
		notification({
			level: "error",
			message: "sent from a plain shell",
			taskId: null, taskSeq: null, taskTitle: undefined,
			projectId: null,
			sourceTaskId: null, sourceSeq: null, sourceTitle: undefined, sourceProjectId: undefined,
		}),
	];

	it("survives normalization with both endpoints null, rather than being dropped", () => {
		const [event] = notificationEvents(rows);
		expect(event).toBeDefined();
		expect(event.target).toBeNull();
		expect(event.origin).toBeNull();
		expect(event.crossAddressed).toBe(false);
	});
});
