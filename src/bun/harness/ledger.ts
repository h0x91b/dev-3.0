/**
 * `runs.jsonl`, dev3's append-only ledger beside pi's session file (design D2). A turn writes
 * a `run-start` before it runs and a `run-end` after, so a start with no end is a turn that
 * died with dev3. Readers skip lines they do not know, and a torn last line.
 */
import { appendFileSync, closeSync, existsSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import type { HarnessStopCause, HarnessTurnOutcome } from "./protocol";
import { compareVersions } from "./versions";

export const LEDGER_FILE = "runs.jsonl";

export interface LockOwner {
	pid: number;
	/** Random per dev3 process: a reused pid is not the same holder. */
	instance: string;
	runId: string;
	startedAt: string;
}

export type LedgerRecord =
	| {
			type: "run-start";
			runId: string;
			at: string;
			pid: number;
			instance: string;
			/** Written up front: a newer pi that dies mid-turn must still block an older one (W8). */
			piVersion?: string;
			/** The inbox messages this turn took (H4a-2): never sent again unless its run-end hands them back. */
			inbox?: string[];
	  }
	| {
			type: "run-end";
			runId: string;
			at: string;
			outcome: HarnessTurnOutcome;
			stopCause?: HarnessStopCause;
			error?: string;
			piVersion: string;
			sessionHeaderVersion?: number;
			/** False when the turn ended before pi had the prompt (refused, say): its inbox messages are queued again. */
			promptSent?: boolean;
	  }
	| { type: "lock-takeover"; at: string; previous: LockOwner; instance: string };

/** Whether the file ends mid-line: a crash tore its last append. */
function endsTorn(path: string): boolean {
	if (!existsSync(path)) return false;
	const size = statSync(path).size;
	if (size === 0) return false;
	const fd = openSync(path, "r");
	try {
		const last = Buffer.alloc(1);
		readSync(fd, last, 0, 1, size - 1);
		return last[0] !== 0x0a;
	} finally {
		closeSync(fd);
	}
}

export function appendLedger(dir: string, record: LedgerRecord): void {
	const path = join(dir, LEDGER_FILE);
	// After a torn line, start a fresh one, or this record would be glued to it and lost with it.
	const lead = endsTorn(path) ? "\n" : "";
	// One write per line with O_APPEND: two writers never interleave inside a line.
	appendFileSync(path, `${lead}${JSON.stringify(record)}\n`);
}

export function readLedger(dir: string): LedgerRecord[] {
	const path = join(dir, LEDGER_FILE);
	if (!existsSync(path)) return [];
	const records: LedgerRecord[] = [];
	for (const line of readFileSync(path, "utf8").split("\n")) {
		if (!line.trim()) continue;
		try {
			const record = JSON.parse(line) as LedgerRecord;
			if (record && typeof record.type === "string") records.push(record);
		} catch {
			// A torn line from a crash mid-append.
		}
	}
	return records;
}

/** The newest pi that ever started or ended a turn here; an older pi refuses to continue (W8). */
export function newestLedgerPiVersion(records: LedgerRecord[]): string | undefined {
	let newest: string | undefined;
	for (const record of records) {
		if ((record.type !== "run-end" && record.type !== "run-start") || !record.piVersion) continue;
		if (!newest || compareVersions(record.piVersion, newest) > 0) newest = record.piVersion;
	}
	return newest;
}

/** Turns that started and never ended: they died with the dev3 that ran them. */
/**
 * The newest run was stopped (the user's Stop, a teardown) or never reached pi: its queue waits for a
 * new reason to answer. A newest run with no end died with dev3, and what it left queued should go.
 */
export function lastRunHeld(records: LedgerRecord[]): boolean {
	let last: string | null = null;
	for (const record of records) if (record.type === "run-start") last = record.runId;
	if (!last) return false;
	const end = records.find((record): record is Extract<LedgerRecord, { type: "run-end" }> => record.type === "run-end" && record.runId === last);
	return Boolean(end && (end.outcome === "aborted" || end.promptSent === false));
}

export function unfinishedRuns(records: LedgerRecord[]): string[] {
	const open = new Set<string>();
	for (const record of records) {
		if (record.type === "run-start") open.add(record.runId);
		else if (record.type === "run-end") open.delete(record.runId);
	}
	return [...open];
}
