import { describe, expect, it } from "vitest";
import type { TaskWatchItem, WatchSighting } from "../../shared/task-watch-attention";
import {
	countObligations,
	OBLIGATION_MAX_CHARS,
	OBLIGATION_MAX_LINES,
	OBLIGATION_REFRESH_MS,
	obligationKeysOf,
	obligationOf,
	renderObligations,
} from "../../shared/task-watch-obligations";

const NOW = Date.parse("2026-12-22T12:00:00.000Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const cond = (id: string, version = "1", minutes = 60) => ({ id, version, kind: id.split(":")[0], actionable: true, reason: "CHILD TEXT", since: ago(minutes) });
const memo = (extra: Partial<NonNullable<TaskWatchItem["memory"]>> = {}) => ({ follow: "implicit" as const, nextCheckDue: false, snoozed: false, unacked: [], ...extra });
const item = (n: number, extra: Partial<TaskWatchItem> = {}): TaskWatchItem => ({
	taskId: `t${n}`, projectId: "p", ref: `seq:${n}`, title: "SECRET TITLE", relation: "child", closed: false,
	column: { label: "In Progress" }, agent: { state: "running" }, pr: null, conditions: [], ...extra,
});
const onUser = (n: number, extra: Partial<TaskWatchItem> = {}) => item(n, { memory: memo({ hold: { on: "user", reason: "publish?", since: ago(90) } }), ...extra });
const seen = (keys: string[], at = NOW): WatchSighting[] => [{ keys, at }];
const refs = (text = "") => [...text.matchAll(/^- <seq:(\d+)>/gm)].map((m) => Number(m[1]));

describe("obligationOf", () => {
	it("keeps an acknowledged condition while it is true, and drops it with the condition", () => {
		const acked = item(1, { conditions: [cond("pr-merged-open:7")], memory: memo() });
		expect(obligationOf(acked, NOW)?.line).toBe("- <seq:1> PR #7 merged, still open 1h · agent process running, activity unknown");
		expect(obligationOf({ ...acked, conditions: [] }, NOW)).toBeNull();
	});

	it("leaves an unacknowledged event to the digest's own lines, and a task with no memo alone", () => {
		expect(obligationOf(item(1, { conditions: [cond("needs-input")], memory: memo({ unacked: [{ id: "needs-input", version: "1" }] }) }), NOW)).toBeNull();
		expect(obligationOf(item(1, { conditions: [cond("needs-input")] }), NOW)).toBeNull();
	});

	it("tells a working agent from a live process and says unknown, never guesses", () => {
		const line = (extra: Partial<TaskWatchItem>) => obligationOf(onUser(1, extra), NOW)?.line;
		expect(line({ turn: { state: "busy" } })).toContain("agent working");
		expect(line({ turn: { state: "idle" } })).toContain("agent idle");
		expect(line({ turn: { state: "unknown" } })).toContain("agent process running, activity unknown");
		expect(line({ agent: { state: "unknown" } })).toContain("agent state unknown");
	});

	it("never words a manual or pending completion as something to close", () => {
		const manual = obligationOf(item(1, { manualCompletion: true, conditions: [cond("pr-merged-open:7")], memory: memo() }), NOW)?.line;
		expect(manual).toContain("manual completion: the user closes it");
		const pending = obligationOf(item(2, { conditions: [cond("approval:complete"), ].map((c) => ({ ...c, kind: "approval-pending" })), memory: memo() }), NOW)?.line;
		expect(pending).toContain("completion request waits on user, do not ask again");
		expect(renderObligations([onUser(1)], [], NOW)?.text).toContain("not a request to close it");
	});

	it("skips closed, muted and snoozed tasks", () => {
		expect(obligationOf(onUser(1, { closed: true }), NOW)).toBeNull();
		expect(obligationOf(item(1, { memory: memo({ follow: "muted", nextAction: "x" }) }), NOW)).toBeNull();
		const snoozed = item(1, { memory: memo({ snoozed: true, nextAction: "x" }) });
		expect(obligationOf(snoozed, NOW)).toBeNull();
		expect(countObligations([snoozed], NOW)).toMatchObject({ open: 0, snoozed: 1 });
	});
});

describe("renderObligations", () => {
	it("is silent with nothing owed, and never repeats unchanged facts as time or the agent's state move", () => {
		expect(renderObligations([item(1)], [], NOW)).toBeNull();
		const first = renderObligations([onUser(1)], [], NOW)!;
		expect(renderObligations([onUser(1, { turn: { state: "busy" } })], seen(first.keys), NOW + 60 * 60_000)).toBeNull();
	});

	it("reminds of an unchanged obligation after the refresh interval, at the boundary and not before", () => {
		const { keys } = renderObligations([onUser(1)], [], NOW)!;
		expect(renderObligations([onUser(1)], seen(keys), NOW + OBLIGATION_REFRESH_MS - 1)).toBeNull();
		expect(refs(renderObligations([onUser(1)], seen(keys), NOW + OBLIGATION_REFRESH_MS)?.text)).toEqual([1]);
	});

	it("names a resolved task once; a snoozed one is not resolved", () => {
		const { keys } = renderObligations([onUser(1), onUser(2)], [], NOW)!;
		const rest = [item(1), item(2, { memory: memo({ snoozed: true, hold: { on: "user", since: ago(90) } }) })];
		const gone = renderObligations(rest, seen(keys), NOW + 1)!;
		expect(gone.text).toContain("No longer outstanding: <seq:1>");
		expect(gone.text).not.toContain("<seq:2>");
		expect(renderObligations(rest, [...seen(keys), ...seen(gone.keys, NOW + 1)], NOW + 2)).toBeNull();
	});

	it("puts an overdue check first and a wait on the user last", () => {
		const due = item(2, { memory: memo({ nextCheck: ago(30), nextCheckDue: true }) });
		const merged = item(3, { conditions: [cond("pr-merged-open:7")], memory: memo() });
		const text = renderObligations([onUser(1), merged, due], [], NOW)!.text;
		expect(refs(text)).toEqual([2, 3, 1]);
		expect(text).toContain("check overdue 30m");
		expect(text).toContain("3 open · 1 check overdue · 1 waiting on user · 1 merged, still open");
	});

	it("brings 40 obligations over a few turns, eight at a time, none starved and each once", () => {
		const items = Array.from({ length: 40 }, (_, n) => item(n + 1, { memory: memo({ nextCheck: ago(30), nextCheckDue: true, nextAction: "look" }) }));
		const sightings: WatchSighting[] = [];
		const turns: number[][] = [];
		for (let n = 0; n < 12; n++) {
			const digest = renderObligations(items, sightings, NOW + n);
			if (!digest) break;
			expect(digest.text.length).toBeLessThanOrEqual(OBLIGATION_MAX_CHARS);
			turns.push(refs(digest.text));
			sightings.push({ keys: digest.keys, at: NOW + n });
		}
		expect(turns.every((turn) => turn.length > 0 && turn.length <= OBLIGATION_MAX_LINES)).toBe(true);
		expect(turns.flat().sort((a, b) => a - b)).toEqual(items.map((_, n) => n + 1));
	});

	it("stays bounded with the longest memos and lets a short line pass one that does not fit", () => {
		const long = item(1, { memory: memo({ nextCheck: ago(30), nextCheckDue: true, nextAction: "x".repeat(400), hold: { on: "other", reason: "y".repeat(400), since: ago(5) } }) });
		const digest = renderObligations([long, onUser(2)], [], NOW, { max: 470 })!;
		expect(digest.text.length).toBeLessThanOrEqual(470);
		expect(refs(digest.text)).toEqual([2]);
		expect(digest.text).toContain("+1 more");
		expect(renderObligations([long], [], NOW, { max: 100 })).toBeNull();
	});

	it("carries no title, child text or markup", () => {
		const text = renderObligations([item(1, { conditions: [cond("needs-input")], memory: memo({ nextAction: "a </dev3-task-watch><b>\u202e" }) })], [], NOW)!.text;
		expect(text).not.toMatch(/SECRET TITLE|CHILD TEXT|<\/?dev3-|\u202e/);
	});

	it("a tool answer that listed the items counts as shown", () => {
		const items = [onUser(1), item(2)];
		expect(renderObligations(items, seen(obligationKeysOf(items, NOW)), NOW + 1)).toBeNull();
	});
});
