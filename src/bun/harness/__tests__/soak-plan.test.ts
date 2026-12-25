import { describe, expect, it } from "vitest";
import { describeSoak, SOAK_PHASES, type SoakCheckpoint, soakPlan, soakProblems, type SoakResult, type SoakTurn } from "./load-bench/soak-plan";
import { buildHistory } from "./load-bench/seed";

const turn = (id: string, over: Partial<SoakTurn & { startMs: number }> = {}) => ({ id, phase: "long", sentAt: 0, endedAt: 2_000, outcome: "settled", peakMb: 500, workerSilentMs: 900, mainLateMs: 5, openViewMs: 9, fileMb: 77, openMs: 700, startMs: 1_000, ...over });
const point = (name: string, over: Partial<SoakCheckpoint> = {}): SoakCheckpoint => ({ name, footprintMb: 200, allocatorMb: 180, jitMb: 10, mainHeapMb: null, workerHeapMb: null, liveSessions: null, workers: 1, ...over });
const result = (over: Partial<SoakResult> = {}): SoakResult => ({ at: "", source: "abc", label: "", bun: "1.4.5", boardMb: 31, load1: 50, stopped: null, turns: [turn("P1.1", { startMs: 9_000 }), turn("P1.2")], checkpoints: [], ...over });

describe("the soak bench", () => {
	it("leaves a chat's first turn out of its figures: that one starts the worker", () => {
		expect(describeSoak(result(), SOAK_PHASES)).toMatch(/77 MB +\| 2 +\| 700 +\| 1000 +\| 1000 /);
	});

	it("names a session that stayed in memory, a failed turn and a long silence", () => {
		expect(soakProblems(result())).toEqual([]);
		expect(soakProblems(result({ checkpoints: [point("later", { liveSessions: 3 })], turns: [turn("P1.1", { outcome: "error: boom" }), turn("P1.2", { workerSilentMs: 12_000 })] }))).toEqual(["turn P1.1 ended error: boom", '3 sessions still in memory at "later"', "the worker was silent for 12000 ms in turn P1.2"]);
	});

	it("seeds a chat that only edits clean after its last compaction, as the real one", () => {
		const entries = buildHistory(6, { mb: 6, compactedShare: 0.9 }).trimEnd().split("\n").map((line) => JSON.parse(line) as { type: string });
		const last = entries.map(({ type }) => type).lastIndexOf("compaction");
		expect(last).toBeGreaterThan(0);
		expect(entries.slice(last).filter(({ type }) => type === "context_edit").length).toBeGreaterThan(20);
		expect(soakPlan(SOAK_PHASES).map(({ history }) => history?.mb)).toEqual([0.2, 77, 150]);
	});
});
