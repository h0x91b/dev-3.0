/**
 * The dev3 protocol delivered as a FILE instead of a command-line argument, on
 * every platform. Two independent reasons, either one enough on its own:
 *
 * 1. Windows caps a process command line at `WINDOWS_COMMAND_LINE_LIMIT`
 *    characters and the protocol is most of that by itself, leaving the user's
 *    own task description to blow the ceiling. See
 *    decisions/2026/08/28/agent-command-lines-quote-in-the-launch-dialect.md.
 * 2. Inline, the body sits in every agent's `argv`, which is what `pkill -f` and
 *    `pgrep -f` match against. Any pattern that occurs as an ordinary word in
 *    that prose matched every running agent, so one agent's cleanup SIGTERMed
 *    all of its siblings (h0x91b/dev-3.0#1734).
 */

import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEV3_HOME } from "./paths";
import { createLogger } from "./logger";
import { CLAUDE_MESSAGE_RULE } from "../shared/agent-skill-content";
import { PROFILE_SECTION_HEADING, withoutProfileSection } from "../shared/user-profile";
import { quoteIfUnsafe } from "../shared/agent-adapters/shell";

const log = createLogger("agent-system-prompt");

export const AGENT_PROMPTS_DIR = join(DEV3_HOME, "data", "agent-prompts");

/**
 * Write (once) the body for `name` and return its path.
 *
 * Throws when it cannot be written. There is deliberately no inline fallback:
 * on Windows the launch would be over the ceiling anyway, and on POSIX it would
 * silently put the protocol back into argv — the exposure this file closes.
 */
export function ensureAgentSystemPromptFile(name: string, body: string): string {
	const path = join(AGENT_PROMPTS_DIR, `${name}.md`);
	try {
		mkdirSync(AGENT_PROMPTS_DIR, { recursive: true });
		if (readIfPresent(path) === body) return path;
		// Through a temp name in the same directory, because the reader is another
		// process: a launching agent must see either the old body or the new one,
		// never the middle of a rewrite.
		const temp = `${path}.${process.pid}.tmp`;
		try {
			writeFileSync(temp, body, "utf-8");
			renameSync(temp, path);
		} catch (err) {
			rmSync(temp, { force: true });
			throw err;
		}
		return path;
	} catch (err) {
		log.warn("Failed to write the agent system-prompt file", { path, error: String(err) });
		throw new Error(`Could not write the agent system-prompt file ${path}: ${String(err)}`);
	}
}

function readIfPresent(path: string): string | null {
	try {
		return readFileSync(path, "utf-8");
	} catch {
		return null;
	}
}

/**
 * The Claude launch line with a protocol file that says how dev3's messages arrive, for a session that has dev3's mod.
 * Never stops a launch. Ahead of the user profile, which has to stay the file's last section (`withoutProfileSection`).
 */
export function withClaudeMessageRule(command: string): string {
	try {
		return swapInMessageRule(command);
	} catch (err) {
		log.warn("Claude starts without the rule about dev3's messages", { error: String(err) });
		return command;
	}
}

function swapInMessageRule(command: string): string {
	for (const file of readNames()) {
		const name = /^(claude(?!-inbox)(?:-.+)?)\.md$/.exec(file)?.[1];
		const flag = `--append-system-prompt-file ${quoteIfUnsafe(join(AGENT_PROMPTS_DIR, file))}`;
		if (!name || !command.includes(flag)) continue;
		const body = readFileSync(join(AGENT_PROMPTS_DIR, file), "utf-8");
		const at = body.indexOf(`\n\n${PROFILE_SECTION_HEADING}`);
		const cut = at < 0 ? body.length : at;
		const path = ensureAgentSystemPromptFile(name.replace(/^claude/, "claude-inbox"), body.slice(0, cut) + CLAUDE_MESSAGE_RULE + body.slice(cut));
		return command.replace(flag, () => `--append-system-prompt-file ${quoteIfUnsafe(path)}`);
	}
	return command;
}

function readNames(): string[] {
	try {
		return readdirSync(AGENT_PROMPTS_DIR);
	} catch {
		return [];
	}
}

/** The files that carry the user profile, named apart so a launch without it never shares one. */
export function profilePromptFileName(base: string, foreignCode: boolean): string {
	return `${base}-profile${foreignCode ? "-foreign" : ""}`;
}

/** Take the user profile back out of every prompt file, after the person erased something. A pending launch still finds its file. */
export function withoutProfileInPromptFiles(): void {
	for (const file of readNames().filter((name) => /-profile(-foreign)?\.md$/.test(name))) {
		const text = readIfPresent(join(AGENT_PROMPTS_DIR, file));
		if (text === null) continue;
		try {
			ensureAgentSystemPromptFile(file.slice(0, -".md".length), withoutProfileSection(text));
		} catch {
			// Logged by the writer; the next launch rewrites the file anyway.
		}
	}
}
