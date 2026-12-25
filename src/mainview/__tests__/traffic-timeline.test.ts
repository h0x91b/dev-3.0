import { describe, expect, it } from "vitest";
import type { AgentMessageLogRow } from "../../shared/agent-message-log";
import type { Task, TaskMovement, TaskStatus } from "../../shared/types";
import type { TrafficRecord } from "../components/agent-traffic/traffic-model";
import { buildTimeline, type TrafficTimelineEvent } from "../components/agent-traffic/traffic-timeline";
import { notificationEvents } from "../notification-event";
import type { NotificationLogRow } from "../../shared/notification-log";

const T0 = Date.parse("2026-09-08T12:00:00.000Z");
const at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString();
const WINDOW = { start: T0, end: T0 + 60 * 60_000 };

let ids = 0;
const created = (minutes: number, to: TaskStatus): TaskMovement => ({
	id: `mv${++ids}`, at: at(minutes), kind: "created", to, toColumnId: null,
});
const moved = (minutes: number, from: TaskStatus, to: TaskStatus): TaskMovement => ({
	id: `mv${++ids}`, at: at(minutes), kind: "status", from, to, fromColumnId: null, toColumnId: null,
});
const task = (id: string, seq: number, movements: TaskMovement[], over: Partial<Task> = {}): Task =>
	({ id, projectId: "p", seq, title: `Task ${seq}`, description: "", status: "in-progress", movements, ...over }) as Task;

const record = (key: string, minutes: number, over: Partial<AgentMessageLogRow> = {}): TrafficRecord => ({
	key,
	row: {
		v: 1, at: at(minutes), fromTaskId: "a", fromSeq: 1, toTaskId: "b", toSeq: 2,
		toProjectId: "p", kind: "immediate", body: key, bodyKind: "text", status: "delivered", ...over,
	} as AgentMessageLogRow,
});

// Rows arrive newest first, exactly as the reader returns them.
const notifyRow = (minutes: number, over: Partial<NotificationLogRow> = {}): NotificationLogRow => ({
	v: 1, at: at(minutes), mode: "toast", level: "info", message: `notify ${minutes}`,
	taskId: "b", taskSeq: 2, projectId: "p", sourceTaskId: "a", sourceSeq: 1,
	outcome: "delivered", ...over,
});
const notifications = (rows: NotificationLogRow[]) =>
	notificationEvents([...rows].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)));

const shape = (events: TrafficTimelineEvent[]) =>
	events.map((event) => `${event.at - T0}:${event.kind}`);

describe("timeline assembly", () => {
	it("interleaves both kinds by time", () => {
		const timeline = buildTimeline({
			records: [record("m-late", 30), record("m-early", 10)],
			tasks: [task("t1", 11, [created(5, "todo"), moved(45, "todo", "completed")])],
			...WINDOW,
		});
		expect(shape(timeline)).toEqual([
			"300000:task", "600000:message", "1800000:message", "2700000:task",
		]);
	});

	it("clips both arms to the same window and never coerces a bad instant to 0", () => {
		const timeline = buildTimeline({
			records: [record("before", -5), record("inside", 10), record("after", 90)],
			tasks: [
				task("t1", 11, [created(-30, "todo"), moved(15, "todo", "in-progress"), moved(120, "in-progress", "completed")]),
				task("t2", 12, [{ id: "bad", at: "not a date", kind: "created", to: "todo", toColumnId: null }]),
			],
			...WINDOW,
		});
		expect(shape(timeline)).toEqual(["600000:message", "900000:task"]);
		// A 1970 event would have sorted ahead of everything and looked like the start.
		expect(timeline.every((event) => event.at >= WINDOW.start)).toBe(true);
	});

	it("keys a task event by its movement id, so a rebuild never duplicates it", () => {
		const subject = task("t1", 11, [created(5, "todo"), moved(20, "todo", "in-progress")]);
		const once = buildTimeline({ records: [], tasks: [subject], ...WINDOW });
		const twice = buildTimeline({ records: [], tasks: [subject, { ...subject }], ...WINDOW });
		expect(new Set(twice.map((event) => event.key)).size).toBe(once.length);
	});
});

describe("notification arm", () => {
	it("gives a notification-only window steps of its own", () => {
		const timeline = buildTimeline({
			records: [],
			tasks: [],
			notifications: notifications([notifyRow(12), notifyRow(40)]),
			...WINDOW,
		});
		// The whole point: nothing moved, nobody wrote, and the hour still replays.
		expect(shape(timeline)).toEqual(["720000:notification", "2400000:notification"]);
	});
});

