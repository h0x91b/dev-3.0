import type { HarnessToolResult } from "../../shared/harness-conversation";
import { START_JOB_TOOL, SUBAGENT_TOOL } from "../../shared/harness-conversation";
import { diffStat, type ToolState, toolSummary } from "./HarnessBlocks";

/** What a call did, for a step's icon and for the words of "Read 3 files, searched twice". */
export type CallKind = "edit" | "test" | "check" | "subagent" | "background" | "git" | "search" | "read" | "command" | "job" | "other";

export interface CallFacts {
	name: string;
	args: Record<string, unknown>;
	result?: HarnessToolResult;
	state: ToolState;
}

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const QUOTED = /'[^']*'|"(?:[^"\\]|\\.)*"/g;
/** What sets a command up says nothing of what it did. */
const SETUP = /^(?:cd|export|set|source|\.|echo|sleep|true|pwd|mkdir)\b/;
const TESTS = /^(?:(?:bunx|npx|pnpm|uv run)\s+)?(?:vitest|jest|pytest|playwright test)\b|^(?:bun|npm|pnpm|yarn)\s+(?:run\s+)?test\b|^(?:cargo|go)\s+test\b/;
const CHECKS = /^(?:(?:bunx|npx|pnpm|uv run)\s+)?(?:tsc|eslint|biome|ruff|mypy)\b|^(?:bun|npm|pnpm|yarn)\s+run\s+(?:lint|typecheck|type-check)\b/;

function segmentKind(segment: string): CallKind {
	if (TESTS.test(segment)) return "test";
	if (CHECKS.test(segment)) return "check";
	if (/^(?:git\s+grep|rg|grep|egrep|find|fd)\b/.test(segment)) return "search";
	if (/^git\b/.test(segment)) return "git";
	return "command";
}

/** A shell command's kind, named only when every part of it is of that kind; anything else is "a command". */
function bashKind(command: string): CallKind {
	if (command.includes("<<")) return "command";
	const kinds = new Set(
		command
			.replace(QUOTED, "''")
			.split(/&&|\|\||;|\n/)
			// What a part is piped into only reshapes its output.
			.map((part) => part.split("|")[0].trim().replace(/^(?:\w+=\S*\s+)+/, ""))
			.filter((part) => part && !SETUP.test(part))
			.map(segmentKind),
	);
	return kinds.size === 1 ? [...kinds][0] : "command";
}

export function callKind({ name, args, result }: Pick<CallFacts, "name" | "args" | "result">): CallKind {
	if (name === SUBAGENT_TOOL) return "subagent";
	if (name === START_JOB_TOOL) return "job";
	if (name === "edit" || name === "write") return "edit";
	if (name === "read") return "read";
	if (name === "grep" || name === "find" || name === "ls") return "search";
	if (name !== "bash") return "other";
	return (result ? result.background : args.background) === true ? "background" : bashKind(str(args.command));
}

/** The kind that names a step of several calls: what changed something first, plain reading last. */
const RANK: readonly CallKind[] = ["job", "edit", "test", "check", "subagent", "background", "git", "command", "other", "search", "read"];
export const leadKind = (calls: readonly CallFacts[]): CallKind | null => RANK.find((kind) => calls.some((call) => callKind(call) === kind)) ?? null;

/**
 * A call with a line of its own under its step: it failed, was held back, waits or was cut short, changes a file, goes
 * on in the background, or is a subagent's. Any other running call shows on the step's line: a line of its own would
 * have to go when it ends.
 */
export function staysInSight(call: CallFacts): boolean {
	const kind = callKind(call);
	return (call.state !== "done" && call.state !== "running") || kind === "edit" || kind === "background" || kind === "subagent";
}

/** The first sentence of a thought as plain text; null while it is still being written, or when there is none. */
export function firstSentence(text: string, writing = false): string | null {
	// Its Markdown marks are not words: a provider's title comes as "**Checking the tests**".
	const start = text.trimStart().slice(0, 600).replace(/^#+\s+/, "").replace(/(\*\*|__)(.+?)\1/g, "$2");
	const line = /^[^\n]*/.exec(start)?.[0] ?? "";
	const ended = line.length < start.length || !writing;
	// Four characters at least: "1." opens a list, it is no sentence. While it is written, only a blank proves the end.
	const sentence = (ended ? /^.{3,}?[.!?:…](?=\s|$)/ : /^.{3,}?[.!?:…](?=\s)/).exec(line)?.[0];
	return sentence ?? (ended && line.trim() ? line.trim() : null);
}

const baseName = (path: string): string => path.replace(/\/+$/, "").split("/").pop() || path;

/** What a call was about, in a word or two: the file, the pattern, or the command without what set it up. */
export function callTarget({ name, args, result }: Pick<CallFacts, "name" | "args" | "result">): string {
	if (str(args.path) && (name === "read" || name === "edit" || name === "write")) return baseName(toolSummary(name, args));
	if ((name === "grep" || name === "find") && str(args.pattern)) return toolSummary(name, { pattern: args.pattern });
	if (name === "ls") return toolSummary(name, args);
	if (name === START_JOB_TOOL && str(args.words)) return str(args.words);
	if (name !== "bash") return name;
	if (callKind({ name, args, result }) === "background") return toolSummary(name, args, result);
	const parts = str(args.command).trim().split(/\s*(?:&&|\|\||;|\n)\s*/);
	return toolSummary("bash", { command: parts.find((part) => part && !SETUP.test(part) && !/^\w+=\S*$/.test(part)) ?? parts[0] });
}

export interface ChangeStat {
	added: number;
	removed: number;
	partial: boolean;
}

const stats = new WeakMap<object, ChangeStat>();
/** Lines a change added and removed; kept, since a running turn asks again on every push. */
export function changeStat({ name, args, result }: Pick<CallFacts, "name" | "args" | "result">): ChangeStat | null {
	const key = name === "edit" ? result : args;
	if (!key) return null;
	const known = stats.get(key);
	if (known) return known;
	const patch = name === "edit" ? result?.patch : name === "write" ? str(args.content).replace(/\n$/, "").split("\n").map((line) => `+${line}`).join("\n") : undefined;
	if (!patch) return null;
	const stat = diffStat(patch);
	stats.set(key, stat);
	return stat;
}

export interface Tally {
	/** Distinct files for reads and changes, calls for the rest. */
	kind: Exclude<CallKind, "background">;
	count: number;
}

/** What several calls did, counted; `tool` names the only other tool used, when there is just one. */
export function tally(calls: readonly CallFacts[]): { counts: Tally[]; tool: string | null } {
	const files = { edit: new Set<string>(), read: new Set<string>() };
	const counts = new Map<Tally["kind"], number>();
	const others = new Set<string>();
	for (const call of calls) {
		const kind = callKind(call);
		if (kind === "edit" || kind === "read") files[kind].add(str(call.args.path));
		else {
			const said = kind === "background" ? "command" : kind;
			counts.set(said, (counts.get(said) ?? 0) + 1);
			if (kind === "other") others.add(call.name);
		}
	}
	if (files.edit.size) counts.set("edit", files.edit.size);
	if (files.read.size) counts.set("read", files.read.size);
	const order: Tally["kind"][] = ["job", "edit", "read", "search", "test", "check", "git", "command", "subagent", "other"];
	return { counts: order.flatMap((kind) => (counts.has(kind) ? [{ kind, count: counts.get(kind) as number }] : [])), tool: others.size === 1 ? [...others][0] : null };
}
