/**
 * `runs.jsonl`, dev3's append-only ledger beside pi's session file (design D2). A turn writes
 * a `run-start` before it runs and a `run-end` after, so a start with no end is a turn that
 * died with dev3. Readers skip lines they do not know, and a torn last line.
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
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
	| { type: "run-start"; runId: string; at: string; pid: number; instance: string }
	| {
			type: "run-end";
			runId: string;
			at: string;
			outcome: HarnessTurnOutcome;
			stopCause?: HarnessStopCause;
			error?: string;
			piVersion: string;
			sessionHeaderVersion?: number;
	  }
	| { type: "lock-takeover"; at: string; previous: LockOwner; instance: string };

export function appendLedger(dir: string, record: LedgerRecord): void {
	// One write per line with O_APPEND: two writers never interleave inside a line.
	appendFileSync(join(dir, LEDGER_FILE), `${JSON.stringify(record)}\n`);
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

/** The newest pi that ever ended a turn here; an older pi refuses to continue (W8). */
export function newestLedgerPiVersion(records: LedgerRecord[]): string | undefined {
	let newest: string | undefined;
	for (const record of records) {
		if (record.type !== "run-end" || !record.piVersion) continue;
		if (!newest || compareVersions(record.piVersion, newest) > 0) newest = record.piVersion;
	}
	return newest;
}

/** Turns that started and never ended: they died with the dev3 that ran them. */
export function unfinishedRuns(records: LedgerRecord[]): string[] {
	const open = new Set<string>();
	for (const record of records) {
		if (record.type === "run-start") open.add(record.runId);
		else if (record.type === "run-end") open.delete(record.runId);
	}
	return [...open];
}
