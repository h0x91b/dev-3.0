/**
 * Rules dev3 Agent gets when they matter instead of at the start of every chat: dev3 watches the agent's own calls and
 * never relies on it to look something up. A rule that forbids an action cannot wait for that action's result, so the
 * first such call of a chat does not run and answers with the rules; other rules are added to the result
 * (decisions/2026/12/28/rules-arrive-when-they-matter.md).
 * No state beside the chat: what was said is read from its own results, so a restart, a cleanup or a compaction cannot
 * make dev3 forget it or say it twice. The pi module is never imported here: only types, which the bundler erases.
 */
import type { ProtocolMode } from "../../shared/types/project";
import { harnessLaterRules, type HarnessLaterRule } from "../../shared/agent-skill-content";
import { shellCommands } from "./shell-commands";
import type { OpenAtStart } from "./start-checklist";
import type { ExtensionFactory } from "./turn";

export const RULES_EXTENSION = "dev3-rules-on-time";

/** What one call would do. `target`: which pull request or task it names, `own` when none. */
export interface RuleTrigger {
	rule: HarnessLaterRule;
	target: string;
}

type Entry = { id: string; type: string; message?: { role?: string; content?: unknown; toolName?: string; toolCallId?: string } };
type Block = { type?: string; text?: unknown; id?: unknown; name?: unknown; arguments?: unknown };
/** pi's session manager, as far as this file reads it. */
export interface RuleSession {
	getBranch(): readonly unknown[];
	buildSessionProjection(): { entries: readonly unknown[] };
}

/** Rules whose first call is held; the others come with the call's result. Only for a merge or a completion does it matter which one. */
const HELD: ReadonlySet<HarnessLaterRule> = new Set(["merge", "completion", "tasks"]);
const HEAD: Readonly<Record<HarnessLaterRule, string>> = {
	merge: "[dev3 rules: merging a pull request]",
	completion: "[dev3 rules: completing a task]",
	pr: "[dev3 rules: pull requests]",
	tasks: "[dev3 rules: other tasks]",
	message: "[dev3 rules: messages to other tasks]",
	notes: "[dev3 rules: notes]",
	artifact: "[dev3 rules: artifacts]",
	attention: "[dev3 rules: the user's attention]",
	issue: "[dev3 rules: a public issue about dev3]",
};
const RULES_HELD_NOTE = "Nothing in this call ran. dev3 holds the first one of this kind in a chat so that you read its rules before you act. If they allow it, make the same call again: it goes straight through. If they do not, leave it.";

/** A call held for its rules: the card shows it as not run, not as a failure. */
export const isRulesHold = (text: string): boolean => text.startsWith("[dev3 rules: ") && text.endsWith(RULES_HELD_NOTE);

/** Commands that only show or look for the words after them. */
const PRINTS: ReadonlySet<string> = new Set(["echo", "printf", "which", "type", "man", "grep", "rg"]);

/** The value of an option, as `--name value` or `--name=value`. */
function option(words: readonly string[], name: string): string | undefined {
	const at = words.findIndex((word) => word === name || word.startsWith(`${name}=`));
	return at < 0 ? undefined : words[at].includes("=") ? words[at].slice(name.length + 1) : words[at + 1];
}

const number = (words: readonly string[]): string => words.map((word) => /^(?:https?:\/\/\S+\/pull\/|#?(?=\d+$))(\d+)/.exec(word)?.[1]).find(Boolean) ?? "own";

/** Whether two words follow each other as the subcommand, options before and between them aside. */
function runs(words: readonly string[], first: string, second: string): readonly string[] | null {
	const at = words.findIndex((word, i) => word === first && words[i + 1] === second);
	return at < 0 || at > 4 ? null : words.slice(at + 2);
}

/** dev3 subcommands whose rules come with their first result, by the first word. */
const FIRST_USE: ReadonlyMap<string, HarnessLaterRule> = new Map([
	["message", "message"], ["note", "notes"], ["artifact-template", "artifact"], ["show-artifact", "artifact"], ["live", "artifact"],
	["attention", "attention"], ["notify", "attention"], ["show-image", "attention"], ["show-media", "attention"], ["ui", "attention"], ["vents", "issue"],
]);

/** The task a command names, unless it is the chat's own. */
function otherTask(words: readonly string[], own: readonly string[]): string | undefined {
	const named = option(words, "--task") ?? option(words, "--task-id") ?? (words.some((word) => word.startsWith("--tasks-from")) ? "many" : undefined);
	return named === undefined || own.some((id) => id === named || (named.length >= 8 && id.startsWith(named))) ? undefined : named;
}

function dev3Task(words: readonly string[], own: readonly string[]): RuleTrigger[] {
	if (runs(words, "task", "create") || runs(words, "task", "hibernate") || runs(words, "task", "wake")) return [{ rule: "tasks", target: "new" }];
	if (["spawn", "resume", "promote", "exit"].some((verb) => runs(words, "agent", verb))) return [{ rule: "tasks", target: "agent" }];
	const move = runs(words, "task", "move");
	const change = move ?? runs(words, "task", "update");
	if (!change) return [];
	const other = otherTask(words, own);
	if (other) return [{ rule: "tasks", target: other }];
	return move && /^(completed|cancelled)$/.test(option(move, "--status") ?? "") ? [{ rule: "completion", target: "own" }] : [];
}

function triggersOf(command: readonly string[], own: readonly string[]): RuleTrigger[] {
	const [program, ...words] = command;
	if (PRINTS.has(program)) return [];
	// `T gh pr merge 5` and `wix pr merge 5`: agents wrap gh in a shell function of their own that carries a token.
	if (/^(?:.*\/)?(?:gh|dev3)$/.test(words[0] ?? "")) return triggersOf([words[0].replace(/^.*\//, ""), ...words.slice(1)], own);
	// `$DEV3 task move …`: only the shell knows the program, its words are clear enough.
	const could = (name: string) => program === name || program.startsWith("$") || (name === "gh" && program !== "dev3" && words[0] === "pr");
	if (words.some((word) => word === "--help" || word === "-h" || word === "--dry-run")) return [];
	if (could("gh")) {
		const merge = runs(words, "pr", "merge");
		if (merge) return merge.includes("--disable-auto") ? [{ rule: "pr", target: "own" }] : [{ rule: "merge", target: number(merge) }];
		if (words[0] === "api") {
			const path = words.map((word) => /\bpulls\/([^/\s]+)\/merge\b/.exec(word)?.[1]).find(Boolean);
			const writes = /^(PUT|POST)$/i.test(option(words, "-X") ?? option(words, "--method") ?? words.map((word) => /^-X(\w+)$/.exec(word)?.[1]).find(Boolean) ?? "");
			if ((path && writes) || words.some((word) => /\b(enablePullRequestAutoMerge|mergePullRequest|enqueuePullRequest)\b/.test(word))) return [{ rule: "merge", target: path ?? "api" }];
			return [];
		}
		if (runs(words, "pr", "create")) return [{ rule: "pr", target: "own" }];
		if (runs(words, "issue", "create") && words.some((word) => /h0x91b\/dev-3\.0/.test(word))) return [{ rule: "issue", target: "own" }];
	}
	if (program === "cp" && words.some((word) => word.includes("DEV3_ARTIFACT_TEMPLATE_DIR"))) return [{ rule: "artifact", target: "own" }];
	if (could("dev3")) {
		const auto = runs(words, "pr", "auto-merge");
		if (auto) return [{ rule: auto.includes("--off") ? "pr" : "merge", target: option(auto, "--pr") ?? number(auto) }];
		const create = runs(words, "pr", "create");
		if (create) return [{ rule: "pr", target: "own" }, ...(create.includes("--auto-merge") ? [{ rule: "merge" as const, target: `new ${option(create, "--title") ?? ""}` }] : [])];
		if (runs(words, "pr", "watch")) return [{ rule: "pr", target: "own" }];
		const task = dev3Task(words, own);
		if (task.length) return task;
		const used = FIRST_USE.get(words[0]?.startsWith("--project") && !words[0].includes("=") ? words[2] : words[0]);
		if (used) return [{ rule: used, target: "own" }];
	}
	return [];
}

/** What a tool call would do that has rules of its own; empty for almost every call. `own`: the ids of the chat's task. */
export function ruleTriggers(tool: string, input: unknown, own: readonly string[] = []): RuleTrigger[] {
	const args = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
	// A GitHub MCP server's own tool, whatever prefix its server has.
	if (/(^|_)(merge_pull_request|enable_pull_request_auto_merge)$/.test(tool)) return [{ rule: "merge", target: String(args.pullNumber ?? args.pull_number ?? "api") }];
	if (tool !== "bash" || typeof args.command !== "string" || !/gh|dev3|DEV3|\$|\bpr\b/.test(args.command)) return [];
	return shellCommands(args.command).flatMap((command) => triggersOf(command, own));
}

const textBlocks = (content: unknown): string[] => (Array.isArray(content) ? (content as Block[]).flatMap((block) => (typeof block?.text === "string" ? [block.text] : [])) : []);
const callsOf = ({ message }: Entry): Block[] => (message?.role === "assistant" && Array.isArray(message.content) ? (message.content as Block[]).filter((block) => block?.type === "toolCall") : []);
/** With its line break: this file holds the heading alone, and reading it is not reading the rules. */
const says = (content: unknown, rule: HarnessLaterRule): boolean => textBlocks(content).some((text) => text.includes(`${HEAD[rule]}\n`));

/**
 * What the agent already read of a rule when it made this call: `here` while a result still holds the text,
 * and every target it was ever shown it for. Results of the same message do not count: it had not read them.
 */
function readBefore(session: RuleSession, rule: HarnessLaterRule, callId: string, own: readonly string[]): { here: boolean; targets: ReadonlySet<string> } {
	const branch = session.getBranch() as readonly Entry[];
	// Not stored yet while its message is being finished: then everything stored came before it.
	const made = branch.findIndex((entry) => entry.message?.role === "assistant" && callsOf(entry).some((block) => block.id === callId));
	const said = branch.slice(0, made < 0 ? branch.length : made).filter((entry) => entry.message?.role === "toolResult" && says(entry.message.content, rule));
	if (!said.length) return { here: false, targets: new Set() };
	const calls = new Map(branch.flatMap((entry) => callsOf(entry).map((block) => [String(block.id), block] as const)));
	const targets = said.flatMap((entry) => {
		const call = calls.get(String(entry.message?.toolCallId));
		return call ? ruleTriggers(String(call.name), call.arguments, own).filter((each) => each.rule === rule).map((each) => each.target) : [];
	});
	const ids = new Set(said.map((entry) => entry.id));
	const shown = session.buildSessionProjection().entries as readonly { sourceEntry: { id: string }; messages: readonly { content?: unknown }[] }[];
	return { here: shown.some((entry) => ids.has(entry.sourceEntry.id) && entry.messages.some((message) => says(message.content, rule))), targets: new Set(targets) };
}

/** The rules this call must be answered with instead of running. A rerun passes, also after a cleanup took the text. */
export function heldRules(chat: LaterRules, session: RuleSession, callId: string, tool: string, input: unknown): HarnessLaterRule[] {
	const held = ruleTriggers(tool, input, chat.own).filter((each) => HELD.has(each.rule) && !chat.given?.includes(each.rule));
	return [...new Set(held.map((each) => each.rule))].filter((rule) => {
		const { here, targets } = readBefore(session, rule, callId, chat.own);
		if (rule === "tasks") return !here && targets.size === 0;
		return !here && held.some((each) => each.rule === rule && !targets.has(each.target));
	});
}

/** How the rules of a chat reach it, from the host. */
export interface LaterRules {
	mode: ProtocolMode;
	artifactsOff?: true;
	/** The ids of the chat's own task: the full one and `seq:<N>`. */
	own: readonly string[];
	/** Rules the start text holds in full for this role. */
	given?: readonly HarnessLaterRule[];
	/** What the start asked for and the task still lacks (`start-checklist.ts`); absent for a chat that does not speak for its task. */
	open?: OpenAtStart;
}

export function rulesOnTimeExtension(chat: LaterRules, added: (chars: number) => void): ExtensionFactory {
	const rulesText = harnessLaterRules(chat.mode, chat.artifactsOff);
	const text = (rule: HarnessLaterRule) => `${HEAD[rule]}\n${rulesText[rule]}`;
	return (pi) => {
		/** Rules on their way with a result of the running message: a sibling call does not carry them again. */
		let sent = new Set<HarnessLaterRule>();
		pi.on("turn_start", () => void (sent = new Set()));
		pi.on("tool_call", (event, ctx) => {
			const rules = heldRules(chat, ctx.sessionManager, event.toolCallId, event.toolName, event.input);
			if (!rules.length) return undefined;
			for (const rule of rules) sent.add(rule);
			const reason = [...rules.map(text), RULES_HELD_NOTE].join("\n\n");
			added(reason.length);
			return { block: true, reason };
		});
		pi.on("tool_result", (event, ctx) => {
			// A script's own call: its result goes to the script, not to the agent.
			if (event.parentToolCallId) return undefined;
			const rules = [...new Set(ruleTriggers(event.toolName, event.input, chat.own).map((each) => each.rule))].filter((rule) => !sent.has(rule) && !chat.given?.includes(rule) && !says(event.content, rule) && !readBefore(ctx.sessionManager, rule, event.toolCallId, chat.own).here);
			if (!rules.length) return undefined;
			for (const rule of rules) sent.add(rule);
			const blocks = rules.map((rule) => ({ type: "text" as const, text: text(rule) }));
			added(blocks.reduce((sum, block) => sum + block.text.length, 0));
			return { content: [...event.content, ...blocks] };
		});
	};
}
