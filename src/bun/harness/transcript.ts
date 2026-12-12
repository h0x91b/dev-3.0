/**
 * Reads a harness task's conversation from pi's session file on the main thread, without pi.
 * The session is a tree; the conversation is the path from the newest entry back to the root.
 */
import { readdirSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import type { HarnessTranscriptMessage } from "../../shared/harness-conversation";

interface SessionEntry {
	type: string;
	id?: string;
	parentId?: string | null;
	timestamp?: string;
	message?: {
		role?: string;
		content?: unknown;
		provider?: string;
		model?: string;
		stopReason?: string;
		errorMessage?: string;
	};
}

/** pi names the file `<timestamp>_<sessionId>.jsonl`; the newest wins if there are several. */
export function findHarnessSessionFile(dir: string, sessionId: string): string | null {
	let names: string[];
	try {
		names = readdirSync(dir);
	} catch {
		return null;
	}
	const matches = names.filter((name) => name.endsWith(`_${sessionId}.jsonl`)).sort();
	return matches.length > 0 ? join(dir, matches[matches.length - 1]) : null;
}

function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.filter((block): block is { type: "text"; text: string } => block?.type === "text" && typeof block.text === "string")
		.map((block) => block.text)
		.join("\n\n");
}

/** The newest messages a transcript returns; older ones stay in the file. */
export const TRANSCRIPT_MESSAGE_LIMIT = 200;
const CHUNK_BYTES = 64 * 1024;
const PREFIX_BYTES = 512;
// pi writes every entry as {type, id, parentId, timestamp, ...} and every message as {role, ...}.
const ENTRY_PREFIX = /^\{"type":"([^"\\]*)","id":"([^"\\]*)","parentId":(?:null|"([^"\\]*)")/;
const ROLE_PREFIX = /"message":\{"role":"([a-zA-Z]+)"/;

interface EntryHead {
	type: string;
	id: string;
	parentId: string | null;
	/** Undefined when the prefix did not show it. */
	role?: string;
}

/** One line of the file as the chunks it was read in: joined only if it is parsed. */
class Line {
	private joined: Buffer | null = null;

	constructor(private readonly pieces: Buffer[]) {}

	prefix(bytes: number): Buffer {
		if (this.pieces[0].length >= bytes) return this.pieces[0].subarray(0, bytes);
		const head: Buffer[] = [];
		let length = 0;
		for (const piece of this.pieces) {
			head.push(piece);
			length += piece.length;
			if (length >= bytes) break;
		}
		return Buffer.concat(head).subarray(0, bytes);
	}

	whole(): Buffer {
		this.joined ??= this.pieces.length === 1 ? this.pieces[0] : Buffer.concat(this.pieces);
		return this.joined;
	}
}

/** The id fields from the line's first bytes, so a tool result megabytes long is never parsed to be skipped. */
function headOf(line: Line): { head: EntryHead | null; parsed?: SessionEntry } {
	const prefix = line.prefix(PREFIX_BYTES).toString("utf8");
	const match = ENTRY_PREFIX.exec(prefix);
	if (match) {
		const role = ROLE_PREFIX.exec(prefix)?.[1];
		return { head: { type: match[1], id: match[2], parentId: match[3] ?? null, role } };
	}
	const parsed = parseLine(line);
	// No parentId key: not a tree entry (pi's own header has none either), so never the leaf.
	if (!parsed || typeof parsed.id !== "string" || !("parentId" in parsed)) return { head: null };
	const parentId = typeof parsed.parentId === "string" ? parsed.parentId : null;
	return { head: { type: parsed.type, id: parsed.id, parentId, role: parsed.message?.role }, parsed };
}

function parseLine(line: Line): SessionEntry | null {
	try {
		const entry = JSON.parse(line.whole().toString("utf8")) as SessionEntry;
		return entry && typeof entry.type === "string" ? entry : null;
	} catch {
		// A torn last line: the write in progress, or a crash mid-write.
		return null;
	}
}

/** The file's lines, last first, read in chunks from the end; each byte is copied at most once more. */
async function* linesFromEnd(path: string): AsyncGenerator<Line> {
	const file = await open(path, "r");
	try {
		let position = (await file.stat()).size;
		// The chunks of the line still being read, newest-read first.
		let unfinished: Buffer[] = [];
		while (position > 0) {
			const size = Math.min(CHUNK_BYTES, position);
			position -= size;
			const chunk = Buffer.alloc(size);
			await file.read(chunk, 0, size, position);
			let end = size;
			while (end > 0) {
				const newline = chunk.lastIndexOf(0x0a, end - 1);
				if (newline < 0) break;
				const pieces = [chunk.subarray(newline + 1, end), ...unfinished.reverse()].filter((piece) => piece.length > 0);
				unfinished = [];
				if (pieces.length > 0) yield new Line(pieces);
				end = newline;
			}
			if (end > 0) unfinished.push(chunk.subarray(0, end));
		}
		if (unfinished.length > 0) yield new Line(unfinished.reverse());
	} finally {
		await file.close();
	}
}

function toMessage(entry: SessionEntry): HarnessTranscriptMessage | null {
	const { message } = entry;
	if (entry.type !== "message" || (message?.role !== "user" && message?.role !== "assistant")) return null;
	const text = textOf(message.content);
	const failed = message.stopReason === "error";
	const stopped = message.stopReason === "aborted";
	// Tool-call-only assistant messages carry no text; H3 renders them as cards.
	if (!text && !failed && !stopped) return null;
	return {
		id: entry.id as string,
		role: message.role,
		text,
		at: entry.timestamp ?? "",
		...(message.role === "assistant" && message.provider && message.model ? { model: `${message.provider}/${message.model}` } : {}),
		...(failed ? { error: message.errorMessage || message.stopReason } : {}),
		...(stopped ? { stopped: true as const } : {}),
	};
}

/**
 * The newest text-only user and assistant messages on the active branch, oldest first. Reads the file
 * backwards, off the event loop's critical path, and parses only the messages it returns.
 */
export async function readHarnessTranscript(
	dir: string,
	sessionId: string,
	limit = TRANSCRIPT_MESSAGE_LIMIT,
): Promise<{ messages: HarnessTranscriptMessage[]; truncated: boolean }> {
	const file = findHarnessSessionFile(dir, sessionId);
	if (!file) return { messages: [], truncated: false };
	const newestFirst: HarnessTranscriptMessage[] = [];
	// Parents are always written before their children, so one backward pass walks the active branch.
	let wanted: string | null | undefined;
	for await (const line of linesFromEnd(file)) {
		const { head, parsed } = headOf(line);
		// The session header is the tree's root, never a leaf; pi's own index skips it too.
		if (!head || head.type === "session") continue;
		if (wanted !== undefined && head.id !== wanted) continue;
		wanted = head.parentId;
		if (head.type === "message" && (head.role === undefined || head.role === "user" || head.role === "assistant")) {
			const entry = parsed ?? parseLine(line);
			const message = entry ? toMessage(entry) : null;
			if (message) newestFirst.push(message);
			if (newestFirst.length >= limit) return { messages: newestFirst.reverse(), truncated: wanted !== null };
		}
		if (wanted === null) break;
	}
	return { messages: newestFirst.reverse(), truncated: false };
}
