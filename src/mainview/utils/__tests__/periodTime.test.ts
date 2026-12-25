import { describe, expect, it } from "vitest";
import type { ProductivityStatEvent, TaskStatus } from "../../../shared/types";
import { computePeriodTime } from "../periodTime";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.parse("2026-10-16T08:00:00.000Z");
const at = (msAgo: number) => new Date(NOW - msAgo).toISOString();

let idc = 0;
function ev(over: Partial<ProductivityStatEvent> = {}): ProductivityStatEvent {
	idc += 1;
	return {
		taskId: `t${idc}`,
		seq: 1,
		projectId: "p1",
		projectName: "Proj",
		projectKind: "git",
		title: "task",
		status: "in-progress",
		createdAt: at(10 * DAY),
		movedAt: null,
		lifecycleStartedAt: null,
		insertions: 0,
		deletions: 0,
		files: 0,
		liveStats: false,
		agentId: null,
		configId: null,
		groupId: null,
		variantIndex: null,
		statusEnteredAt: null,
		focusMs: 0,
		focusByHour: {},
		movements: [],
		movementsDropped: 0,
		hibernated: false,
		...over,
	};
}

/** A task with a full movement log: `steps` are [msAgo, status], the first being creation. */
function logged(steps: Array<[number, TaskStatus]>, over: Partial<ProductivityStatEvent> = {}): ProductivityStatEvent {
	const last = steps[steps.length - 1];
	return ev({
		status: last[1],
		createdAt: at(steps[0][0]),
		movedAt: at(last[0]),
		statusEnteredAt: at(last[0]),
		movements: steps.map(([ago, to]) => ({ at: at(ago), to })),
		...over,
	});
}

const lastWeek = (events: ProductivityStatEvent[], lifetimeFocus = false) =>
	computePeriodTime(events, NOW - 7 * DAY, NOW, NOW, lifetimeFocus);

describe("computePeriodTime — clipping", () => {
	it("clips a task alive across both window edges to the window", () => {
		const r = computePeriodTime([logged([[30 * DAY, "in-progress"]])], NOW - 10 * DAY, NOW - 3 * DAY, NOW);
		expect(r.agentMs).toBe(7 * DAY);
		expect(r.inFlightMs).toBe(7 * DAY);
	});

	it("excludes To Do and closed time from in-flight, and user columns from agent time", () => {
		const t = logged([
			[6 * DAY, "todo"],
			[5 * DAY, "in-progress"],
			[4 * DAY, "review-by-ai"],
			[3 * DAY, "review-by-user"],
			[2 * DAY, "completed"],
		]);
		const r = lastWeek([t]);
		expect(r.inFlightMs).toBe(3 * DAY);
		expect(r.agentMs).toBe(2 * DAY);
	});

	it("counts both cycles of a reopened task and nothing while it was closed", () => {
		const t = logged([
			[6 * DAY, "in-progress"],
			[5 * DAY, "completed"],
			[2 * DAY, "in-progress"],
			[1 * DAY, "completed"],
		]);
		const r = lastWeek([t]);
		expect(r.agentMs).toBe(2 * DAY);
		expect(r.gapTasks).toBe(0);
	});
});

describe("computePeriodTime — history gaps are reported, never estimated", () => {
	it("leaves a gap for a move an older build made without logging it", () => {
		// Log says in-progress since 5d; statusEnteredAt says the task entered review 2d ago.
		const t = ev({
			status: "review-by-user",
			createdAt: at(5 * DAY),
			statusEnteredAt: at(2 * DAY),
			movements: [{ at: at(5 * DAY), to: "in-progress" }],
		});
		const r = lastWeek([t]);
		expect(r.agentMs).toBe(0);
		expect(r.inFlightMs).toBe(2 * DAY);
		expect(r.gapTasks).toBe(1);
	});
});

describe("computePeriodTime — parallel agents", () => {
	it("adds task-hours up but merges them for wall-clock", () => {
		const a = logged([[3 * DAY, "in-progress"], [1 * DAY, "review-by-user"]]);
		const b = logged([[2 * DAY, "in-progress"]]);
		const r = lastWeek([a, b]);
		expect(r.agentMs).toBe(4 * DAY); // 2d + 2d
		expect(r.agentWallMs).toBe(3 * DAY); // 3d ago → now, overlap counted once
	});
});

