import { describe, expect, it } from "vitest";
import type { ProductivityStatEvent, TaskStatus } from "../../../shared/types";
import { computeProductivityStats } from "../productivityStats";

const DAY = 86_400_000;
const NOW = Date.parse("2026-06-28T12:00:00.000Z");

let idc = 0;
function ev(over: Partial<ProductivityStatEvent> = {}): ProductivityStatEvent {
	idc += 1;
	return {
		taskId: `t${idc}`,
		seq: 1,
		projectId: "p1",
		projectName: "Proj A",
		projectKind: "git",
		title: "task",
		status: "completed" as TaskStatus,
		createdAt: new Date(NOW - 3 * DAY).toISOString(),
		movedAt: new Date(NOW - 1 * DAY).toISOString(),
		insertions: 0,
		deletions: 0,
		files: 0,
		liveStats: false,
		agentId: "claude",
		configId: "claude-auto-opus5-medium",
		groupId: null,
		variantIndex: null,
		statusEnteredAt: null,
		focusMs: 0,
		focusByHour: {},
		movements: [],
		movementsDropped: 0,
		hibernated: false,
		...over,
		lifecycleStartedAt: over.lifecycleStartedAt === undefined ? new Date(NOW - 2 * DAY).toISOString() : over.lifecycleStartedAt,
	};
}

describe("computeProductivityStats — week range", () => {
	const events: ProductivityStatEvent[] = [
		// 3 completed this week, 2 projects
		ev({ movedAt: new Date(NOW - 1 * DAY).toISOString(), insertions: 10, deletions: 5 }),
		ev({ movedAt: new Date(NOW - 2 * DAY).toISOString(), insertions: 20, deletions: 0 }),
		ev({ projectId: "p2", projectName: "Proj B", movedAt: new Date(NOW - 3 * DAY).toISOString(), insertions: 1, deletions: 1 }),
		// 1 completed last week (previous period)
		ev({ movedAt: new Date(NOW - 9 * DAY).toISOString(), insertions: 100, deletions: 100 }),
		// 1 cancelled this week
		ev({ status: "cancelled", movedAt: new Date(NOW - 2 * DAY).toISOString() }),
		// 1 in-progress (no completion) — counts toward tasksTotal/agentsRun only
		ev({ status: "in-progress", movedAt: undefined, insertions: 7, deletions: 0 }),
	];

	const r = computeProductivityStats(events, "week", NOW);

	it("counts tasks shipped this week vs last week with trend", () => {
		expect(r.hero.tasksShipped.value).toBe(3);
		expect(r.hero.tasksShipped.previous).toBe(1);
		expect(r.hero.tasksShipped.trendPct).toBe(200);
	});
});

describe("computeProductivityStats — task lifetime", () => {
	const at = (days: number) => new Date(NOW - days * DAY).toISOString();

	it("averages only tracked completion cycles and exposes them per project", () => {
		const r = computeProductivityStats([
			ev({ projectId: "p1", projectName: "Fast", lifecycleStartedAt: at(3), movedAt: at(1) }), // 48h
			ev({ projectId: "p1", projectName: "Fast", lifecycleStartedAt: at(2), movedAt: at(1) }), // 24h
			ev({ projectId: "p2", projectName: "Legacy", lifecycleStartedAt: null, movedAt: at(1) }),
		], "week", NOW);

		expect(r.hasLifecycleData).toBe(true);
		expect(r.hero.averageLifetimeHours.value).toBe(36);
		expect(r.perProject.find((p) => p.projectId === "p1")?.averageLifetimeMs).toBe(36 * 3_600_000);
		expect(r.perProject.find((p) => p.projectId === "p2")?.averageLifetimeMs).toBeNull();
	});
});

describe("computeProductivityStats — streaks", () => {
	it("computes current and best streak from consecutive completion days", () => {
		const events = [
			// current run: today, -1, -2
			ev({ movedAt: new Date(NOW).toISOString() }),
			ev({ movedAt: new Date(NOW - 1 * DAY).toISOString() }),
			ev({ movedAt: new Date(NOW - 2 * DAY).toISOString() }),
			// older run of 4: -6..-9
			ev({ movedAt: new Date(NOW - 6 * DAY).toISOString() }),
			ev({ movedAt: new Date(NOW - 7 * DAY).toISOString() }),
			ev({ movedAt: new Date(NOW - 8 * DAY).toISOString() }),
			ev({ movedAt: new Date(NOW - 9 * DAY).toISOString() }),
		];
		const r = computeProductivityStats(events, "all", NOW);
		expect(r.hero.streak.value).toBe(3);
		expect(r.counters.bestStreak).toBe(4);
	});
});

describe("computeProductivityStats — per-model-configuration breakdown", () => {
	const at = (d: number) => new Date(NOW - d * DAY).toISOString();

	it("groups completed tasks by the exact launch configuration", () => {
		const events: ProductivityStatEvent[] = [
			ev({ agentId: "builtin-claude", configId: "claude-auto-opus5-medium", movedAt: at(1) }),
			ev({ agentId: "builtin-claude", configId: "claude-auto-opus5-medium", movedAt: at(2) }),
			ev({ agentId: "builtin-claude", configId: "claude-auto-sonnet5-xhigh", movedAt: at(3) }),
			ev({ agentId: "builtin-codex", configId: "codex-default", movedAt: at(1) }),
		];
		const r = computeProductivityStats(events, "week", NOW);

		expect(r.perModelConfiguration).toHaveLength(3);
		expect(r.perModelConfiguration[0]).toMatchObject({
			configId: "claude-auto-opus5-medium",
			name: "Auto (Opus 5, Medium)",
			completed: 2,
			sharePct: 50,
			busiest: true,
		});
		expect(r.perModelConfiguration.find((config) => config.configId === "codex-default")?.name).toBe(
			"GPT-6.3 Astra Bypass [Medium] — Default",
		);
	});
});

describe("computeProductivityStats — time invested", () => {
	const at = (msAgo: number) => new Date(NOW - msAgo).toISOString();

	it("does not dump a long task's lifetime onto its close day", () => {
		// Worked 21 days, closed yesterday: the week sees 6 days of it, not 21.
		const events: ProductivityStatEvent[] = [
			ev({
				status: "completed",
				createdAt: at(21 * DAY),
				movedAt: at(1 * DAY),
				statusEnteredAt: at(1 * DAY),
				movements: [
					{ at: at(21 * DAY), to: "in-progress" },
					{ at: at(1 * DAY), to: "completed" },
				],
			}),
		];
		const r = computeProductivityStats(events, "week", NOW);
		expect(r.time.agentMs).toBe(6 * DAY);
		expect(r.time.inFlightMs).toBe(6 * DAY);
	});
});

describe("computeProductivityStats — period navigation (offset)", () => {
	it("shifts the week window one whole period into the past", () => {
		const events = [
			ev({ movedAt: new Date(NOW - 1 * DAY).toISOString() }),
			ev({ movedAt: new Date(NOW - 2 * DAY).toISOString() }),
			ev({ movedAt: new Date(NOW - 9 * DAY).toISOString() }),
		];
		const cur = computeProductivityStats(events, "week", NOW, 0);
		const prev = computeProductivityStats(events, "week", NOW, 1);
		expect(cur.hero.tasksShipped.value).toBe(2);
		expect(prev.hero.tasksShipped.value).toBe(1);
		expect(prev.offset).toBe(1);
		expect(prev.periodTo).toBe(cur.periodTo - 7 * DAY);
	});

	it("mtd covers the calendar month to date, compared with the same days of last month", () => {
		const at = (iso: string) => ev({ movedAt: new Date(iso).toISOString() });
		// NOW is June 28 noon UTC; local midnights keep the assertions timezone-free.
		const events = [at("2026-06-02T12:00:00"), at("2026-06-20T12:00:00"), at("2026-05-30T12:00:00"), at("2026-05-10T12:00:00")];
		const cur = computeProductivityStats(events, "mtd", NOW, 0);
		expect(cur.periodFrom).toBe(new Date(2026, 5, 1).getTime());
		expect(cur.periodTo).toBe(NOW);
		expect(cur.hero.tasksShipped.value).toBe(2);
		expect(cur.hero.tasksShipped.previous).toBe(1); // May 30 falls outside May 1..28
		expect(cur.series[0].label).toBe("1");

		const may = computeProductivityStats(events, "mtd", NOW, 1);
		expect(may.periodFrom).toBe(new Date(2026, 4, 1).getTime());
		expect(may.periodTo).toBe(new Date(2026, 5, 1).getTime());
		expect(may.hero.tasksShipped.value).toBe(2);
		expect(may.series).toHaveLength(31);
	});
});
