import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { INSTANCE_FLAG } from "../shared/cli-instance";

export interface ParsedArgs {
	flags: Record<string, string>;
	positional: string[];
	/**
	 * Every occurrence of each flag, in order — `flags` keeps only the last one.
	 * Used by `dev3 dev-server start --env A=1 --env B=2`.
	 *
	 * Optional because a hand-built `ParsedArgs` (every test fixture, and any
	 * caller that synthesises one) has nothing to repeat. `parseArgs` always
	 * fills it, so a command reading a repeatable flag must go through
	 * `parseArgs` rather than a literal, or it sees no repeats at all.
	 */
	repeated?: Record<string, string[]>;
	/**
	 * Everything after the first bare `--`, verbatim: literal arguments for the
	 * command's target (`dev3 dev-server start -- --own-db`). Undefined when
	 * there is no `--`; `[]` when `--` has nothing after it.
	 */
	passthrough?: string[];
}

/**
 * Pull the global `--instance` selector out of the raw argv before any command
 * parsing happens. It targets a whole invocation rather than one command, so it
 * must not reach per-command `rejectUnknownFlags` — and help routing must not
 * see it either. `value` is null when the flag is absent, "" when it was passed
 * without one (a usage error the caller reports).
 */
export function extractInstanceFlag(args: string[]): { rest: string[]; value: string | null } {
	const rest: string[] = [];
	let value: string | null = null;

	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === "--") {
			rest.push(...args.slice(i));
			break;
		}
		if (arg === INSTANCE_FLAG) {
			const next = args[i + 1];
			if (next !== undefined && !next.startsWith("--")) {
				value = next;
				i++;
			} else {
				value = "";
			}
			continue;
		}
		if (arg.startsWith(`${INSTANCE_FLAG}=`)) {
			value = arg.slice(INSTANCE_FLAG.length + 1);
			continue;
		}
		rest.push(arg);
	}

	return { rest, value };
}

/**
 * Flags that never take a value, whatever the command: the word after one is a
 * positional. Leave out any flag with an optional value (`--window [name]`).
 */
const SWITCHES: ReadonlySet<string> = new Set([
	"all", "all-statuses", "allow-agent-latest", "as-main", "below", "brief", "capture-only", "check", "clear", "clear-env",
	"close-source", "codex-stop-hook", "compact", "data", "desktop", "disable", "disabled", "draft", "dry-run", "effective",
	"enable", "follow", "force", "force-unmerged", "full", "gzip-diffs", "h", "handoff", "help", "history", "init", "json",
	"latest", "list", "local", "main", "new", "no-branch", "no-default", "no-detach", "no-epic", "no-git-workflow",
	"no-limits", "no-space", "no-start", "no-start-after", "no-tunnel", "notes", "now", "off", "open", "print-role",
	"processes", "prune-orphans", "raw", "remove-cursor", "resume", "run", "scratch", "shell", "stdout", "supervise",
	"take-over", "thinking", "this-project", "tolerate-app-offline", "unhandled", "unresolved", "verbatim", "wait",
	"worktree", "worktrees",
]);

/** Commands where a switch of that name does take a value. */
const VALUED_SWITCHES: Readonly<Record<string, readonly string[]>> = {
	"sender inbox": ["wait"],
	"task watch": ["clear"],
};

/** `command` is the command and subcommand the arguments belong to, e.g. "sender inbox". */
export function parseArgs(args: string[], command = ""): ParsedArgs {
	const valued = VALUED_SWITCHES[command] ?? [];
	const flags: Record<string, string> = {};
	const repeated: Record<string, string[]> = {};
	const positional: string[] = [];

	const record = (key: string, value: string): void => {
		flags[key] = value;
		(repeated[key] ??= []).push(value);
	};

	let passthrough: string[] | undefined;

	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === "--") {
			passthrough = args.slice(i + 1);
			break;
		}
		if (arg.startsWith("--")) {
			const eqIdx = arg.indexOf("=");
			if (eqIdx !== -1) {
				record(arg.slice(2, eqIdx), arg.slice(eqIdx + 1));
			} else {
				const key = arg.slice(2);
				const next = args[i + 1];
				const isSwitch = SWITCHES.has(key) && !valued.includes(key);
				if (!isSwitch && next !== undefined && !next.startsWith("--")) {
					record(key, next);
					i++;
				} else {
					record(key, "true");
				}
			}
		} else {
			positional.push(arg);
		}
	}

	return { flags, positional, repeated, ...(passthrough ? { passthrough } : {}) };
}

/**
 * Resolve @file references in flag values and positional args.
 * - Values starting with "@" are treated as file paths; the file content replaces the value.
 * - "@@" at the start is an escape: "@@foo" becomes literal "@foo".
 * - Boolean flags (value === "true") are never resolved.
 * - `passthrough` is carried over untouched.
 * - Throws with a descriptive message if a referenced file cannot be read.
 */
export function resolveFileArgs(args: ParsedArgs): ParsedArgs {
	return {
		flags: Object.fromEntries(
			Object.entries(args.flags).map(([key, value]) => [key, resolveValue(value)]),
		),
		positional: args.positional.map(resolveValue),
		repeated: Object.fromEntries(
			Object.entries(args.repeated ?? {}).map(([key, values]) => [key, values.map(resolveValue)]),
		),
		// Literal arguments for the target command: an `@file` here is not ours to read.
		...(args.passthrough ? { passthrough: args.passthrough } : {}),
	};
}

export function resolveValue(value: string): string {
	if (value === "true") return value;
	if (value.startsWith("@@")) return value.slice(1);
	if (!value.startsWith("@")) return value;

	const filePath = resolve(value.slice(1));
	try {
		return readFileSync(filePath, "utf-8");
	} catch (err) {
		const code = (err as NodeJS.ErrnoException).code;
		if (code === "ENOENT") {
			throw new Error(`File not found: ${filePath} (from "${value}")`);
		}
		if (code === "EISDIR") {
			throw new Error(`Path is a directory, not a file: ${filePath} (from "${value}")`);
		}
		throw new Error(`Cannot read file ${filePath}: ${(err as Error).message}`);
	}
}
