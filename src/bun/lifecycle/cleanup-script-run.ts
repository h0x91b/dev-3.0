import { chmodSync, unlinkSync, writeFileSync } from "node:fs";
import { open, readFile } from "node:fs/promises";
import { launchDialect } from "../../shared/platform-launch";
import type { CliToastMessageKey } from "../../shared/types";
import { dev3TaskTempPath } from "../temp-paths";

/** Files of one cleanup run: the user's script, its wrapper, and what the wrapper records. */
export interface CleanupScriptFiles {
	wrapper: string;
	body: string;
	status: string;
	log: string;
}

export type CleanupOutcome =
	| { kind: "ok" }
	| { kind: "failed"; exitCode: number }
	| { kind: "unfinished"; reason: CleanupUnfinishedReason; detail?: string };

export type CleanupUnfinishedReason = "timed-out" | "session-gone" | "no-status" | "could-not-start";

export const CLEANUP_SCRIPT_HARD_TIMEOUT_MS = 10 * 60_000;
const TIMEOUT_MINUTES = Math.round(CLEANUP_SCRIPT_HARD_TIMEOUT_MS / 60_000);

const TAIL_LINES = 20;
const TAIL_CHARS = 2000;
// CSI sequences and OSC sequences (titles etc.), as a script's own output carries them.
const ANSI_PATTERN = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;

export function cleanupScriptFiles(taskId: string): CleanupScriptFiles {
	const ext = launchDialect().scriptExtension;
	return {
		wrapper: dev3TaskTempPath(taskId, `cleanup${ext}`),
		body: dev3TaskTempPath(taskId, `cleanup-body${ext}`),
		status: dev3TaskTempPath(taskId, "cleanup-status"),
		log: dev3TaskTempPath(taskId, "cleanup-log"),
	};
}

/**
 * POSIX only: the tmux client exits 0 whatever the script did, so the wrapper records
 * the script's status and output to a file, not `| tee` (a leftover child would stall teardown),
 * so the script has no TTY. The `if` form survives errexit; `set +e` would alter inherited SHELLOPTS.
 */
export function buildCleanupWrapper(files: CleanupScriptFiles, runBody: string): string {
	const dialect = launchDialect();
	const rc = "__DEV3_CLEANUP_RC";
	return `${[
		...dialect.header(),
		"{",
		`if ${runBody}; then ${rc}=0; else ${rc}=$?; fi`,
		dialect.writeExitCodeFile(rc, files.status),
		`} > ${dialect.quote(files.log)} 2>&1`,
	].join("\n")}\n`;
}

/** Empty and owner-only before the wrapper's `>` redirect truncates them: a truncate keeps the mode. */
export function createPrivateRunOutputFiles(files: CleanupScriptFiles): void {
	for (const path of [files.status, files.log]) {
		writeFileSync(path, "", { mode: 0o600 });
		chmodSync(path, 0o600);
	}
}

export function removeCleanupRunFiles(files: CleanupScriptFiles, only: Array<keyof CleanupScriptFiles> = ["wrapper", "body", "status", "log"]): void {
	for (const key of only) {
		try {
			unlinkSync(files[key]);
		} catch {
			// Already gone, or never written.
		}
	}
}

/** The script's own exit code, or null when the wrapper never recorded one. */
export async function readCleanupExitCode(files: CleanupScriptFiles): Promise<number | null> {
	try {
		const text = (await readFile(files.status, "utf8")).trim();
		return /^\d+$/.test(text) ? Number(text) : null;
	} catch {
		return null;
	}
}

/** Only this much of the log's end is read, however large the script made it. */
export const CLEANUP_LOG_READ_BYTES = 16 * 1024;

export const CLEANUP_LOG_TOO_LONG = "(the last output line is too long to show)";

/** Any script run's log: the tmux cleanup run's or a headless run's ({@link CleanupScriptFiles} or `HeadlessScriptFiles`). */
export async function readCleanupLogTail(files: { log: string }): Promise<string> {
	try {
		const handle = await open(files.log, "r");
		try {
			const { size } = await handle.stat();
			const start = Math.max(0, size - CLEANUP_LOG_READ_BYTES);
			const buffer = Buffer.alloc(size - start);
			const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
			// Redacted before the cut: a line cut through a key name would leak its value.
			let text = redactSecrets(buffer.subarray(0, bytesRead).toString("utf8").replace(ANSI_PATTERN, "").replace(/\r/g, ""));
			// A read that began mid-file starts on a cut line, which can hold the unmasked
			// tail of a credential whose key fell before the read: always drop it.
			if (start > 0) text = text.includes("\n") ? text.slice(text.indexOf("\n") + 1) : "";
			const tail = text.split("\n").filter((line) => line.trim() !== "").slice(-TAIL_LINES).join("\n");
			if (start > 0 && tail === "") return CLEANUP_LOG_TOO_LONG;
			return tail.length > TAIL_CHARS ? tail.slice(-TAIL_CHARS) : tail;
		} finally {
			await handle.close();
		}
	} catch {
		return "";
	}
}

const UNFINISHED_KEYS = {
	"timed-out": ["kanban.cleanupTimedOut", "kanban.cleanupTimedOutDeleted"],
	"session-gone": ["kanban.cleanupSessionGone", "kanban.cleanupSessionGoneDeleted"],
	"no-status": ["kanban.cleanupNoStatus", "kanban.cleanupNoStatusDeleted"],
	"could-not-start": ["kanban.cleanupCouldNotStart", "kanban.cleanupCouldNotStartDeleted"],
} as const satisfies Record<CleanupUnfinishedReason, readonly [CliToastMessageKey, CliToastMessageKey]>;

const UNFINISHED_TEXT: Record<CleanupUnfinishedReason, string> = {
	"timed-out": `it ran past the ${TIMEOUT_MINUTES} minute limit and was stopped`,
	"session-gone": "its tmux session disappeared",
	"no-status": "no exit status was recorded",
	"could-not-start": "it could not be started",
};

const unfinishedText = (outcome: Extract<CleanupOutcome, { kind: "unfinished" }>): string =>
	outcome.detail ? `${UNFINISHED_TEXT[outcome.reason]} (${outcome.detail})` : UNFINISHED_TEXT[outcome.reason];

/** `hasNote`: a deleted task has nothing to hold the note, so the toast must not point at one. */
export function cleanupToastContent(
	outcome: Exclude<CleanupOutcome, { kind: "ok" }>,
	hasNote: boolean,
): { message: string; messageKey: CliToastMessageKey; messageParams?: Record<string, number> } {
	const tail = hasNote ? " — see the task's notes." : ".";
	if (outcome.kind === "failed") {
		return {
			message: `Cleanup script failed (exit ${outcome.exitCode}). Leftovers may remain${tail}`,
			messageKey: hasNote ? "kanban.cleanupFailed" : "kanban.cleanupFailedDeleted",
			messageParams: { code: outcome.exitCode },
		};
	}
	return {
		message: `Cleanup script did not finish: ${unfinishedText(outcome)}. Leftovers may remain${tail}`,
		messageKey: UNFINISHED_KEYS[outcome.reason][hasNote ? 0 : 1],
		...(outcome.reason === "timed-out" ? { messageParams: { minutes: TIMEOUT_MINUTES } } : {}),
	};
}

const SECRET_NAME = "(?:TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE_KEY|ACCESS_KEY|CREDENTIAL)";
const VALUE = `"(?:[^"\\\\\\n]|\\\\.)*"|'(?:[^'\\\\\\n]|\\\\.)*'|\\S+`;
const SECRET_PATTERNS: Array<[RegExp, string | ((...match: string[]) => string)]> = [
	// NAME=value, any case, bare or quoted.
	[new RegExp(`\\b([A-Za-z0-9_]*${SECRET_NAME}[A-Za-z0-9_]*)[ \\t]*=[ \\t]*(?:${VALUE})`, "gi"), "$1=[redacted]"],
	// "key": "value" and 'key': 'value' as JSON or a dict dump prints them.
	[new RegExp(`(["'])([A-Za-z0-9_.-]*${SECRET_NAME}[A-Za-z0-9_.-]*)\\1[ \\t]*:[ \\t]*(?:"(?:[^"\\\\\\n]|\\\\.)*"|'(?:[^'\\\\\\n]|\\\\.)*'|[^\\s,}\\]]+)`, "gi"), `$1$2$1: [redacted]`],
	// X-Api-Key: abc — a quoted value whole, a bare one to the end of the line.
	[
		new RegExp(`\\b(X-[A-Za-z0-9-]*(?:Api-?Key|Token|Secret|Password|Auth)[A-Za-z0-9-]*)(["']?)[ \\t]*:[ \\t]*(?:("|')(?:(?!\\3)[^\\\\\\n]|\\\\.)*\\3|[^\\n]*)`, "gi"),
		(_all, name, nameQuote, valueQuote) => `${name}${nameQuote}: ${valueQuote ?? ""}[redacted]${valueQuote ?? ""}`,
	],
	// Authorization: Bearer abc, Digest username="u", response="x": the rest of the line is the credential.
	[
		/\b((?:Proxy-)?Authorization)(["']?)[ \t]*:[ \t]*(["']?)(?:(Bearer|Basic|Digest|Token)[ \t]+)?[^\n]*/gi,
		(all, name, nameQuote, valueQuote, scheme) =>
			`${name}${nameQuote}: ${valueQuote}${scheme ? `${scheme} ` : ""}[redacted]${valueQuote && all.endsWith(valueQuote) ? valueQuote : ""}`,
	],
	// KEY: value only for an UPPER_SNAKE key; lowercase prose like "invalid token: expired" stays.
	[new RegExp(`\\b([A-Z0-9_]*${SECRET_NAME}[A-Z0-9_]*)[ \\t]*:[ \\t]*(?:${VALUE})`, "g"), "$1: [redacted]"],
];

/** Runs on the log's bounded read (16 KiB), so the cost is bounded too. */
export function redactSecrets(text: string): string {
	return SECRET_PATTERNS.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement as string), text);
}

/** `logPath`: a headless run's log, which outlives the run; the tmux run's is temporary and goes unnamed. */
export function cleanupNoteContent(outcome: Exclude<CleanupOutcome, { kind: "ok" }>, logTail: string, logPath?: string): string {
	return [
		outcome.kind === "failed"
			? `Cleanup script failed with exit code ${outcome.exitCode}.`
			: `Cleanup script did not finish: ${unfinishedText(outcome)}.`,
		"What it should have removed (containers, databases, caches) may still be there.",
		"Last output:",
		"```",
		logTail.replaceAll("```", "'''") || "(no output)",
		"```",
		...(logPath ? [`Full output: ${logPath}`] : []),
	].join("\n");
}
