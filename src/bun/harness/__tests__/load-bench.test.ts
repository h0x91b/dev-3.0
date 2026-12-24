import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { HostSample } from "./load-bench/host";
import { HTTP_REQUEST_LIMIT } from "../../../shared/http-request-limit";
import { sandboxProfile, shippedHttpLimit } from "./load-bench/layout";
import type { ModelCall } from "./load-bench/provider";
import { type BenchResult, compare, estimate, type OutsideSample, type RawRun, summarize } from "./load-bench/report";
import { DEFAULT_LIMIT_S, OutOfTime, requireTime, timeLimit, USAGE } from "./load-bench/time-limit";
import { answerText, DEFAULT_WORKLOAD, LATE_MOVE, LOST_MOVE, markText, planChats, readRequest, turnFails } from "./load-bench/workload";

const START = 1_000_000;
const load = { ...DEFAULT_WORKLOAD, chats: 100 };

const sample = (at: number, over: Partial<HostSample> = {}): HostSample => ({
	type: "sample", at: START + at, sent: [], ended: [], finished: [], board: [], boardPending: 0, boardGaveUp: [], statuses: [], saves: 0, late: [], lateMax: 0, fileCalls: [], renames: [], lockTrouble: [], openFiles: 1, queued: [], workerLate: [], liveTurns: 1, workers: 1, workersSeen: 1, placed: [], pushes: 0, pushKb: 0, heapMb: 1, ...over,
});
const outside = (at: number, over: Partial<OutsideSample> = {}): OutsideSample => ({
	at: START + at, load1: 10, memoryFreePct: 80, memoryPressure: 1, swapUsedMb: 0, dev3Mb: 1_000, dev3Cpu: 50, mainCpu: 10, workerCpuMax: 20, workerCpu: 20, toolCpu: 0, modelCpu: 0, controlLateMs: 1, ...over,
});
const call = (id: string, received: number, over: Partial<ModelCall> = {}): ModelCall => ({
	id, child: false, chat: Number(id.slice(1).split(".")[0]), turn: 1, step: 0, woken: false, received: START + received, previousEnd: null, tools: null, bytes: 1, ...over,
});
const run = (over: Partial<RawRun> = {}): RawRun => ({
	load, plan: planChats(load), startedAt: START, endedAt: START + 100_000, calls: [], answered: [], requestsOpen: [1], modelLateMs: [], unknownRequests: 0, host: [], outside: [outside(1_000)], cards: null, idle: null, stopped: null, missingOnDisk: [], cores: 16, boardBytes: 31_000_000, baselineMb: 500, ...over,
});
const summary = (over: Partial<RawRun> = {}): BenchResult => summarize(run(over), "", "abc", 1, 10);

describe("the load bench's workload", () => {
	it("keeps the mix of chats and their pace at every size, with card ids unique in their first eight characters", () => {
		for (const chats of [50, 100, 250, 1_000]) {
			const plan = planChats({ ...load, chats });
			expect(plan.filter(({ kind }) => kind === "long")).toHaveLength(chats * 0.04);
			expect(plan.filter(({ kind }) => kind === "medium")).toHaveLength(chats * 0.36);
			expect(plan.filter(({ subagents }) => subagents > 0)).toHaveLength(chats / 10);
			expect(plan[49].startMs).toBe(4_900);
			expect(new Set(plan.map(({ taskId }) => taskId.slice(0, 8))).size).toBe(chats);
		}
	});

	it("reads the newest turn, its step and its last tools' own times out of a raw request", () => {
		const old = markText({ chat: 7, turn: 1, steps: 4, subagents: 0 });
		const now = markText({ chat: 7, turn: 2, steps: 4, subagents: 1 });
		const child = markText({ chat: 7, turn: 2, steps: 2, subagents: 0, childIndex: 0 });
		const batch = (stamp: string) => `{"role":"assistant","tool_calls":[{"arguments":"${child}"}]},{"role":"tool","content":"x ${stamp}"}`;
		const body = `{"messages":[{"content":"${old}"},${batch("@@1,2@@")},{"content":"${now}"},${batch("@@10,20@@")},${batch("@@30,35@@ @@31,44@@")}]}`;
		expect(readRequest(body)).toEqual({ mark: { id: "P7.2", child: false, chat: 7, turn: 2, steps: 4, subagents: 1 }, step: 2, tools: { start: 30, end: 44 } });
		expect(readRequest(`{"messages":[{"content":"${child}"}]}`)?.mark).toMatchObject({ id: "C7.2.0", child: true });
		expect(readRequest("{}")).toBeNull();
	});
});

describe("the load bench's numbers", () => {
	it("counts turn start from acceptance and leaves the tools' own time out of a step", () => {
		const result = summary({
			calls: [call("P0.1", 1_300), call("P0.1", 9_050, { step: 1, previousEnd: START + 5_000, tools: { start: START + 5_020, end: START + 9_000 } })],
			host: [sample(2_000, { sent: [{ id: "P0.1", chat: 0, accepted: START + 1_000, acked: START + 1_010 }] })],
		});
		expect(result.turnStartMs.all.p50).toBe(300);
		expect(result.ownTimePerStepMs.all).toMatchObject({ beforeTools: { p50: 20 }, afterTools: { p50: 50 }, total: { p50: 70 } });
	});

	it("tells failed, stuck and merely unfinished turns apart", () => {
		const sent = ["P0.1", "P1.1", "P2.1", "P3.1"].map((id, chat) => ({ id, chat, accepted: START, acked: START }));
		const { turns } = summary({
			host: [sample(500, { sent }), sample(90_000, { ended: [{ chat: 1, at: START + 90_000, outcome: "failed", error: "boom" }], finished: [{ id: "P0.1", at: START + 80_000 }, { id: "P1.1", at: START + 90_000 }] })],
			answered: [{ id: answerText("x"), at: START, final: true }, { id: "P2.1", at: START + 10_000, final: true }, { id: "P3.1", at: START + 95_000, final: true }],
		});
		expect(turns).toMatchObject({ accepted: 4, finished: 2, failed: 1, lost: 0, stuck: 1, unfinished: 1, errors: { "failed: boom": 1 } });
		expect(summary({ missingOnDisk: ["P0.1"] }).turns.lost).toBe(1);
	});

	it("waits for a message dev3 queued, and names it when it never went", () => {
		const { turns } = summary({ calls: [call("P0.1", 1_300)], host: [sample(500, { queued: ["P0.1", "P1.1"] })] });
		expect(turns).toMatchObject({ queued: 2, queuedForGood: ["P1.1"], errors: {} });
	});

	it("does not count a refusal it asked for as a failure, and says what the board left the user with", () => {
		const load = { ...DEFAULT_WORKLOAD, chats: 20, failEvery: 10 };
		expect([turnFails(load, 3, 1), turnFails(load, 3, 2), turnFails(load, 9, 3)]).toEqual([true, false, false]);
		const result = summary({
			host: [sample(500, { ended: [{ chat: 3, at: START, outcome: "error", asked: true }], statuses: [{ at: START, ms: 40 }, { at: START, ms: null }] })],
			cards: { check: { cards: 20, wrong: 2, settledAfterMs: 75_000, alertsDue: 5, alertsMissing: 1, alertsTwice: 0 }, statuses: [{ at: START, ms: 60 }] },
		});
		expect(result.turns.failed).toBe(0);
		expect(result.cards).toMatchObject({ wrongAfterRun: 2, statuses: 3, neverShown: 1, statusLateMs: { p50: 60 }, alertsDue: 5, alertsMissing: 1 });
	});

	it("names what broke first, when, and with how many live turns", () => {
		const result = summary({
			host: [sample(5_000, { liveTurns: 40 }), sample(20_000, { liveTurns: 90, late: [{ at: START + 20_000, ms: 1_500 }], board: [{ at: START + 12_000, ms: 2_500, kind: "move" }] })],
			outside: Array.from({ length: 60 }, (_, second) => outside(second * 1_000, { mainCpu: second > 30 ? 99 : 10 })),
		});
		expect(result.breaks.map(({ what, atS, liveTurns }) => [what, atS, liveTurns])).toEqual([["board write (ms)", 12, 40], ["main-loop stall (ms)", 20, 90], ["main thread busy (% of a core)", 39, 90]]);
	});

	it("says how many workers were starting around each long stall, and how many chats shared a worker", () => {
		const placed = [["00000000", 0], ["00000001", 0], ["00000000", 0], ["00000002", 1]].map(([chat, worker]) => ({ at: START + 1_000, chat: chat as string, worker: worker as number }));
		const result = summary({ host: [sample(2_000, { workers: 3, placed, finished: [{ id: "P0.1", at: START + 3_500 }] }), sample(6_000, { workers: 7, late: [{ at: START + 5_500, ms: 3_000 }] })] });
		expect(result.mainLoop.over1s).toEqual([{ atS: 3, ms: 3_000, workersBefore: 3, workersAfter: 7 }]);
		expect(result.workers.chatsEachFirstMinute).toEqual([2, 1]);
		expect(result.workers.fullestEachSecond.slice(0, 6)).toEqual([0, 2, 2, 2, 1, 1]);
	});

	it("refuses to call runs of different workloads comparable, and shows the change of equal ones", () => {
		const before = summary();
		const after = summary({ outside: [outside(1_000, { dev3Mb: 500 })] });
		expect(compare(before, after)).toMatch(/dev3 memory, peak \(MB\) +\| +1,000 \| +500 \| +-50 %/);
		expect(compare(before, after)).not.toContain("NOT COMPARABLE");
		expect(compare(before, summary({ load: { ...load, steps: 9 } }))).toContain("NOT COMPARABLE: the runs differ in steps.");
	});

	it("says in a comparison that a run was cut short", () => {
		expect(compare(summary(), summary({ stopped: "time limit of 120 s" }))).toContain("The second run was cut short (time limit of 120 s)");
		expect(compare(summary(), summary())).not.toContain("cut short");
	});

	it("extends smaller runs in a straight line", () => {
		const at = (chats: number, dev3Mb: number) => summary({ load: { ...load, chats }, plan: planChats({ ...load, chats }), outside: [outside(1_000, { dev3Mb })] });
		expect(estimate([at(100, 1_000), at(200, 1_500)], 1_000).memoryMb).toBe(5_500);
	});
});

describe("the load bench's time limit", () => {
	it("is two minutes for the whole command, with time kept back to print", () => {
		expect(DEFAULT_LIMIT_S).toBe(120);
		expect(timeLimit(START)).toEqual({ seconds: 120, measureUntil: START + 110_000, endsAt: START + 120_000 });
		expect(timeLimit(START, 20)).toMatchObject({ measureUntil: START + 15_000, endsAt: START + 20_000 });
		expect(timeLimit(START + 0.4, 4.5)).toMatchObject({ measureUntil: START + 3_375, endsAt: START + 4_500 });
		expect(() => timeLimit(START, Number.NaN)).toThrow("--max-seconds");
		expect(USAGE).toContain("The whole command ends after 120 seconds");
	});

	it("refuses to go on once the measuring time is over", () => {
		expect(() => requireTime(timeLimit(Date.now() - 111_000))).toThrow(OutOfTime);
		expect(() => requireTime(timeLimit(Date.now()))).not.toThrow();
	});
});

it("runs dev3 with the HTTP limit its checkout ships, and leaves an older checkout with Bun's own", async () => {
	expect(await shippedHttpLimit(join(__dirname, "../../../.."))).toBe(HTTP_REQUEST_LIMIT);
	expect(await shippedHttpLimit(__dirname)).toBeNull();
});

it("keeps the bench off the network, the user's sign-ins and every folder but its own", () => {
	const profile = sandboxProfile("/bench", "/Users/me");
	expect(profile).toContain("(deny network-outbound)");
	expect(profile).toContain('(deny file-write*)\n(allow file-write* (subpath "/bench") (subpath "/dev"))');
	for (const secret of ["Library/Keychains", ".dev3.0/harness-accounts", ".claude", ".codex"]) expect(profile).toContain(`(subpath "/Users/me/${secret}")`);
	expect(profile).toContain("com.apple.SecurityServer");
});

it("still knows the lines dev3 logs when a card move fails", () => {
	expect(readFileSync(join(__dirname, "../../harness-turn-status.ts"), "utf8")).toMatch(LOST_MOVE);
	expect(readFileSync(join(__dirname, "../../card-delivery.ts"), "utf8")).toMatch(LATE_MOVE);
});
