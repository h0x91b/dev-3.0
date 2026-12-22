/**
 * Was the Claude in this pane started with dev3's mod? Asked before a peer message is typed: a session with the mod gets
 * peer messages through it or not at all, so "no link" alone must not read as an older Claude.
 *
 * The live process's own command line answers, because a session outlives app updates, resumes and a hand-started
 * `claude`. Where it cannot be read (Windows, a failed `ps`), the note this file leaves per session at launch does.
 * The note also tells a Claude that could have the mod but started without it from one that is too old for it.
 * See decisions/2026/12/22/peer-messages-through-the-claude-mod.md.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { claudeInboxDir, isClaudeInboxId, readClaudeInboxLink } from "../shared/claude-inbox";
import { CLAUDE_MOD_DIR_PREFIX } from "../shared/claude-mod";
import type { ClaudeModRefusal } from "./claude-mod-preflight";
import { createLogger } from "./logger";
import { DEV3_HOME } from "./paths";

const log = createLogger("claude-mod-launch");

const MOD_FLAG = new RegExp(`--plugin-dir\\s.*?[\\\\/]agent-hooks[\\\\/]${CLAUDE_MOD_DIR_PREFIX}[0-9a-f]{12}(?=["'\\s]|$)`);
const SESSION_FLAG = /\s--(?:session-id|resume)[\s=]["']?([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/i;

export const commandLoadsClaudeMod = (command: string): boolean => MOD_FLAG.test(command);
export const claudeSessionIdInCommand = (command: string): string | null => SESSION_FLAG.exec(command)?.[1] ?? null;

const notePath = (sessionId: string) => `${claudeInboxDir(DEV3_HOME)}/${sessionId}.launch`;

/** `none`: too old for the mod, not a plain `claude`, or started before the mod existed. The rest failed to get it. */
export type ClaudeModPresence = "loaded" | "none" | ClaudeModFailure;
export type ClaudeModFailure = Exclude<ClaudeModRefusal, "unsupported">;

const FAILURES: readonly string[] = ["policy", "cli", "broken", "unknown"] satisfies ClaudeModFailure[];

function readNote(sessionId: string): Exclude<ClaudeModPresence, "none"> | null {
	try {
		const note = readFileSync(notePath(sessionId), "utf8").trim();
		return FAILURES.includes(note) ? (note as ClaudeModFailure) : "loaded";
	} catch {
		return null;
	}
}

function writeNote(sessionId: string, note: Exclude<ClaudeModPresence, "none">): void {
	mkdirSync(claudeInboxDir(DEV3_HOME), { recursive: true });
	writeFileSync(notePath(sessionId), note, { mode: 0o600 });
}

/** A launch without the mod also clears the note of an earlier launch of the same session. Never throws. */
export function noteClaudeModLaunch(command: string, refused?: ClaudeModRefusal): void {
	const sessionId = claudeSessionIdInCommand(command);
	if (!sessionId) return;
	try {
		if (commandLoadsClaudeMod(command)) return writeNote(sessionId, "loaded");
		if (refused && refused !== "unsupported") writeNote(sessionId, refused);
		else rmSync(notePath(sessionId), { force: true });
	} catch (err) {
		log.warn("Could not note how a Claude session was launched", { error: String(err) });
	}
}

/** `/clear` and `/resume` go on under another session id in the same process. Never throws. */
export function carryClaudeModLaunch(fromSessionId: string | null | undefined, toSessionId: string): void {
	try {
		if (!isClaudeInboxId(fromSessionId) || !isClaudeInboxId(toSessionId)) return;
		const note = readNote(fromSessionId);
		if (note) writeNote(toSessionId, note);
	} catch (err) {
		log.warn("Could not carry a Claude launch note over", { error: String(err) });
	}
}

/** `commandLine`: the live agent process's, or null when it cannot be read. */
export function claudeModPresence(commandLine: string | null, sessionId: string | null): ClaudeModPresence {
	if (commandLine !== null && commandLoadsClaudeMod(commandLine)) return "loaded";
	const note = isClaudeInboxId(sessionId) ? readNote(sessionId) : null;
	if (note && note !== "loaded") return note;
	if (commandLine !== null) return "none";
	return note === "loaded" || (isClaudeInboxId(sessionId) && readClaudeInboxLink(sessionId, DEV3_HOME) !== null) ? "loaded" : "none";
}
