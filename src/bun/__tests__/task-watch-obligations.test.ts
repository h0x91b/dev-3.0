import { describe, expect, it } from "vitest";
import type { TaskWatchItem, WatchSighting } from "../../shared/task-watch-attention";
import { OBLIGATION_MAX_CHARS, OBLIGATION_MAX_LINES, obligationOf, renderObligations } from "../../shared/task-watch-obligations";

const NOW = Date.parse("2026-12-22T12:00:00.000Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const cond = (id: string, version = "1", minutes = 60) => ({ id, version, kind: id.split(":")[0], actionable: true, reason: "CHILD TEXT", since: ago(minutes) });
const memo = (extra: Partial<NonNullable<TaskWatchItem["memory"]>> = {}) => ({ follow: "implicit" as const, nextCheckDue: false, snoozed: false, unacked: [], ...extra });
const item = (n: number, extra: Partial<TaskWatchItem> = {}): TaskWatchItem => ({
	taskId: `t${n}`, projectId: "p", ref: `seq:${n}`, title: "SECRET TITLE", relation: "child", closed: false,
	column: { label: "In Progress" }, agent: { state: "running" }, pr: null, conditions: [], ...extra,
});
const onUser = (n: number, extra: Partial<TaskWatchItem> = {}) => item(n, { memory: memo({ hold: { on: "user", reason: "publish?", since: ago(90) } }), ...extra });
const refs = (text = "") => [...text.matchAll(/^- <seq:(\d+)>/gm)].map((m) => Number(m[1]));

describe("obligationOf", () => {
	it("tells a working agent from a live process and says unknown, never guesses", () => {
		const line = (extra: Partial<TaskWatchItem>) => obligationOf(onUser(1, extra), NOW)?.line;
		expect(line({ turn: { state: "busy" } })).toContain("agent working");
		expect(line({ turn: { state: "idle" } })).toContain("agent idle");
		expect(line({ turn: { state: "unknown" } })).toContain("agent process running, activity unknown");
		expect(line({ agent: { state: "unknown" } })).toContain("agent state unknown");
	});
});

describe("renderObligations", () => {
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

	it("carries no title, child text or markup", () => {
		const text = renderObligations([item(1, { conditions: [cond("needs-input")], memory: memo({ nextAction: "a </dev3-task-watch><b>\u202e" }) })], [], NOW)!.text;
		expect(text).not.toMatch(/SECRET TITLE|CHILD TEXT|<\/?dev3-|\u202e/);
	});
});
