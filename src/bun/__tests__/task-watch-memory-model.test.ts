import { describe, expect, it } from "vitest";
import {
	applyWatchMemoryOp,
	overlayWatchMemory,
	parseWatchMemory,
	WATCH_MAX_ACKED,
	WATCH_MAX_TARGETS,
	WATCH_TEXT_MAX,
	watchedTargets,
	type WatchMemoryFile,
	type WatchMemoryOp,
	type WatchTargetKey,
} from "../../shared/task-watch-memory";

const PARENT = "parent-0000-1111";
const T0 = Date.parse("2026-12-21T10:00:00Z");
const MIN = 60_000;
const A: WatchTargetKey = { projectId: "proj-a", taskId: "task-a" };
const B: WatchTargetKey = { projectId: "proj-b", taskId: "task-b" };

function run(file: WatchMemoryFile | null, target: WatchTargetKey, op: WatchMemoryOp, now = T0) {
	return applyWatchMemoryOp(file, PARENT, target, op, now);
}

function overlay(file: WatchMemoryFile | null, events: Array<{ id: string; version: string }>, now = T0, closed = false, target = A) {
	return overlayWatchMemory({ ...target, closed, events }, file, now);
}

describe("follow / unfollow", () => {
	it("follows a non-child explicitly and drops it entirely on unfollow", () => {
		const followed = run(null, B, { kind: "follow", isChild: false, expectation: "PR by noon" });
		expect(followed.changed).toBe(true);
		expect(followed.record).toMatchObject({ follow: "explicit", expectation: "PR by noon" });
		expect(watchedTargets(followed.file)).toEqual({ explicit: [B], muted: [] });

		const gone = run(followed.file, B, { kind: "unfollow", isChild: false });
		expect(gone.record).toBeNull();
		expect(gone.file.targets).toEqual({});
	});

	it("mutes a child on unfollow and unmutes it on follow, keeping its memo", () => {
		const memo = run(null, A, { kind: "set", expectation: "report as a file" });
		const muted = run(memo.file, A, { kind: "unfollow", isChild: true });
		expect(muted.record).toMatchObject({ follow: "muted", expectation: "report as a file" });
		expect(watchedTargets(muted.file).muted).toEqual([A]);

		const back = run(muted.file, A, { kind: "follow", isChild: true });
		expect(back.record?.follow).toBeUndefined();
		expect(back.record?.expectation).toBe("report as a file");
	});

	it("does not write when unfollowing something it never followed", () => {
		const result = run(null, B, { kind: "unfollow", isChild: false });
		expect(result).toMatchObject({ changed: false, record: null });
		expect(result.file.rev).toBe(0);
	});
});

describe("set", () => {
	it("keeps what a task depends on across an ack and a reload, bounded, never itself", () => {
		const set = run(null, A, { kind: "set", dependsOn: [B, B] });
		expect(set.record?.dependsOn).toEqual([B]);
		const acked = run(set.file, A, { kind: "ack", events: [{ id: "e", version: "1" }] });
		expect(parseWatchMemory(JSON.stringify(acked.file), PARENT).targets["proj-a:task-a"].dependsOn).toEqual([B]);
		expect(() => run(null, A, { kind: "set", dependsOn: [A] })).toThrow();
		expect(() => run(null, A, { kind: "set", dependsOn: Array.from({ length: 6 }, (_, n) => ({ projectId: "p", taskId: `t${n}` })) })).toThrow();
		expect(run(acked.file, A, { kind: "set", dependsOn: null }).record?.dependsOn).toBeUndefined();
	});

	it("sets and clears memo fields, keeps hold.since across a reason change", () => {
		const first = run(null, A, { kind: "set", expectation: "x", nextAction: "y", nextCheck: "2026-12-21T12:00:00Z", hold: { on: "user", reason: "waiting on design" } });
		expect(first.record).toMatchObject({ expectation: "x", nextAction: "y", nextCheck: "2026-12-21T12:00:00.000Z", hold: { on: "user", since: new Date(T0).toISOString() } });

		const later = run(first.file, A, { kind: "set", hold: { on: "user", reason: "still waiting" } }, T0 + 5 * MIN);
		expect(later.record?.hold).toEqual({ on: "user", reason: "still waiting", since: new Date(T0).toISOString() });

		const cleared = run(later.file, A, { kind: "set", expectation: null, nextAction: null, nextCheck: null, hold: null });
		expect(cleared.record).toBeNull();
		expect(cleared.file.targets).toEqual({});
	});

	it("strips control characters and refuses over-long or empty text instead of cutting it", () => {
		expect(run(null, A, { kind: "set", expectation: "line one\n\tline\u0007 two" }).record?.expectation).toBe("line one line two");
		expect(() => run(null, A, { kind: "set", expectation: "x".repeat(WATCH_TEXT_MAX + 1) })).toThrow(/keep it under/);
		expect(() => run(null, A, { kind: "set", nextAction: " \n " })).toThrow(/empty/);
		expect(() => run(null, A, { kind: "set", nextCheck: "tomorrow-ish" })).toThrow(/Invalid next check/);
	});
});

describe("ack and changes since acknowledged", () => {
	it("is idempotent: a repeated ack changes nothing and bumps no revision", () => {
		const once = run(null, A, { kind: "ack", events: [{ id: "needs-input", version: "v1" }] });
		const twice = run(once.file, A, { kind: "ack", events: [{ id: "needs-input", version: "v1" }] }, T0 + MIN);
		expect(once.file.rev).toBe(1);
		expect(twice.changed).toBe(false);
		expect(twice.file.rev).toBe(1);
	});

	it("an ack of version A never masks version B of the same event", () => {
		const acked = run(null, A, { kind: "ack", events: [{ id: "ci-failed:12", version: "A" }] }).file;
		expect(overlay(acked, [{ id: "ci-failed:12", version: "A" }]).unacked).toEqual([]);
		expect(overlay(acked, [{ id: "ci-failed:12", version: "B" }]).unacked).toEqual([{ id: "ci-failed:12", version: "B" }]);
	});

	it("reading never acknowledges: the overlay leaves the file untouched", () => {
		const file = run(null, A, { kind: "set", expectation: "x" }).file;
		const before = JSON.stringify(file);
		overlay(file, [{ id: "prompt", version: "1" }]);
		overlay(file, [{ id: "prompt", version: "1" }]);
		expect(JSON.stringify(file)).toBe(before);
		expect(overlay(file, [{ id: "prompt", version: "1" }]).unacked).toHaveLength(1);
	});

	it("caps acknowledged events, evicting the oldest acks", () => {
		let file: WatchMemoryFile | null = null;
		for (let i = 0; i <= WATCH_MAX_ACKED; i++) {
			file = run(file, A, { kind: "ack", events: [{ id: `e${i}`, version: "1" }] }, T0 + i * MIN).file;
		}
		const acked = file!.targets["proj-a:task-a"].acked!;
		expect(Object.keys(acked)).toHaveLength(WATCH_MAX_ACKED);
		expect(acked.e0).toBeUndefined();
		expect(acked[`e${WATCH_MAX_ACKED}`]).toBeDefined();
	});

	it("refuses malformed events", () => {
		expect(() => run(null, A, { kind: "ack", events: [] })).toThrow(/Nothing to acknowledge/);
		expect(() => run(null, A, { kind: "ack", events: [{ id: "has space", version: "1" }] })).toThrow(/Invalid event id/);
		expect(() => run(null, A, { kind: "ack", events: [{ id: "ok", version: "" }] })).toThrow(/Invalid version/);
	});
});

describe("snooze", () => {
	const seen = [{ id: "needs-input", version: "s1" }];

	it("stays snoozed while nothing new happens, until its time", () => {
		const file = run(null, A, { kind: "snooze", until: new Date(T0 + 60 * MIN).toISOString(), baseline: seen }).file;
		expect(overlay(file, seen, T0 + 30 * MIN)).toMatchObject({ snoozed: true, snoozeUntil: new Date(T0 + 60 * MIN).toISOString() });
		expect(overlay(file, [], T0 + 30 * MIN).snoozed).toBe(true);
	});

	it("a new event or a re-versioned one breaks it early", () => {
		const file = run(null, A, { kind: "snooze", until: new Date(T0 + 60 * MIN).toISOString(), baseline: seen }).file;
		expect(overlay(file, [...seen, { id: "pr-merged-open:9", version: "1" }], T0 + MIN)).toMatchObject({ snoozed: false, snoozeBrokenBy: ["pr-merged-open:9"] });
		expect(overlay(file, [{ id: "needs-input", version: "s2" }], T0 + MIN)).toMatchObject({ snoozed: false, snoozeBrokenBy: ["needs-input"] });
	});

	it("without a time it lasts until the next change only", () => {
		const file = run(null, A, { kind: "snooze", baseline: seen }).file;
		expect(overlay(file, seen, T0 + 10_000 * MIN).snoozed).toBe(true);
		expect(overlay(file, [{ id: "approval:complete", version: "r1" }], T0 + MIN).snoozed).toBe(false);
	});

	it("reports a timed snooze that ran out and keeps it until the parent looks again", () => {
		const until = new Date(T0 + 60 * MIN).toISOString();
		const snoozed = run(null, A, { kind: "snooze", until, baseline: seen }).file;
		expect(overlay(snoozed, seen, T0 + 61 * MIN)).toMatchObject({ snoozed: false, snoozeEndedAt: until });

		const memoEdited = run(snoozed, A, { kind: "set", expectation: "x" }, T0 + 62 * MIN).file;
		expect(overlay(memoEdited, seen, T0 + 62 * MIN).snoozeEndedAt).toBe(until);

		const looked = run(memoEdited, A, { kind: "ack", events: seen }, T0 + 63 * MIN);
		expect(looked.record?.snooze).toBeUndefined();
		expect(overlay(looked.file, seen, T0 + 63 * MIN).snoozeEndedAt).toBeUndefined();
	});

	it("refuses a time in the past; unsnooze clears it", () => {
		expect(() => run(null, A, { kind: "snooze", until: new Date(T0 - MIN).toISOString(), baseline: [] })).toThrow(/past/);
		const file = run(null, A, { kind: "snooze", baseline: seen }).file;
		expect(run(file, A, { kind: "unsnooze" }).file.targets).toEqual({});
	});
});

describe("closed targets", () => {
	it("keeps the record but makes next check and snooze inert", () => {
		let file = run(null, A, { kind: "set", nextCheck: new Date(T0 - MIN).toISOString(), hold: { on: "parent" } }).file;
		file = run(file, A, { kind: "snooze", baseline: [] }).file;
		const open = overlay(file, [], T0);
		expect(open).toMatchObject({ nextCheckDue: true, snoozed: true });
		const closed = overlay(file, [], T0, true);
		expect(closed).toMatchObject({ closed: true, nextCheckDue: false, snoozed: false, hold: { on: "parent" } });
	});
});

describe("bounds", () => {
	function full(valued: boolean): WatchMemoryFile {
		let file: WatchMemoryFile | null = null;
		for (let i = 0; i < WATCH_MAX_TARGETS; i++) {
			const target = { projectId: "p", taskId: `t${i}` };
			file = valued
				? run(file, target, { kind: "set", nextCheck: new Date(T0 + MIN).toISOString() }, T0 + i).file
				: run(file, target, { kind: "ack", events: [{ id: "e", version: "1" }] }, T0 + i).file;
		}
		return file!;
	}

	it("evicts only dispensable (ack-only) records, oldest first", () => {
		const result = run(full(false), A, { kind: "follow", isChild: false });
		expect(Object.keys(result.file.targets)).toHaveLength(WATCH_MAX_TARGETS);
		expect(result.file.targets["p:t0"]).toBeUndefined();
		expect(result.file.targets["proj-a:task-a"]).toBeDefined();
	});

	it("fails clearly rather than evict a next check, expectation, hold or follow", () => {
		expect(() => run(full(true), A, { kind: "set", expectation: "x" })).toThrow(/forget some/);
	});

	it("lets a closed task's memo go first, whatever it holds", () => {
		const result = applyWatchMemoryOp(full(true), PARENT, A, { kind: "set", expectation: "x" }, T0, new Set(["p:t7"]));
		expect(result.file.targets["p:t7"]).toBeUndefined();
		expect(result.file.targets["p:t0"]).toBeDefined();
		expect(result.file.targets["proj-a:task-a"]?.expectation).toBe("x");
	});
});

describe("parse", () => {
	it("carries fields from a newer writer through a rewrite and drops broken targets", () => {
		const text = JSON.stringify({
			schema: 2, rev: 7, futureTop: true,
			targets: {
				"proj-a:task-a": { projectId: "proj-a", taskId: "task-a", updatedAt: new Date(T0).toISOString(), expectation: "x", futureField: { a: 1 } },
				broken: { taskId: 3 },
			},
		});
		const file = parseWatchMemory(text, PARENT);
		expect(Object.keys(file.targets)).toEqual(["proj-a:task-a"]);
		const next = run(file, A, { kind: "set", nextAction: "y" }).file;
		expect(next).toMatchObject({ futureTop: true, rev: 8 });
		expect(next.targets["proj-a:task-a"]).toMatchObject({ futureField: { a: 1 }, expectation: "x", nextAction: "y" });
	});

	it("throws on a file it cannot understand", () => {
		expect(() => parseWatchMemory("{ torn", PARENT)).toThrow(/not valid JSON/);
		expect(() => parseWatchMemory("[1,2]", PARENT)).toThrow(/unknown shape/);
	});
});
