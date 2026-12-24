/** Turns what the processes reported into the bench's numbers, the first thing that broke, and a before/after table. Pure. */
import type { CardCheck, CardStatus, HostSample } from "./host";
import type { MachineState } from "./machine";
import type { ModelCall } from "./provider";
import { CHAT_KINDS, type ChatPlan, type Workload } from "./workload";

/** One second as the parent saw it from outside, so a frozen dev3 is still measured. CPU in percent of one core. */
export interface OutsideSample extends MachineState {
	at: number;
	dev3Mb: number;
	dev3Cpu: number;
	mainCpu: number;
	/** The busiest worker thread and all of them. */
	workerCpuMax: number;
	workerCpu: number;
	toolCpu: number;
	modelCpu: number;
	/** The parent's own timer lateness: what the machine did to a process that was not busy. */
	controlLateMs: number;
}

export interface RawRun {
	load: Workload;
	plan: ChatPlan[];
	startedAt: number;
	endedAt: number;
	calls: ModelCall[];
	answered: { id: string; at: number; final: boolean }[];
	modelLateMs: number[];
	requestsOpen: number[];
	unknownRequests: number;
	host: HostSample[];
	outside: OutsideSample[];
	idle: { boardCeilingPerSec: number; workerHeapMb: number[]; mainHeapMb: number; liveSessions: number; /** Footprint with every turn over and both heaps collected. */ settledMb: number; /** The same after the quiet minutes, when idle workers had time to end. */ quiet: { minutes: number; mb: number; workers: number } | null } | null;
	cards: { check: CardCheck; statuses: CardStatus[] } | null;
	/** Why the run ended before its work was done. */
	stopped: string | null;
	/** Finished turns whose answer or run-end is not on disk. */
	missingOnDisk: string[];
	cores: number;
	boardBytes: number;
	/** dev3 with the board loaded and no worker yet. */
	baselineMb: number;
}

export interface Spread { n: number; p50: number; p95: number; max: number }

export function spread(values: readonly number[]): Spread {
	const sorted = [...values].sort((a, b) => a - b);
	const at = (share: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] : 0);
	return { n: sorted.length, p50: round(at(0.5)), p95: round(at(0.95)), max: round(sorted[sorted.length - 1] ?? 0) };
}
const round = (value: number) => (Math.abs(value) >= 10 ? Math.round(value) : Math.round(value * 100) / 100);
function counted(texts: readonly string[]): Record<string, number> {
	const counts: Record<string, number> = {};
	for (const text of texts) counts[text] = (counts[text] ?? 0) + 1;
	return counts;
}
const mean = (values: readonly number[]) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0);
const most = (values: readonly number[]) => values.reduce((max, value) => Math.max(max, value), 0);

/** What counts as broken. Judgements, not measurements: change them here and both runs of a comparison move together. */
export const BREAK_LIMITS = {
	/** A frozen window this long is felt by the person. */
	mainStallMs: 1_000,
	boardWriteMs: 2_000,
	turnStartMs: 5_000,
	/** One thread this busy over ten seconds has no room left, in percent of a core. */
	threadCpu: 90,
	/** All of the bench's processes, in percent of the machine. */
	machineCpu: 85,
	memoryFreePct: 20,
} as const;

export interface Break { what: string; value: number; limit: number; atS: number; liveTurns: number }

const WINDOW_MS = 10_000;

export interface Window {
	fromS: number;
	liveTurns: number;
	callsPerSec: number;
	turnStartP50: number;
	afterToolsP50: number;
	mainCpu: number;
	workerCpuMax: number;
	workerCpu: number;
	toolCpu: number;
	dev3Mb: number;
	boardWritesPerSec: number;
	boardPending: number;
	stallMaxMs: number;
	fileCallP95: number;
	load1: number;
}

export interface BenchResult {
	version: 1;
	label: string;
	source: string;
	at: string;
	load: Workload;
	/** Null for what the measured checkout does by itself. */
	maxWorkers: number | null;
	/** Bun's limit of HTTP requests at once, where the run changed it, and the Bun that ran. */
	maxHttp: number | null;
	bun: string;
	chats: Record<string, number>;
	historyMb: number;
	seconds: number;
	stopped: string | null;
	machine: { cores: number; load1: Spread; load1Before: number; memoryFreePctMin: number; controlLateMs: Spread; modelLateMs: Spread };
	turnStartMs: Record<string, Spread>;
	/** Each chat's first one, shortest first. */
	firstTurnStartsMs: number[];
	ownTimePerStepMs: Record<string, { beforeTools: Spread; afterTools: Spread; total: Spread }>;
	memoryMb: { baseline: number; median: number; peak: number; peakPerChat: number; settled: number | null; quiet: { minutes: number; mb: number; workers: number } | null; openFilesMost: number; mainHeapPeak: number; mainHeapAfterGc: number; workerHeapAfterGc: number[]; liveSessionsAfterGc: number };
	cpu: { mainMean: number; mainPeak: number; busiestWorkerMean: number; busiestWorkerPeak: number; workersMean: number; toolsMean: number; dev3SecondsPerCall: number };
	workers: { most: number; seen: number; /** Distinct chats given to each worker in the first minute. */ chatsEachFirstMinute: number[]; /** Turns running in the fullest worker, at each second of the first minute. */ fullestEachSecond: number[]; stallMs: Spread; stallsOver1s: number };
	mainLoop: { /** One small asynchronous file call from the main thread. */ fileCallMs: Spread; renameMs: Spread; stallMs: Spread; stallsOver250ms: number; stallsOver1s: number; stalledSharePct: number; /** With the live workers before and after: a stall while they start is not the board's. */ over1s: { atS: number; ms: number; workersBefore: number; workersAfter: number }[] };
	turns: { planned: number; accepted: number; finished: number; failed: number; lost: number; stuck: number; unfinished: number; neverReachedModel: number; /** Messages dev3 queued instead of sending, and those of them it never sent. */ queued: number; queuedForGood: string[]; /** The first ones lost. */ lostIds: string[]; errors: Record<string, number> };
	board: { fileMb: number; asked: number; saves: number; gaveUp: number; writesPerSec: number; writesPerSecPeak: number; ceilingPerSec: number | null; writeMs: Spread; pendingMax: number; /** Warnings of the board's file lock, by text. */ lockTrouble: Record<string, number> };
	/** Null where the run ended before the cards could be compared. */
	cards: { wrongAfterRun: number | null; settledAfterMs: number | null; statuses: number; neverShown: number; statusLateMs: Spread; alertsDue: number | null; alertsMissing: number | null; alertsTwice: number | null };
	window: { pushesPerSec: number; pushKbPerSec: number };
	calls: { /** Model requests open at once. */ openMost: number; total: number; perSecPeak: number; chatsServed: number };
	breaks: Break[];
	timeline: Window[];
}

function turnStarts(raw: RawRun): { at: number; ms: number; chat: number; turn: number }[] {
	const first = new Map<string, number>();
	for (const call of raw.calls) if (!call.child && call.step === 0 && !call.woken && !first.has(call.id)) first.set(call.id, call.received);
	return raw.host.flatMap((sample) => sample.sent).flatMap((sent) => {
		const received = first.get(sent.id);
		return received === undefined ? [] : [{ at: received, ms: received - sent.accepted, chat: sent.chat, turn: Number(sent.id.split(".")[1]) }];
	});
}

/** Our own time around one batch of tools: its answer's end to the first tool, and the last tool's end to the next request. */
function ownTimes(raw: RawRun) {
	return raw.calls.flatMap((call) => {
		if (call.step === 0 || call.woken || !call.tools || call.previousEnd === null) return [];
		const before = Math.max(0, call.tools.start - call.previousEnd);
		const after = Math.max(0, call.received - call.tools.end);
		return [{ at: call.received, chat: call.chat, child: call.child, before, after, total: before + after }];
	});
}

export function findBreaks(raw: RawRun, starts = turnStarts(raw)): Break[] {
	const liveAt = (at: number) => raw.host.reduce((found, sample) => (sample.at <= at + 500 ? sample.liveTurns : found), 0);
	const breaks: Break[] = [];
	const first = (what: string, limit: number, points: { at: number; value: number }[]) => {
		const hit = points.filter((point) => point.value >= limit).sort((a, b) => a.at - b.at)[0];
		if (hit) breaks.push({ what, value: round(hit.value), limit, atS: Math.round((hit.at - raw.startedAt) / 1000), liveTurns: liveAt(hit.at) });
	};
	first("main-loop stall (ms)", BREAK_LIMITS.mainStallMs, raw.host.flatMap((sample) => sample.late.map(({ at, ms }) => ({ at, value: ms }))));
	first("board write (ms)", BREAK_LIMITS.boardWriteMs, raw.host.flatMap((sample) => sample.board.map(({ at, ms }) => ({ at, value: ms }))));
	first("board write given up", 1, raw.host.flatMap((sample) => sample.boardGaveUp.map((at) => ({ at, value: 1 }))));
	first("turn start (ms)", BREAK_LIMITS.turnStartMs, starts.map(({ at, ms }) => ({ at, value: ms })));
	const averaged = (pick: (sample: OutsideSample) => number) => raw.outside.flatMap((sample, index) => {
		const window = raw.outside.slice(Math.max(0, index - WINDOW_MS / 1000 + 1), index + 1);
		return window.length < WINDOW_MS / 1000 ? [] : [{ at: sample.at, value: mean(window.map(pick)) }];
	});
	first("main thread busy (% of a core)", BREAK_LIMITS.threadCpu, averaged((sample) => sample.mainCpu));
	first("one worker thread busy (% of a core)", BREAK_LIMITS.threadCpu, averaged((sample) => sample.workerCpuMax));
	first("bench CPU (% of the machine)", BREAK_LIMITS.machineCpu, averaged((sample) => (sample.dev3Cpu + sample.toolCpu + sample.modelCpu) / raw.cores));
	const memory = raw.outside.find((sample) => sample.memoryFreePct < BREAK_LIMITS.memoryFreePct || sample.memoryPressure > 1);
	if (memory) breaks.push({ what: "free memory (%)", value: memory.memoryFreePct, limit: BREAK_LIMITS.memoryFreePct, atS: Math.round((memory.at - raw.startedAt) / 1000), liveTurns: liveAt(memory.at) });
	first("failed turn", 1, raw.host.flatMap((sample) => [...sample.ended.filter((end) => end.outcome !== "settled" && !end.asked).map(({ at }) => ({ at, value: 1 })), ...sample.sent.filter((sent) => sent.error).map(({ accepted }) => ({ at: accepted, value: 1 }))]));
	return breaks.sort((a, b) => a.atS - b.atS);
}

function timeline(raw: RawRun, starts: ReturnType<typeof turnStarts>, own: ReturnType<typeof ownTimes>): Window[] {
	const windows: Window[] = [];
	for (let from = raw.startedAt; from < raw.endedAt; from += WINDOW_MS) {
		const inside = <T extends { at: number }>(items: readonly T[]) => items.filter(({ at }) => at >= from && at < from + WINDOW_MS);
		const host = inside(raw.host);
		const outside = inside(raw.outside);
		if (!outside.length) continue;
		const seconds = Math.min(WINDOW_MS, raw.endedAt - from) / 1000;
		windows.push({
			fromS: Math.round((from - raw.startedAt) / 1000), liveTurns: most(host.map((sample) => sample.liveTurns)),
			callsPerSec: round(raw.calls.filter(({ received }) => received >= from && received < from + WINDOW_MS).length / seconds),
			turnStartP50: spread(inside(starts).map(({ ms }) => ms)).p50, afterToolsP50: spread(inside(own).map(({ after }) => after)).p50,
			mainCpu: Math.round(mean(outside.map((sample) => sample.mainCpu))), workerCpuMax: Math.round(mean(outside.map((sample) => sample.workerCpuMax))),
			workerCpu: Math.round(mean(outside.map((sample) => sample.workerCpu))), toolCpu: Math.round(mean(outside.map((sample) => sample.toolCpu))),
			dev3Mb: Math.round(most(outside.map((sample) => sample.dev3Mb))), boardWritesPerSec: round(host.reduce((sum, sample) => sum + sample.saves, 0) / seconds),
			boardPending: most(host.map((sample) => sample.boardPending)), stallMaxMs: most(host.map((sample) => sample.lateMax)), fileCallP95: spread(host.flatMap((sample) => sample.fileCalls)).p95, load1: round(mean(outside.map((sample) => sample.load1))),
		});
	}
	return windows;
}

/** Seconds between two model calls of one chat when dev3 itself takes no time: turns a call rate into live chats. */
export function idealSecondsPerCall(load: Workload): number {
	const model = load.firstTokenMs + load.chunks * load.chunkMs;
	return (model + (load.toolMs * load.steps + 1_000) / (load.steps + 1)) / 1000;
}

function sharedInFirstMinute(raw: RawRun): number[] {
	const chats = new Map<number, Set<string>>();
	for (const { at, chat, worker } of raw.host.flatMap((sample) => sample.placed)) if (at < raw.startedAt + 60_000) chats.set(worker, (chats.get(worker) ?? new Set()).add(chat));
	return [...chats.values()].map(({ size }) => size).sort((a, b) => b - a);
}

function fullestWorker(raw: RawRun): number[] {
	const ends = new Map<number, number[]>();
	for (const { id, at } of raw.host.flatMap((sample) => sample.finished)) ends.set(Number(id.slice(1).split(".")[0]), [...(ends.get(Number(id.slice(1).split(".")[0])) ?? []), at]);
	const turns = raw.host.flatMap((sample) => sample.placed).map(({ at, chat, worker }) => ({ from: at, to: (ends.get(Number(chat)) ?? []).find((end) => end > at) ?? raw.endedAt, chat, worker }));
	return turns.length === 0 ? [] : Array.from({ length: 60 }, (_, second) => {
		const now = raw.startedAt + second * 1000;
		const where = new Map(turns.filter(({ from, to }) => from <= now && now < to).map(({ chat, worker }) => [chat, worker]));
		const held = new Map<number, number>();
		for (const worker of where.values()) held.set(worker, (held.get(worker) ?? 0) + 1);
		return most([...held.values()]);
	});
}

function longStalls(raw: RawRun): BenchResult["mainLoop"]["over1s"] {
	return raw.host.flatMap((sample) => sample.late).filter(({ ms }) => ms >= 1_000).map(({ at, ms }) => ({
		atS: Math.round((at - ms - raw.startedAt) / 1000), ms,
		workersBefore: raw.host.reduce((workers, sample) => (sample.at <= at - ms ? sample.workers : workers), 0), workersAfter: raw.host.find((sample) => sample.at > at)?.workers ?? 0,
	}));
}

/** A turn whose last answer is this old and that still has not ended. */
const STUCK_AFTER_MS = 60_000;

export function summarize(raw: RawRun, label: string, source: string, historyMb: number, load1Before: number, maxWorkers: number | null = null, maxHttp: number | null = null): BenchResult {
	const starts = turnStarts(raw);
	const own = ownTimes(raw);
	const windows = timeline(raw, starts, own);
	const kindOf = (chat: number) => raw.plan[chat]?.kind ?? "short";
	const sent = raw.host.flatMap((sample) => sample.sent);
	const finished = new Set(raw.host.flatMap((sample) => sample.finished.map(({ id }) => id)));
	const failures = [...raw.host.flatMap((sample) => sample.ended.filter((end) => end.outcome !== "settled" && !end.asked).map((end) => `${end.outcome}: ${end.error ?? ""}`)), ...sent.flatMap((each) => (each.error ? [`refused: ${each.error}`] : []))];
	const errors = counted(failures.map((failure) => failure.slice(0, 160)));
	const accepted = sent.filter((each) => !each.error);
	const finalAnswer = new Map(raw.answered.filter(({ final }) => final).map(({ id, at }) => [id, at]));
	const open = accepted.filter(({ id }) => !finished.has(id));
	const silent = open.filter(({ id }) => raw.endedAt - (finalAnswer.get(id) ?? raw.endedAt) > STUCK_AFTER_MS);
	const queued = raw.host.flatMap((sample) => sample.queued);
	const reached = new Set(raw.calls.map(({ id }) => id));
	const seconds = (raw.endedAt - raw.startedAt) / 1000;
	const late = raw.host.flatMap((sample) => sample.late.map(({ ms }) => ms));
	const workerLate = raw.host.flatMap((sample) => sample.workerLate.map(({ ms }) => ms));
	const cpu = (pick: (sample: OutsideSample) => number) => raw.outside.map(pick);
	const last = windows[windows.length - 1];
	const full = windows.filter((window) => window !== last || windows.length === 1);
	const perSecPeak = most(full.map((window) => window.callsPerSec));
	const ownCallsPeak = most(full.map(({ fromS }) => raw.calls.filter((call) => !call.child && !call.woken && call.received >= raw.startedAt + fromS * 1000 && call.received < raw.startedAt + fromS * 1000 + WINDOW_MS).length / (WINDOW_MS / 1000)));
	const byKind = <T>(build: (match: (chat: number, child?: boolean) => boolean) => T) => Object.fromEntries([
		["all", build((_, child) => !child)], ...CHAT_KINDS.map((kind) => [kind, build((chat, child) => !child && kindOf(chat) === kind)]),
	]) as Record<string, T>;
	const ownOf = (match: (chat: number, child?: boolean) => boolean) => {
		const some = own.filter((each) => match(each.chat, each.child));
		return { beforeTools: spread(some.map(({ before }) => before)), afterTools: spread(some.map(({ after }) => after)), total: spread(some.map(({ total }) => total)) };
	};
	const statuses = [...raw.host.flatMap((sample) => sample.statuses), ...(raw.cards?.statuses ?? [])];
	const peak = most(cpu((sample) => sample.dev3Mb));
	return {
		version: 1, label, source, at: new Date(raw.startedAt).toISOString(), load: raw.load, maxWorkers, maxHttp, bun: Bun.version,
		chats: { ...Object.fromEntries(CHAT_KINDS.map((kind) => [kind, raw.plan.filter((chat) => chat.kind === kind).length])), withSubagents: raw.plan.filter((chat) => chat.subagents > 0).length },
		historyMb, seconds: Math.round(seconds), stopped: raw.stopped,
		machine: { cores: raw.cores, load1: spread(cpu((sample) => sample.load1)), load1Before, memoryFreePctMin: Math.min(...cpu((sample) => sample.memoryFreePct)), controlLateMs: spread(cpu((sample) => sample.controlLateMs)), modelLateMs: spread(raw.modelLateMs) },
		turnStartMs: { ...byKind((match) => spread(starts.filter(({ chat }) => match(chat)).map(({ ms }) => ms))), firstTurn: spread(starts.filter(({ turn }) => turn === 1).map(({ ms }) => ms)), laterTurns: spread(starts.filter(({ turn }) => turn > 1).map(({ ms }) => ms)) },
		firstTurnStartsMs: starts.filter(({ turn }) => turn === 1).map(({ ms }) => ms).sort((a, b) => a - b),
		ownTimePerStepMs: { ...byKind(ownOf), subagents: ownOf((_, child) => child === true) },
		memoryMb: { baseline: Math.round(raw.baselineMb), median: spread(cpu((sample) => sample.dev3Mb)).p50, peak: Math.round(peak), peakPerChat: round((peak - raw.baselineMb) / raw.load.chats), settled: raw.idle ? Math.round(raw.idle.settledMb) : null, quiet: raw.idle?.quiet ?? null, openFilesMost: most(raw.host.map((sample) => sample.openFiles)), mainHeapPeak: most(raw.host.map((sample) => sample.heapMb)), mainHeapAfterGc: raw.idle?.mainHeapMb ?? -1, workerHeapAfterGc: raw.idle?.workerHeapMb ?? [], liveSessionsAfterGc: raw.idle?.liveSessions ?? -1 },
		cpu: {
			mainMean: Math.round(mean(cpu((sample) => sample.mainCpu))), mainPeak: most(windows.map((window) => window.mainCpu)),
			busiestWorkerMean: Math.round(mean(cpu((sample) => sample.workerCpuMax))), busiestWorkerPeak: most(windows.map((window) => window.workerCpuMax)),
			workersMean: Math.round(mean(cpu((sample) => sample.workerCpu))), toolsMean: Math.round(mean(cpu((sample) => sample.toolCpu))),
			dev3SecondsPerCall: Math.round((cpu((sample) => sample.dev3Cpu).reduce((sum, value) => sum + value, 0) / 100 / Math.max(1, raw.calls.length)) * 1000) / 1000,
		},
		workers: { most: most(raw.host.map((sample) => sample.workers)), seen: most(raw.host.map((sample) => sample.workersSeen)), chatsEachFirstMinute: sharedInFirstMinute(raw), fullestEachSecond: fullestWorker(raw), stallMs: spread(workerLate), stallsOver1s: workerLate.filter((ms) => ms >= 1_000).length },
		mainLoop: { fileCallMs: spread(raw.host.flatMap((sample) => sample.fileCalls)), renameMs: spread(raw.host.flatMap((sample) => sample.renames)), stallMs: spread(late), stallsOver250ms: late.filter((ms) => ms >= 250).length, stallsOver1s: late.filter((ms) => ms >= 1_000).length, stalledSharePct: Math.round((late.reduce((sum, ms) => sum + ms, 0) / 10 / seconds) * 10) / 10, over1s: longStalls(raw) },
		turns: {
			planned: raw.load.chats * raw.load.turns, accepted: accepted.length, finished: finished.size, failed: failures.length, lost: raw.missingOnDisk.length, stuck: silent.length,
			unfinished: open.length - silent.length, neverReachedModel: accepted.filter(({ id }) => !reached.has(id)).length, queued: queued.length, queuedForGood: queued.filter((id) => !reached.has(id)), lostIds: raw.missingOnDisk.slice(0, 50), errors,
		},
		board: {
			fileMb: Math.round(raw.boardBytes / 100_000) / 10, asked: raw.host.reduce((sum, sample) => sum + sample.board.length, 0), saves: raw.host.reduce((sum, sample) => sum + sample.saves, 0), gaveUp: raw.host.reduce((sum, sample) => sum + sample.boardGaveUp.length, 0), writesPerSec: round(raw.host.reduce((sum, sample) => sum + sample.saves, 0) / seconds),
			writesPerSecPeak: most(windows.map((window) => window.boardWritesPerSec)), ceilingPerSec: raw.idle?.boardCeilingPerSec ?? null,
			writeMs: spread(raw.host.flatMap((sample) => sample.board.map(({ ms }) => ms))), pendingMax: most(raw.host.map((sample) => sample.boardPending)), lockTrouble: counted(raw.host.flatMap((sample) => sample.lockTrouble)),
		},
		cards: {
			wrongAfterRun: raw.cards?.check.wrong ?? null, settledAfterMs: raw.cards?.check.settledAfterMs ?? null, statuses: statuses.length, neverShown: statuses.filter(({ ms }) => ms === null).length,
			statusLateMs: spread(statuses.flatMap(({ ms }) => (ms === null ? [] : [ms]))), alertsDue: raw.cards?.check.alertsDue ?? null, alertsMissing: raw.cards?.check.alertsMissing ?? null, alertsTwice: raw.cards?.check.alertsTwice ?? null,
		},
		window: { pushesPerSec: round(raw.host.reduce((sum, sample) => sum + sample.pushes, 0) / seconds), pushKbPerSec: round(raw.host.reduce((sum, sample) => sum + sample.pushKb, 0) / seconds) },
		calls: { openMost: most(raw.requestsOpen), total: raw.calls.length, perSecPeak, chatsServed: Math.round(ownCallsPeak * idealSecondsPerCall(raw.load)) },
		breaks: findBreaks(raw, starts), timeline: windows,
	};
}

type Row = [name: string, pick: (result: BenchResult) => number | null];
const ROWS: Row[] = [
	["machine load, median (load average)", (r) => r.machine.load1.p50],
	["idle process timer late, p95 (ms)", (r) => r.machine.controlLateMs.p95],
	["fake model late, p95 (ms)", (r) => r.machine.modelLateMs.p95],
	["turn start, median (ms)", (r) => r.turnStartMs.all.p50],
	["turn start, p95 (ms)", (r) => r.turnStartMs.all.p95],
	["turn start of chats over 20 MB, median (ms)", (r) => r.turnStartMs.long.p50],
	["own time per step, median (ms)", (r) => r.ownTimePerStepMs.all.total.p50],
	["own time per step, p95 (ms)", (r) => r.ownTimePerStepMs.all.total.p95],
	["tools to next request, median (ms)", (r) => r.ownTimePerStepMs.all.afterTools.p50],
	["same in chats over 20 MB, median (ms)", (r) => r.ownTimePerStepMs.long.afterTools.p50],
	["dev3 memory, median (MB)", (r) => r.memoryMb.median],
	["dev3 memory, peak (MB)", (r) => r.memoryMb.peak],
	["main thread's JS heap, peak (MB)", (r) => r.memoryMb.mainHeapPeak],
	["dev3 memory after the run, collected (MB)", (r) => r.memoryMb.settled],
	["the same after the quiet minutes (MB)", (r) => r.memoryMb.quiet?.mb ?? null],
	["memory per chat over idle dev3 (MB)", (r) => r.memoryMb.peakPerChat],
	["workers at once", (r) => r.workers.most],
	["main thread, mean (% of a core)", (r) => r.cpu.mainMean],
	["busiest worker, mean (% of a core)", (r) => r.cpu.busiestWorkerMean],
	["dev3 CPU per model call (s)", (r) => r.cpu.dev3SecondsPerCall],
	["main-loop stall, longest (ms)", (r) => r.mainLoop.stallMs.max],
	["main-loop stalls over 250 ms", (r) => r.mainLoop.stallsOver250ms],
	["main loop stalled (% of the time)", (r) => r.mainLoop.stalledSharePct],
	["one file call on the main thread, p95 (ms)", (r) => r.mainLoop.fileCallMs.p95],
	["one file rename, longest (ms)", (r) => r.mainLoop.renameMs.max],
	["worker stall, longest (ms)", (r) => r.workers.stallMs.max],
	["turns finished", (r) => r.turns.finished],
	["turns failed", (r) => r.turns.failed],
	["turns lost", (r) => r.turns.lost],
	["messages queued instead of sent", (r) => r.turns.queued],
	["queued messages never sent", (r) => r.turns.queuedForGood.length],
	["turns answered a minute ago, still open", (r) => r.turns.stuck],
	["turns unfinished at the time limit", (r) => r.turns.unfinished],
	["board changes asked for", (r) => r.board.asked],
	["board writes given up (some are tried again)", (r) => r.board.gaveUp],
	["file lock warnings", (r) => Object.values(r.board.lockTrouble).reduce((sum, count) => sum + count, 0)],
	["cards in the wrong column after the run", (r) => r.cards.wrongAfterRun],
	["statuses the card never showed", (r) => r.cards.neverShown],
	["card shows a new status, median (ms)", (r) => r.cards.statusLateMs.p50],
	["card shows a new status, p95 (ms)", (r) => r.cards.statusLateMs.p95],
	["alerts due", (r) => r.cards.alertsDue],
	["alerts missing", (r) => r.cards.alertsMissing],
	["alerts raised twice", (r) => r.cards.alertsTwice],
	["board writes per second, peak 10 s", (r) => r.board.writesPerSecPeak],
	["board writes per second, idle ceiling", (r) => r.board.ceilingPerSec],
	["board write, p95 (ms)", (r) => r.board.writeMs.p95],
	["model calls per second, peak 10 s", (r) => r.calls.perSecPeak],
	["model requests open at once, most", (r) => r.calls.openMost],
	["open files of dev3, most", (r) => r.memoryMb.openFilesMost],
	["live chats those calls amount to", (r) => r.calls.chatsServed],
];

function table(head: string[], rows: string[][]): string {
	const widths = head.map((title, column) => Math.max(title.length, ...rows.map((row) => row[column].length)));
	const line = (cells: string[]) => `| ${cells.map((cell, column) => (column ? cell.padStart(widths[column]) : cell.padEnd(widths[column]))).join(" | ")} |`;
	return [line(head), `|${widths.map((width, column) => (column ? `${"-".repeat(width + 1)}:` : "-".repeat(width + 2))).join("|")}|`, ...rows.map(line)].join("\n");
}
const show = (value: number | null) => (value === null ? "-" : value.toLocaleString("en-US", { maximumFractionDigits: 3 }));

/** One column per run. */
export function describe(results: readonly BenchResult[]): string {
	const breaks = results.map((result) => `${result.load.chats} chats, first limits crossed: ${result.breaks.map((each) => `${each.what} ${show(each.value)} at ${each.atS} s with ${each.liveTurns} live turns`).join("; ") || "none"}${result.stopped ? `. Stopped: ${result.stopped}` : ""}`);
	return `${table(["", ...results.map((result) => `${result.load.chats} chats`)], ROWS.map(([name, pick]) => [name, ...results.map((result) => show(pick(result)))]))}\n\n${breaks.join("\n")}`;
}

/** Workload fields in which two runs differ: such runs do not compare. */
export function workloadDifferences(before: BenchResult, after: BenchResult): string[] {
	return (Object.keys(before.load) as (keyof Workload)[]).filter((key) => before.load[key] !== after.load[key]);
}

export function compare(before: BenchResult, after: BenchResult): string {
	const different = workloadDifferences(before, after);
	const change = (from: number | null, to: number | null) => (from === null || to === null || from === 0 ? "-" : `${to >= from ? "+" : ""}${Math.round(((to - from) / from) * 100)} %`);
	const cut = [before, after].flatMap((result, index) => (result.stopped ? [`The ${index ? "second" : "first"} run was cut short (${result.stopped}): its counts are of what it got to.`] : []));
	const warnings = [
		...(different.length ? [`NOT COMPARABLE: the runs differ in ${different.join(", ")}.`] : []),
		...(Math.max(before.machine.load1.p50, after.machine.load1.p50) > 1.5 * Math.min(before.machine.load1.p50, after.machine.load1.p50) ? ["The machine load differed by more than half between the runs: times and CPU shares are not a fair comparison, counts and memory are."] : []),
		...cut,
	];
	return [...warnings, table(["", `before (${before.source})`, `after (${after.source})`, "change"], ROWS.map(([name, pick]) => [name, show(pick(before)), show(pick(after)), change(pick(before), pick(after))]))].join("\n");
}

/** Memory and CPU at `chats`, on a straight line through smaller runs. */
export function estimate(results: readonly BenchResult[], chats: number): { memoryMb: number; mainCpu: number; workerCpu: number } {
	const line = (pick: (result: BenchResult) => number) => {
		const points = results.map((result) => ({ x: result.load.chats, y: pick(result) }));
		const x = mean(points.map((point) => point.x));
		const y = mean(points.map((point) => point.y));
		const spreadX = points.reduce((sum, point) => sum + (point.x - x) ** 2, 0);
		const slope = spreadX === 0 ? y / x : points.reduce((sum, point) => sum + (point.x - x) * (point.y - y), 0) / spreadX;
		return Math.round(y + slope * (chats - x));
	};
	return { memoryMb: line((result) => result.memoryMb.peak), mainCpu: line((result) => result.cpu.mainPeak), workerCpu: line((result) => result.cpu.busiestWorkerPeak) };
}
