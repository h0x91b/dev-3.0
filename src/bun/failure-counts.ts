/**
 * dev3's own failures as daily counters: `~/.dev3.0/failure-counts/<day>.jsonl`, local only, never sent. Many processes
 * write at once, so a write is one appended line of increments and never a rewrite; a reader adds the lines up. The
 * app folds a day into one line per version once nobody writes to it any more. What a key may hold:
 * `src/shared/failure-counts.ts`.
 */
import { appendFileSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { BUILD_VERSION } from "../shared/build-info.generated";
import { resolveDev3Home } from "../shared/dev3-home";
import { type AddedText, cliKey, textKey, type ToolFailure, toolKey } from "../shared/failure-counts";
import type { VentAgentFamily } from "../shared/vents";

export const KEEP_DAYS = 90;
/** A long turn writes what it has at most this often; every turn's end writes the rest. */
const FLUSH_MS = 5 * 60_000;
const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;

/** A failure counts once: `[n]`. Text dev3 added: `[n, chars, how many equalled the one before]`. */
type Counts = number[];
export type DayCounts = Map<string, Map<string, Counts>>;

const countsDir = () => `${resolveDev3Home()}/failure-counts`;

export function dayOf(date: Date, daysBack = 0): string {
	const at = new Date(date.getFullYear(), date.getMonth(), date.getDate() - daysBack);
	return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
}

function addTo(into: Map<string, Counts>, key: string, counts: readonly number[]): void {
	const sum = into.get(key) ?? counts.map(() => 0);
	into.set(key, sum.map((each, index) => each + (counts[index] ?? 0)));
}

const pending = new Map<string, Counts>();
let flushedAt = Date.now();

function count(key: string, counts: readonly number[]): void {
	addTo(pending, key, counts);
	if (Date.now() - flushedAt > FLUSH_MS) flushFailureCounts();
}

export const countCliExit = (command: string, code: number, family: VentAgentFamily): void => count(cliKey(command, code, family), [1]);
export const countToolFailure = (tool: string, failure: ToolFailure): void => count(toolKey(tool, failure), [1]);
export const countAddedText = (kind: AddedText, chars: number, sameAsBefore: boolean): void => count(textKey(kind), [1, chars, sameAsBefore ? 1 : 0]);

/** Never throws: counting must not break what it counts. */
export function flushFailureCounts(now = new Date()): void {
	flushedAt = Date.now();
	if (pending.size === 0) return;
	try {
		const line = lineOf(BUILD_VERSION, pending);
		pending.clear();
		mkdirSync(countsDir(), { recursive: true });
		appendFileSync(`${countsDir()}/${dayOf(now)}.jsonl`, line);
	} catch {
		// A read-only home or a full disk loses these counts, nothing else.
	}
}

const lineOf = (version: string, counts: ReadonlyMap<string, Counts>) => `${JSON.stringify({ v: version, n: Object.fromEntries(counts) })}\n`;

function parseDay(text: string): DayCounts {
	const day: DayCounts = new Map();
	for (const line of text.split("\n")) {
		if (!line) continue;
		try {
			const { v, n } = JSON.parse(line) as { v: string; n: Record<string, Counts> };
			const counts = day.get(v) ?? new Map<string, Counts>();
			for (const [key, each] of Object.entries(n)) if (Array.isArray(each) && each.every(Number.isFinite)) addTo(counts, key, each);
			day.set(v, counts);
		} catch {
			// A line cut short by a crash or a full disk.
		}
	}
	return day;
}

/** One day by version, then by key; empty when nothing was counted. */
export function readFailureDay(day: string): DayCounts {
	try {
		return parseDay(readFileSync(`${countsDir()}/${day}.jsonl`, "utf8"));
	} catch {
		return new Map();
	}
}

/** Drops days past {@link KEEP_DAYS} and folds older ones; yesterday stays, a process may still be at midnight. */
export function tidyFailureDays(now = new Date()): void {
	const dir = countsDir();
	let files: string[];
	try {
		files = readdirSync(dir);
	} catch {
		return;
	}
	for (const file of files) {
		const day = DAY_FILE.exec(file)?.[1];
		if (!day || day >= dayOf(now, 1)) continue;
		const path = `${dir}/${file}`;
		if (day < dayOf(now, KEEP_DAYS)) {
			rmSync(path, { force: true });
			continue;
		}
		const text = readFileSync(path, "utf8");
		const folded = [...parseDay(text)].map(([version, counts]) => lineOf(version, counts)).join("");
		if (folded.length >= text.length) continue;
		// Two apps at once fold the same finished file to the same bytes.
		const draft = `${path}.tmp-${process.pid}`;
		writeFileSync(draft, folded);
		renameSync(draft, path);
	}
}
