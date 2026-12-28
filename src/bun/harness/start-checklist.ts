/**
 * Tells the agent once that its task still has no branch name, title or overview of its own. The rule stands in the
 * start text, a long first turn buries it, and nothing else ever looked. It comes with a result while the agent works,
 * never after its answer. The pi module is never imported here: only types, which the bundler erases.
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { shellCommands } from "./shell-commands";
import type { ExtensionFactory } from "./turn";

export const CHECKLIST_EXTENSION = "dev3-start-checklist";
/** By then the agent has looked around enough to know what the task is. */
const RESULTS_BEFORE = 10;
const HEAD = "[dev3] Not set yet for this task:";

/** What the task had no value for when the turn began. */
export interface OpenAtStart {
	branch?: true;
	title?: true;
	overview?: true;
}

type Block = { type?: string; text?: unknown; name?: unknown; arguments?: { command?: unknown } };
type Entry = { message?: { role?: string; content?: unknown } };

/** Whether the folder still stands on the branch dev3 made up. */
function onMadeUpBranch(cwd: string): boolean {
	try {
		let git = join(cwd, ".git");
		try {
			git = resolve(cwd, readFileSync(git, "utf8").replace(/^gitdir:\s*/, "").trim());
		} catch {
			// A plain clone: `.git` is the folder itself.
		}
		return readFileSync(join(git, "HEAD"), "utf8").startsWith("ref: refs/heads/dev3/task-");
	} catch {
		return false;
	}
}

/** The line to add to a result now, or null: too early, said before, or nothing is open. */
export function checklistLine(branch: readonly unknown[], open: OpenAtStart, cwd: string): string | null {
	const blocks = (branch as readonly Entry[]).flatMap(({ message }) => (Array.isArray(message?.content) ? (message.content as Block[]).map((block) => ({ role: message.role, block })) : []));
	if ((branch as readonly Entry[]).filter((entry) => entry.message?.role === "toolResult").length < RESULTS_BEFORE) return null;
	if (blocks.some(({ role, block }) => role === "toolResult" && typeof block.text === "string" && block.text.startsWith(HEAD))) return null;
	const calls = blocks.filter(({ role, block }) => role === "assistant" && block.type === "toolCall").map(({ block }) => block);
	const described = calls.some((call) => call.name === "describe_task");
	const ran = calls.flatMap((call) => (typeof call.arguments?.command === "string" && call.arguments.command.includes("dev3") ? shellCommands(call.arguments.command) : []));
	const did = (...words: string[]) => described || ran.some((command) => words.every((word) => command.includes(word)));
	const missing = [
		...(open.branch && onMadeUpBranch(cwd) ? ["the branch name"] : []),
		...(open.title && !did("dev3", "task", "update", "--title") ? ["the title"] : []),
		...(open.overview && !did("dev3", "overview", "set") ? ["the overview"] : []),
	];
	return missing.length ? `${HEAD} ${missing.join(", ")}. Do it now, in one go with the labels, as the start of this chat asks.` : null;
}

export function startChecklistExtension(open: OpenAtStart, cwd: string): ExtensionFactory {
	return (pi) => {
		let said = false;
		pi.on("tool_result", (event, ctx) => {
			if (said || event.parentToolCallId) return undefined;
			const text = checklistLine(ctx.sessionManager.getBranch(), open, cwd);
			if (!text) return undefined;
			said = true;
			return { content: [...event.content, { type: "text" as const, text }] };
		});
	};
}
