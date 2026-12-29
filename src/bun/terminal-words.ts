/**
 * What the user typed in a task's terminal, for `settle_question`'s `inTerminal`. Two sources must agree: the message
 * log's row says who typed, the Claude or Codex transcript gives the full text. Neither is proof alone.
 * decisions/2026/12/29/answers-verified-in-a-tasks-terminal.md
 */
import { homedir } from "node:os";
import { isUserOrigin } from "../shared/agent-message-log";
import { carriesDev3Message, submissionMatchesTypedText, terminalPromptPreview } from "../shared/agent-terminal-prompt";
import { answeredQuestionTitle } from "../shared/codex-question-frame";
import { isCodexInjectedUserText } from "../shared/conversation-parsers/codex";
import { messagesToTask } from "./agent-message-log";
import { isInteractiveCodexSession } from "./codex-resume-home";
import { transcriptInSessions } from "./conversation-parse";
import { transcriptFilesForWorktree } from "./conversation-search";
import * as data from "./data";
import { taskWorkingDir } from "./task-conversation";
import { taskSessionIds } from "./task-sessions";
import { readTranscriptWindow } from "./transcript-window";

const READ_BUDGET_BYTES = 64 * 1024 * 1024;
/** How far a transcript record may stand from the log row of the same prompt. */
const SAME_PROMPT_MS = 120_000;
/** A leading tag with underscores or attributes too, such as Codex's menu pick; a paste is left to the pieces. */
const TAGGED_RE = /^<(?!pasted_content\b)[a-z][\w-]*[\s>]/iu;

/** One typed message; `pieces`: its parts around pasted blocks and quoted lines. */
export type TypedInTerminal = { id: string; at: string; pieces: string[] };

/** A record of a transcript that says the human wrote it. */
interface HumanMessage {
	at: number;
	text: string;
}

type Json = Record<string, unknown>;

const parsed = (line: string): Json | null => {
	try {
		const value: unknown = JSON.parse(line);
		return value && typeof value === "object" ? (value as Json) : null;
	} catch {
		return null;
	}
};

/** The words of a string or of text blocks; null when there are none or a block is a tool's result. */
function textOf(content: unknown): string | null {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return null;
	const texts: string[] = [];
	for (const block of content as (Json | null)[]) {
		if (block?.type === "tool_result") return null;
		if ((block?.type === "text" || block?.type === "input_text") && typeof block.text === "string") texts.push(block.text);
	}
	return texts.length ? texts.join("\n") : null;
}

const isHuman = (origin: unknown) => (origin as Json | undefined)?.kind === "human";

function claudeMessages(transcript: string): HumanMessage[] {
	const found: HumanMessage[] = [];
	for (const line of transcript.split("\n")) {
		if (!line.includes('"human"')) continue;
		const record = parsed(line);
		// Only an interactive session has a person at it: `claude -p` runs carry another entrypoint.
		if (!record || record.isSidechain || record.entrypoint !== "cli") continue;
		let content: unknown;
		if (record.type === "user" && isHuman(record.origin) && !record.isMeta && !record.isCompactSummary) content = (record.message as Json | undefined)?.content;
		else {
			const attachment = record.type === "attachment" ? (record.attachment as Json | undefined) : undefined;
			if (attachment?.type === "queued_command" && isHuman(attachment.origin)) content = attachment.prompt;
		}
		const text = textOf(content);
		if (text !== null) found.push({ at: Date.parse(String(record.timestamp)), text });
	}
	return found;
}

function codexMessages(transcript: string): HumanMessage[] {
	const found: HumanMessage[] = [];
	const lines = transcript.split("\n");
	const header = parsed(lines[0] ?? "");
	// In an exec or subagent session the "user" is a script or an agent.
	if (header?.type !== "session_meta" || !header.payload || !isInteractiveCodexSession(header.payload as Json)) return found;
	for (const line of lines) {
		if (!line.includes('"user"')) continue;
		const record = parsed(line);
		const payload = record?.payload as Json | undefined;
		if (!record || !payload) continue;
		if (record.type !== "response_item" || payload.type !== "message" || payload.role !== "user") continue;
		const metadata = (payload.internal_chat_message_metadata_passthrough as Json | undefined)?.content_item_metadata;
		if (Array.isArray(metadata) && !metadata.every((item: Json | null) => (item?.provenance as Json | undefined)?.type === "user")) continue;
		const text = textOf(payload.content);
		// An answer to Codex's own question is a menu pick under the agent's title.
		if (text !== null && !isCodexInjectedUserText(text) && answeredQuestionTitle(text) === undefined) found.push({ at: Date.parse(String(record.timestamp)), text });
	}
	return found;
}

/** The text outside pasted blocks and `>` quoted lines, each part alone; an unclosed block drops everything after it. */
function typedPieces(text: string): string[] {
	const pieces: string[] = [];
	// Blocks come out first: a quoted line must not take a block's opening tag with it.
	for (const part of text.split(/<pasted_content\b[^>]*>[\s\S]*?<\/pasted_content\b[^>]*>/u)) {
		const open = part.search(/<pasted_content\b/u);
		const typed = open < 0 ? part : part.slice(0, open);
		pieces.push(...typed.split(/^>.*$/mu).map((piece) => piece.trim()).filter(Boolean));
		if (open >= 0) break;
	}
	return pieces;
}

/** What the user typed in the terminal of task `seq` since `since`, or why it cannot be told. */
export async function typedInTerminal(about: { projectId: string; seq: number }, since: string, home: string = homedir()): Promise<{ messages: TypedInTerminal[] } | { error: string }> {
	const project = await data.getProject(about.projectId);
	const tasks = (await data.loadTasks(project)).filter((each) => each.seq === about.seq);
	const [task] = tasks;
	if (!task) return { error: `there is no task ${about.seq} on this board` };
	if (tasks.length > 1) return { error: `${tasks.length} tasks on this board have the number ${about.seq}: dev3 cannot tell which terminal they typed in` };

	const rows = messagesToTask(project, task.id, new Date(since));
	const typed = rows.filter((row) => isUserOrigin(row) && !row.messageId && row.at > since);
	if (!typed.length) return { messages: [] };
	const sentByOthers = rows.filter((row) => !isUserOrigin(row));

	const workingDir = taskWorkingDir(project, task);
	const sessions = taskSessionIds(project, task, workingDir);
	const said: HumanMessage[] = [];
	let read = false;
	for (const { kind, path } of transcriptFilesForWorktree(workingDir, home, { changedSince: Date.parse(since), kinds: ["claude", "codex"] })) {
		if (!transcriptInSessions(path, sessions)) continue;
		let transcript: string;
		try {
			transcript = readTranscriptWindow(path, READ_BUDGET_BYTES).text;
		} catch {
			continue;
		}
		read = true;
		for (const message of (kind === "claude" ? claudeMessages : codexMessages)(transcript)) {
			const { text } = message;
			// Logged later than the message: not its source. Earlier counts however old, as a held one is logged first.
			const relayed = sentByOthers.some((row) => Date.parse(row.at) <= message.at + SAME_PROMPT_MS && submissionMatchesTypedText(text, row.body));
			if (relayed || TAGGED_RE.test(text.trim()) || carriesDev3Message(text)) continue;
			said.push(message);
		}
	}
	if (!read) return { error: `task ${about.seq} has no Claude or Codex conversation dev3 can read` };

	// By log row: Claude may store one message twice.
	const messages: TypedInTerminal[] = [];
	const used = new Set<HumanMessage>();
	const sinceMs = Date.parse(since);
	for (const row of typed) {
		const at = Date.parse(row.at);
		const apart = (message: HumanMessage) => Math.abs(message.at - at);
		const near = said.filter((message) => apart(message) <= SAME_PROMPT_MS && terminalPromptPreview(message.text) === row.body);
		// The preview is cut: two texts under it, and the row proves neither.
		if (new Set(near.map((message) => message.text)).size > 1) continue;
		const [match] = near.filter((message) => !used.has(message) && message.at > sinceMs).sort((a, b) => apart(a) - apart(b));
		if (!match) continue;
		used.add(match);
		const pieces = typedPieces(match.text);
		if (pieces.length) messages.push({ id: `terminal:${task.id}:${row.at}`, at: row.at, pieces });
	}
	return { messages };
}
