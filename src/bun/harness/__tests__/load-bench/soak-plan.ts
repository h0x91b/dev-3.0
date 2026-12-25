/** What the soak bench plays, and how it judges the numbers. Pure: the arithmetic has a unit test. */
import type { ChatPlan, Workload } from "./workload";

export interface SoakPhase {
	name: string;
	/** The seeded session. 77 MB is the longest real chat of December 2026; 60 % of it came after its last compaction. */
	mb: number;
	turns: number;
}

export const SOAK_PHASES: readonly SoakPhase[] = [{ name: "short", mb: 0.2, turns: 24 }, { name: "long", mb: 77, turns: 8 }, { name: "longest", mb: 150, turns: 3 }];
/** Workers ended and started again, one short turn in each. */
export const SOAK_RESTARTS = 5;
const COMPACTED_SHARE = 0.4;

export const SOAK_WORKLOAD: Workload = {
	chats: 0, turns: 0, steps: 1, startRate: 1, longShare: 0, mediumShare: 0, subagentEvery: 0,
	firstTokenMs: 40, chunks: 10, chunkMs: 10, toolMs: 60, boardMb: 31, accounts: 1, failEvery: 0,
};

export const soakPlan = (phases: readonly SoakPhase[]): ChatPlan[] => phases.map(({ mb }, index) => ({
	index, kind: "short", taskId: `${String(index).padStart(8, "0")}-0000-4000-8000-000000000000`, startMs: 0, subagents: 0, account: 0, history: { mb, compactedShare: COMPACTED_SHARE },
}));

export interface SoakTurn {
	id: string;
	phase: string;
	sentAt: number;
	endedAt: number;
	outcome: string;
	/** Highest footprint of dev3's process during the turn; its workers are threads of it. */
	peakMb: number;
	/** Longest time the worker's heartbeat was overdue, and the longest stall of dev3's main thread. */
	workerSilentMs: number;
	mainLateMs: number;
	/** What the chat view asks for after a turn. */
	openViewMs: number;
	fileMb: number;
	/** The worker's own word on reading the session; null from a checkout that does not say. */
	openMs: number | null;
}

export interface SoakCheckpoint {
	name: string;
	footprintMb: number;
	/** JS objects and native buffers of every thread, and compiled JavaScript, as macOS counts them. */
	allocatorMb: number;
	jitMb: number;
	/** After a full collection; null where none was made. */
	mainHeapMb: number | null;
	workerHeapMb: number | null;
	liveSessions: number | null;
	workers: number;
}

export interface SoakResult {
	at: string;
	source: string;
	label: string;
	bun: string;
	boardMb: number;
	load1: number;
	stopped: string | null;
	turns: (SoakTurn & { startMs: number | null })[];
	checkpoints: SoakCheckpoint[];
}

const median = (values: readonly number[]): number => {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : Number.NaN;
};

/** One line per rule that a run broke; empty when it held them all. */
export function soakProblems(result: SoakResult): string[] {
	const problems = result.turns.filter(({ outcome }) => outcome !== "settled").map(({ id, outcome }) => `turn ${id} ended ${outcome}`);
	for (const { name, liveSessions } of result.checkpoints) if ((liveSessions ?? 0) > 2) problems.push(`${liveSessions} sessions still in memory at "${name}"`);
	for (const { id, workerSilentMs } of result.turns) if (workerSilentMs > 10_000) problems.push(`the worker was silent for ${workerSilentMs} ms in turn ${id}`);
	return problems;
}

const number = (value: number | null, digits = 0) => (value === null || !Number.isFinite(value) ? "-" : value.toFixed(digits));

export function describeSoak(result: SoakResult, phases: readonly SoakPhase[]): string {
	const rows = [["session", "turns", "open ms", "to 1st request ms", "worst", "turn ms", "worker silent ms", "main late ms", "peak MB", "view ms"]];
	for (const { name, mb } of phases) {
		// The first turn of a chat also loads its worker or fills a cache.
		const turns = result.turns.filter(({ phase }) => phase === name);
		const later = turns.slice(1);
		if (!turns.length) continue;
		const starts = later.flatMap(({ startMs }) => startMs ?? []);
		rows.push([`${mb} MB`, String(turns.length), number(median(later.flatMap((turn) => turn.openMs ?? []))), number(median(starts)), number(Math.max(...starts)), number(median(later.map((turn) => turn.endedAt - turn.sentAt))), number(Math.max(...later.map((turn) => turn.workerSilentMs))), number(Math.max(...later.map((turn) => turn.mainLateMs))), number(Math.max(...turns.map((turn) => turn.peakMb))), number(median(later.map((turn) => turn.openViewMs)))]);
	}
	const points = [["when", "footprint MB", "allocator MB", "JIT MB", "main heap MB", "worker heap MB", "sessions", "workers"]];
	for (const point of result.checkpoints) points.push([point.name, number(point.footprintMb), number(point.allocatorMb), number(point.jitMb), number(point.mainHeapMb, 1), number(point.workerHeapMb, 1), number(point.liveSessions), String(point.workers)]);
	const table = (all: string[][]) => all.map((row) => row.map((cell, column) => cell.padEnd(Math.max(...all.map((each) => each[column].length)))).join(" | ")).join("\n");
	const heaps = result.checkpoints.filter(({ name }) => name.startsWith("short, turn")).flatMap(({ mainHeapMb }) => mainHeapMb ?? []);
	const problems = soakProblems(result);
	return [
		`${result.source} ${result.label} · Bun ${result.bun} · board ${result.boardMb} MB · load ${result.load1}${result.stopped ? ` · cut short: ${result.stopped}` : ""}`,
		table(rows), "", table(points), "",
		// It swings by the size of the board: a copy of that is sometimes still held.
		...(heaps.length ? [`Main heap over the short chat, every ${SHORT_CHECK_EVERY} turns: ${heaps.map((each) => number(each)).join(", ")} MB`] : []),
		...(problems.length ? problems.map((each) => `PROBLEM: ${each}`) : ["No turn failed, no session was kept."]),
	].join("\n");
}

/** Every this many turns of the first chat the main heap is read after a collection. */
export const SHORT_CHECK_EVERY = 6;
