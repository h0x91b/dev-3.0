/**
 * How dev3 hands a message to a live Claude Code terminal without typing: files and names shared by the app, the
 * `dev3 hook claude-inbox` command and the generated mod (`claude-mod.ts`).
 *
 * Per Claude session there is a link (`<session>.json`: which task and pane it runs in, written by the hook) and a bell
 * (`<session>.bell`: "ask this dev3", written by the app on a click). A message on its way has a receipt
 * (`<message>.receipt`), so its outcome is recorded even after the app restarts. None of them ever holds message text.
 * See decisions/2026/12/22/send-to-claude-terminal-through-a-mod.md.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { resolveDev3Home } from "./dev3-home";

/** The socket methods. A hook CLI without the first one cannot serve the mod (`hookCliSupports`). */
export const CLAUDE_INBOX_TAKE = "claude.inboxTake";
export const CLAUDE_INBOX_ACK = "claude.inboxAck";

/**
 * What the mod saw happen to a message it took.
 * `queued`: Claude is busy, it waits in Claude's own queue. `started`: a turn began with it, which is no proof that Claude
 * read it or allowed anything. `dropped`: it left the queue unread. `refused`: the mod never submitted it. `altered`:
 * another mod changed the text on its way.
 */
export const CLAUDE_INBOX_STATES = ["queued", "started", "dropped", "refused", "altered", "failed"] as const;
/** Detail of `queued`: it goes in after the tool call under way, not when the turn ends. Of `started`: it went into a running turn. */
export const CLAUDE_WITHIN_TURN = "step";
export type ClaudeInboxState = (typeof CLAUDE_INBOX_STATES)[number];

/**
 * Whose words a message is. `user`: the person pressed Send on this exact text in the app, and only then does Claude read
 * it as theirs. `peer`: another agent or dev3 itself; Claude reads it as sent by the dev3 plugin, never as the person.
 */
export type ClaudeInboxOrigin = "user" | "peer";

export interface ClaudeInboxMessage {
	id: string;
	origin: ClaudeInboxOrigin;
	sessionId: string;
	text: string;
}

/** What the mod in a running session can do. A session keeps the mod it started with, so ask its link, not this build. */
export const CLAUDE_INBOX_PROTOCOL = 1;

export interface ClaudeInboxLink {
	version: 1;
	protocol: number;
	taskId: string;
	paneId: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Ids become file names here, so nothing else is accepted. */
export const isClaudeInboxId = (id: unknown): id is string => typeof id === "string" && UUID.test(id);

export const claudeInboxDir = (home: string = resolveDev3Home()): string => `${home}/data/agent-hooks/claude-inbox`;
export const claudeInboxBellPath = (sessionId: string, home?: string): string => `${claudeInboxDir(home)}/${sessionId}.bell`;
const linkPath = (sessionId: string, home?: string) => `${claudeInboxDir(home)}/${sessionId}.json`;

/** Another process reads these files: it sees the old content or the new one, never half of it. */
function replaceFile(path: string, content: string): void {
	mkdirSync(path.slice(0, path.lastIndexOf("/")), { recursive: true });
	const temp = `${path}.${process.pid}.tmp`;
	writeFileSync(temp, content, { mode: 0o600 });
	renameSync(temp, path);
}

function readJson<T>(path: string): T | null {
	try {
		return JSON.parse(readFileSync(path, "utf8")) as T;
	} catch {
		return null;
	}
}

export function writeClaudeInboxLink(sessionId: string, link: Omit<ClaudeInboxLink, "version">, home?: string): void {
	replaceFile(linkPath(sessionId, home), JSON.stringify({ version: 1, ...link }));
}

export function readClaudeInboxLink(sessionId: string, home?: string): ClaudeInboxLink | null {
	if (!isClaudeInboxId(sessionId)) return null;
	const link = readJson<ClaudeInboxLink>(linkPath(sessionId, home));
	return link?.version === 1 && typeof link.taskId === "string" && link.protocol >= CLAUDE_INBOX_PROTOCOL ? link : null;
}

const SESSION_FLAG = /\s--(?:session-id|resume)[\s=]["']?([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/i;

/** Before a launch: what an earlier process of the session could do says nothing about the next one, which reports itself. */
export function dropClaudeInboxLinkOf(command: string, home?: string): void {
	const sessionId = SESSION_FLAG.exec(command)?.[1];
	if (sessionId) rmSync(linkPath(sessionId, home), { force: true });
}

export interface ClaudeInboxReceipt<Owner = unknown> {
	version: 1;
	sessionId: string;
	taskId: string;
	/** Who sent it, so that whichever dev3 hears the outcome can record it there. */
	owner: Owner;
	/** The session took the text. Without it the message never left dev3. */
	taken?: true;
}

const receiptPath = (id: string, home?: string) => `${claudeInboxDir(home)}/${id}.receipt`;

export function writeClaudeInboxReceipt(id: string, receipt: Omit<ClaudeInboxReceipt, "version">, home?: string): void {
	replaceFile(receiptPath(id, home), JSON.stringify({ version: 1, ...receipt }));
}

export function readClaudeInboxReceipt(id: string, home?: string): ClaudeInboxReceipt | null {
	if (!isClaudeInboxId(id)) return null;
	const receipt = readJson<ClaudeInboxReceipt>(receiptPath(id, home));
	return receipt?.version === 1 ? receipt : null;
}

export function dropClaudeInboxReceipt(id: string, home?: string): void {
	rmSync(receiptPath(id, home), { force: true });
}

/** `n` makes every ring a different file, also within one tick of the disk's clock. */
export function ringClaudeInboxBell(sessionId: string, endpoint: string, n: string, home?: string): void {
	replaceFile(claudeInboxBellPath(sessionId, home), JSON.stringify({ version: 1, endpoint, n }));
}

/** The dev3 that rang, or null: only an endpoint in dev3's own sockets folder is ever dialled. */
export function claudeInboxEndpoint(sessionId: string, home: string = resolveDev3Home()): string | null {
	const endpoint = readJson<{ endpoint?: unknown }>(claudeInboxBellPath(sessionId, home))?.endpoint;
	if (typeof endpoint !== "string") return null;
	const path = endpoint.replaceAll("\\", "/");
	return path.startsWith(`${home}/sockets/`) && !path.includes("/../") ? endpoint : null;
}
