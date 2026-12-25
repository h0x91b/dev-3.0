import { describe, expect, it } from "vitest";
import { applyWatchMemoryOp, overlayWatchMemory, parseWatchMemory, WATCH_MAX_TARGETS, WATCH_TEXT_MAX, watchedTargets, type WatchMemoryFile, type WatchMemoryOp, type WatchTargetKey } from "../../shared/task-watch-memory";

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
	it("mutes a child on unfollow and unmutes it on follow, keeping its memo", () => {
		const memo = run(null, A, { kind: "set", expectation: "report as a file" });
		const muted = run(memo.file, A, { kind: "unfollow", isChild: true });
		expect(muted.record).toMatchObject({ follow: "muted", expectation: "report as a file" });
		expect(watchedTargets(muted.file).muted).toEqual([A]);

		const back = run(muted.file, A, { kind: "follow", isChild: true });
		expect(back.record?.follow).toBeUndefined();
		expect(back.record?.expectation).toBe("report as a file");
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

	it("strips control characters and refuses over-long or empty text instead of cutting it", () => {
		expect(run(null, A, { kind: "set", expectation: "line one\n\tline\u0007 two" }).record?.expectation).toBe("line one line two");
		expect(() => run(null, A, { kind: "set", expectation: "x".repeat(WATCH_TEXT_MAX + 1) })).toThrow(/keep it under/);
		expect(() => run(null, A, { kind: "set", nextAction: " \n " })).toThrow(/empty/);
		expect(() => run(null, A, { kind: "set", nextCheck: "tomorrow-ish" })).toThrow(/Invalid next check/);
	});
});

describe("ack and changes since acknowledged", () => {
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
});

describe("snooze", () => {
	const seen = [{ id: "needs-input", version: "s1" }];

	it("a new event or a re-versioned one breaks it early", () => {
		const file = run(null, A, { kind: "snooze", until: new Date(T0 + 60 * MIN).toISOString(), baseline: seen }).file;
		expect(overlay(file, [...seen, { id: "pr-merged-open:9", version: "1" }], T0 + MIN)).toMatchObject({ snoozed: false, snoozeBrokenBy: ["pr-merged-open:9"] });
		expect(overlay(file, [{ id: "needs-input", version: "s2" }], T0 + MIN)).toMatchObject({ snoozed: false, snoozeBrokenBy: ["needs-input"] });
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

	it("fails clearly rather than evict a next check, expectation, hold or follow", () => {
		expect(() => run(full(true), A, { kind: "set", expectation: "x" })).toThrow(/forget some/);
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
});
