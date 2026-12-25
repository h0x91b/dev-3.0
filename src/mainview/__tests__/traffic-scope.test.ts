import { describe, expect, it } from "vitest";
import type { AgentMessageLogRow } from "../../shared/agent-message-log";
import type { Task, TaskMovement, TaskStatus } from "../../shared/types";
import type { TrafficRecord } from "../components/agent-traffic/traffic-model";
import { buildTimeline } from "../components/agent-traffic/traffic-timeline";
import { type TrafficNotificationEvent } from "../notification-event";
import { ACTIVE_PROJECTS, activeProjectIds, scopeProjectIds } from "../components/agent-traffic/traffic-scope";

const T0 = Date.parse("2026-09-09T09:00:00.000Z");
const at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString();
const WINDOW = { start: T0, end: T0 + 60 * 60_000 };

let ids = 0;
const created = (minutes: number, to: TaskStatus): TaskMovement => ({
	id: `mv${++ids}`, at: at(minutes), kind: "created", to, toColumnId: null,
});
const task = (id: string, projectId: string, movements: TaskMovement[], over: Partial<Task> = {}): Task =>
	({ id, projectId, seq: 1, title: id, description: "", status: "in-progress", movements, ...over }) as Task;

const record = (key: string, minutes: number, over: Partial<AgentMessageLogRow> = {}): TrafficRecord => ({
	key,
	row: {
		v: 1, at: at(minutes), fromTaskId: "a", fromSeq: 1, toTaskId: "b", toSeq: 2,
		toProjectId: "p-to", kind: "immediate", body: key, bodyKind: "text", status: "delivered", ...over,
	} as AgentMessageLogRow,
});

const active = (input: { records?: TrafficRecord[]; tasks?: Task[]; notifications?: TrafficNotificationEvent[] }) =>
	[...activeProjectIds(buildTimeline({
		records: input.records ?? [], tasks: input.tasks ?? [],
		notifications: input.notifications ?? [], ...WINDOW,
	}))].sort();

describe("active project membership", () => {
	it("counts both ends of a message, so the sending board is not dropped", () => {
		expect(active({ records: [record("m1", 10, { fromProjectId: "p-from" })] })).toEqual(["p-from", "p-to"]);
	});

	it("ignores events outside the selected window, on either arm", () => {
		expect(active({
			records: [record("early", -30, { toProjectId: "p-early" }), record("late", 120, { toProjectId: "p-late" })],
			tasks: [task("t1", "p-before", [created(-5, "todo")]), task("t2", "p-after", [created(90, "todo")])],
		})).toEqual([]);
	});
});

describe("scope resolution", () => {
	const settled = { active: new Set(["p1"]), settled: true };

	it("narrows All active projects to the recorded set", () => {
		expect(scopeProjectIds({ scope: ACTIVE_PROJECTS, ...settled })).toEqual(new Set(["p1"]));
	});

	it("admits everything while history is still loading — unread is not inactive", () => {
		expect(scopeProjectIds({ scope: ACTIVE_PROJECTS, active: new Set(), settled: false })).toBeNull();
	});
});

