import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskWatchItem } from "../../shared/task-watch-attention";
import type { Task } from "../../shared/types";
import { utf8Length } from "../../shared/pane-input";

const state = vi.hoisted(() => ({ memory: {} as object | null, items: [] as unknown[], board: "", fail: false, reads: 0 }));
vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("../task-watch-memory", () => ({ loadWatchMemory: vi.fn(async () => state.memory) }));
vi.mock("../task-watch-memory-service", () => ({
	loadAnnotatedWatchSnapshot: vi.fn(async () => {
		state.reads++;
		if (state.fail) throw new Error("unreadable");
		return { items: state.items, limits: [] };
	}),
}));
vi.mock("../coordinator-board", () => ({ coordinatorBoardEpilogue: vi.fn(async () => state.board) }));

import { boardBaseline, boardRecipientKey, clearBoardBaselines, forgetObligationsShown, forgetTerminalBoardBaselines, setBoardBaseline } from "../coordinator-board-baselines";
import { coordinatorObligations, coordinatorTrailer } from "../coordinator-obligations";

const coordinator = { id: "coord-1", taskType: "coordinator" } as unknown as Task;
const KEY = boardRecipientKey("coord-1");
const waiting = (n: number, reason = "публикация?"): TaskWatchItem => ({
	taskId: `t${n}`, projectId: "p", ref: `seq:${n}`, title: "T", relation: "child", closed: false, column: { label: "In Progress" },
	agent: { state: "running" }, pr: null, conditions: [],
	memory: { follow: "implicit", nextCheckDue: false, snoozed: false, unacked: [], hold: { on: "user", reason, since: new Date().toISOString() } },
} as TaskWatchItem);

beforeEach(() => {
	clearBoardBaselines();
	Object.assign(state, { memory: {}, items: [waiting(2)], board: "", fail: false, reads: 0 });
});

describe("a terminal coordinator's obligations trailer", () => {
	it("goes out once, returns after a new session or a lost delivery, and only then", async () => {
		expect(await coordinatorObligations(coordinator)).toMatch(/^<dev3-obligations>\n[\s\S]*- <seq:2> waits on user[\s\S]*<\/dev3-obligations>$/);
		expect(await coordinatorObligations(coordinator)).toBe("");
		forgetTerminalBoardBaselines("coord-1");
		expect(await coordinatorObligations(coordinator)).toContain("<seq:2>");
		forgetObligationsShown(KEY);
		expect(await coordinatorObligations(coordinator)).toContain("<seq:2>");
		expect(await coordinatorObligations({ ...coordinator, id: "coord-2" })).toContain("<seq:2>");
	});

	it("is empty for any other task, someone else's code, no memo and a failed read", async () => {
		expect(await coordinatorObligations({ ...coordinator, taskType: "pr-review" } as Task)).toBe("");
		expect(await coordinatorObligations({ ...coordinator, foreignCode: true } as Task)).toBe("");
		state.memory = null;
		expect(await coordinatorObligations(coordinator)).toBe("");
		expect(state.reads).toBe(0);
		state.memory = {};
		state.fail = true;
		expect(await coordinatorObligations(coordinator)).toBe("");
	});

	it("fits the bytes one read has left, whatever the script, and leaves the rest for the next message", async () => {
		state.items = Array.from({ length: 6 }, (_, n) => waiting(n + 1, "ждём ответа пользователя о публикации"));
		const first = await coordinatorObligations(coordinator, 700);
		expect(utf8Length(first)).toBeLessThanOrEqual(700);
		expect(first).toMatch(/\+\d more: `dev3 task watch list`/);
		const second = await coordinatorObligations(coordinator, 700);
		const refs = (text: string) => [...text.matchAll(/^- <(seq:\d)>/gm)].map((m) => m[1]);
		expect(refs(first).length).toBeGreaterThan(0);
		expect(refs(second).length).toBeGreaterThan(0);
		expect(refs(first).filter((ref) => refs(second).includes(ref))).toEqual([]);
	});

	it("comes before the board, which gives way when both do not fit and is whole next time", async () => {
		state.board = "<dev3-board>x</dev3-board>";
		expect(await coordinatorTrailer(coordinator, KEY, { obligations: true })).toMatch(/<\/dev3-obligations>\n\n<dev3-board>/);
		clearBoardBaselines();
		setBoardBaseline(KEY, { rows: new Map(), at: "x", fullAt: 1 });
		state.board = `<dev3-board>${"x".repeat(600)}</dev3-board>`;
		const tight = await coordinatorTrailer(coordinator, KEY, { obligations: true, budgetBytes: 800 });
		expect(tight).not.toContain("<dev3-board>");
		expect(boardBaseline(KEY)).toBeUndefined();
		expect(await coordinatorTrailer(coordinator, KEY, { obligations: true, budgetBytes: 800 })).toBe(state.board);
		expect(await coordinatorTrailer(coordinator, "conversation:x", { obligations: false })).toBe(state.board);
	});
});
