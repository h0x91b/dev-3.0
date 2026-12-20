import type { HarnessToolResult } from "../../shared/harness-conversation";

/**
 * What a finished call came to, in a few words on its row (parity slice 7): "184 lines", "3 matches", "exit 1".
 * Counted from what pi's own tools print (`pi-coding-agent/dist/core/tools`), never guessed for a tool it does not know.
 */
export type ToolCount =
	| { kind: "count"; unit: "lines" | "matches" | "files" | "entries"; count: number; capped?: true }
	| { kind: "linesOf"; shown: number; total: number }
	| { kind: "none"; unit: "matches" | "files" | "entries" }
	| { kind: "exit"; code: number };

/** pi's notice after a tool's output (`[Showing lines 1-2000 of 5432. Use offset=2001 to continue.]`). */
const NOTICE = /\n\n\[([^\n]*)\]$/;
const SHOWING = /^Showing lines (\d+)-(\d+) of (\d+)\b/;
const MORE_LINES = /^(\d+) more lines in file\b/;
const LIMIT_REACHED = /\b(?:matches|results|entries) limit reached\b/;
/** A grep match line (`path:12: text`); context lines read `path-12- text`. */
const GREP_MATCH = /^.+?:\d+: /;
/** A search command whose every output line is one match: no counts, file lists, context or pipes to change that. */
const GREP_COMMAND = /^\s*(?:rg|grep|egrep|ag|git\s+grep)\s/;
const GREP_RESHAPED = /[|;&>`$]|\s-[a-zA-Z]*[clLABCov]|\s--(?:count|files|files-with-matches|files-without-match|context|after-context|before-context|heading|json|only-matching|stats)\b/;
/** Quoted arguments, a search pattern above all, are left out before looking for pipes and flags. */
const QUOTED = /'[^']*'|"(?:[^"\\]|\\.)*"/g;

const str = (value: unknown): string => (typeof value === "string" ? value : "");

/** Lines as the host counts them for `HarnessToolResult.lines`: a trailing newline ends the last line. */
function lineCount(text: string): number {
	return text === "" ? 0 : text.replace(/\n$/, "").split("\n").length;
}

/** The output with pi's trailing notice taken off, the notice, and the whole text's line count. */
function parts(result: HarnessToolResult): { body: string; notice: string; total: number } {
	const match = NOTICE.exec(result.text);
	return { body: match ? result.text.slice(0, match.index) : result.text, notice: match?.[1] ?? "", total: result.lines ?? lineCount(result.text) };
}

/** Lines of output that are not pi's notice, for a clipped text too (its tail and so its notice survive the clip). */
function bodyLines(result: HarnessToolResult): number {
	const { notice, total } = parts(result);
	return notice ? Math.max(0, total - 2) : total;
}

function countedLines(result: HarnessToolResult, unit: "files" | "entries", none: string): ToolCount {
	if (result.text.trim() === none) return { kind: "none", unit };
	const { notice } = parts(result);
	return { kind: "count", unit, count: bodyLines(result), ...(LIMIT_REACHED.test(notice) ? { capped: true as const } : {}) };
}

export function toolCount(name: string, args: Record<string, unknown>, result: HarnessToolResult | undefined): ToolCount | null {
	if (!result || result.notRun) return null;
	if (result.isError) return name === "bash" && result.exitCode !== undefined && result.exitCode !== 0 ? { kind: "exit", code: result.exitCode } : null;
	if (name === "read") {
		if (/^\[image\b|^Read image file\b/.test(result.text)) return null;
		const { notice } = parts(result);
		const showing = SHOWING.exec(notice);
		if (showing) return { kind: "linesOf", shown: Number(showing[2]) - Number(showing[1]) + 1, total: Number(showing[3]) };
		const more = MORE_LINES.exec(notice);
		const shown = bodyLines(result);
		if (more) return { kind: "linesOf", shown, total: shown + Number(more[1]) };
		return { kind: "count", unit: "lines", count: shown };
	}
	if (name === "grep") {
		if (result.text.trim() === "No matches found") return { kind: "none", unit: "matches" };
		const { body, notice } = parts(result);
		// A clipped result counted from its visible part would undercount; with context lines in it, so would the total.
		const count = result.lines === undefined ? body.split("\n").filter((line) => GREP_MATCH.test(line)).length : args.context ? null : bodyLines(result);
		return count === null ? null : { kind: "count", unit: "matches", count, ...(LIMIT_REACHED.test(notice) ? { capped: true as const } : {}) };
	}
	if (name === "find") return countedLines(result, "files", "No files found matching pattern");
	if (name === "ls") return countedLines(result, "entries", "(empty directory)");
	if (name === "bash") {
		const command = str(args.command);
		if (!GREP_COMMAND.test(command) || GREP_RESHAPED.test(command.replace(QUOTED, "''")) || command.includes("\n")) return null;
		// Counted the way a clipped result is, so a result does not change its count when it grows past the clip.
		const count = result.text.trim() === "(no output)" ? 0 : bodyLines(result);
		return count ? { kind: "count", unit: "matches", count } : { kind: "none", unit: "matches" };
	}
	return null;
}

/** A call's duration in the locale's narrow units: "0.1s", "6.2s", "21s", "1m 12s", "1h 5m"; `whole` rounds to seconds, at least one. */
export function formatDuration(durationMs: number, locale: string, { whole = false }: { whole?: boolean } = {}): string {
	const seconds = durationMs / 1000;
	const unit = (value: number, name: "second" | "minute" | "hour", digits = 0) =>
		new Intl.NumberFormat(locale, { style: "unit", unit: name, unitDisplay: "narrow", maximumFractionDigits: digits }).format(value);
	if (seconds < 59.5) {
		if (whole) return unit(Math.max(1, Math.round(seconds)), "second");
		return seconds < 9.95 ? unit(Math.max(0.1, Math.round(seconds * 10) / 10), "second", 1) : unit(Math.round(seconds), "second");
	}
	const total = Math.round(seconds);
	const pair = (big: number, bigUnit: "minute" | "hour", small: number, smallUnit: "second" | "minute") => (small ? `${unit(big, bigUnit)} ${unit(small, smallUnit)}` : unit(big, bigUnit));
	if (total < 3600) return pair(Math.floor(total / 60), "minute", total % 60, "second");
	const minutes = Math.round(total / 60);
	return pair(Math.floor(minutes / 60), "hour", minutes % 60, "minute");
}

/** The calls a later call redid: the same command, the same file changed or read. Unknown tools compare all their args. */
export function retryKey(name: string, args: Record<string, unknown>): string {
	if (name === "bash") return `bash:${str(args.command).trim()}`;
	if (name === "edit" || name === "write") return `change:${str(args.path)}`;
	if (name === "read") return `read:${str(args.path)}`;
	return `${name}:${JSON.stringify(args)}`;
}

export interface CallOutcome {
	id: string;
	name: string;
	args: Record<string, unknown>;
	/** `undefined` while it has no result; a held call (`notRun`) neither fails nor fixes. */
	result?: HarnessToolResult;
}

/**
 * Failed calls a later call of the same turn redid and that worked: the step says "then fixed". `null` in the
 * list ends a turn (a user message): a retry never reaches back past the user's word.
 */
export function fixedCalls(calls: Iterable<CallOutcome | null>): ReadonlySet<string> {
	const fixed = new Set<string>();
	let open = new Map<string, string[]>();
	for (const call of calls) {
		if (call === null) {
			open = new Map();
			continue;
		}
		if (!call.result || call.result.notRun) continue;
		const key = retryKey(call.name, call.args);
		if (call.result.isError) open.set(key, [...(open.get(key) ?? []), call.id]);
		else {
			for (const id of open.get(key) ?? []) fixed.add(id);
			open.delete(key);
		}
	}
	return fixed;
}
