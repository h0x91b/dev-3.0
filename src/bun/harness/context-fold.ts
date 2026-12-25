/**
 * Context folds: the agent folds a delimited block inside a user message (a fenced block, an A2 paste, an image) into a
 * marked summary in its own context. The host splices the message, so every character around the block stays the
 * user's, and the original stays in the session file for `context_read`. The user's history never changes.
 * Pure functions only: `context-edit.ts` wires them into the tools.
 */
import { createHash } from "node:crypto";
import { pastedLineCount } from "../../shared/harness-conversation";
import { goneImageOf } from "./stored-images";

/** A custom entry beside the fold's `context_edit`: the model never sees it; the tools and the transcript read it. */
export const FOLD_ENTRY_TYPE = "dev3-context-fold";
/** Below this a block is not offered: its marker would save next to nothing. */
export const MIN_BLOCK_TOKENS = 500;
export const MAX_FOLD_SUMMARY_CHARS = 2_000;
export const READ_DEFAULT_LINES = 200;
export const READ_MAX_LINES = 2_000;
export const READ_MAX_CHARS = 40_000;

const PASTE_HEADER = /^Pasted text \(\d+ lines?\):$/;
// Canonical numbers only: `b01` naming `b1` would let one call fold one block twice.
const BLOCK_ID = /^(.+)\/b([1-9]\d*)$/;

/** A foldable block of a user message. `part` is its index in the message's content (0 for a plain string). */
export type UserBlock =
	| { n: number; kind: "fenced"; part: number; start: number; end: number; bodyStart: number; bodyEnd: number; lines: number; chars: number; sha256: string }
	| { n: number; kind: "image"; part: number; mimeType: string; sha256: string };

export interface BlockFoldRecord {
	kind: "block";
	target: string;
	block: UserBlock;
	summary: string;
	freedTokens: number;
	/** Set when the user unloaded this skill: its text, sent by their own `/skill:`, is what the block took out. Block 0. */
	skill?: string;
}

/** What stands where an unloaded skill's text was. */
export const unloadedSkillMarker = (skill: string): string => `[dev3: the text of skill ${skill} was here. The user unloaded it: stop following it.]`;

type ContentPart = { type?: string; text?: unknown; data?: unknown; mimeType?: unknown };

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

export const blockId = (entryId: string, n: number) => `${entryId}/b${n}`;

export function parseBlockId(id: string): { entryId: string; n: number } | null {
	const match = BLOCK_ID.exec(id);
	return match ? { entryId: match[1], n: Number(match[2]) } : null;
}

function partsOf(content: unknown): ContentPart[] {
	if (typeof content === "string") return [{ type: "text", text: content }];
	return Array.isArray(content) ? (content as ContentPart[]) : [];
}

/**
 * Closed CommonMark fences (``` or ~~~, up to three spaces in) by exact offsets. An unclosed fence is not a block: only
 * an explicit delimiter makes one. A2's `Pasted text (N lines):` header right above a fence folds with it.
 */
export function fencedSpans(text: string): { start: number; end: number; bodyStart: number; bodyEnd: number }[] {
	const spans: { start: number; end: number; bodyStart: number; bodyEnd: number }[] = [];
	let open: { char: string; length: number; start: number; bodyStart: number } | null = null;
	// An A2 paste header always starts a piece: the prompt's first line, or the line after a blank one.
	let previous: { start: number; text: string; startsPiece: boolean } | null = null;
	const pasteHeader = (): number | null => (previous?.startsPiece && PASTE_HEADER.test(previous.text) ? previous.start : null);
	let at = 0;
	while (at <= text.length) {
		const newline = text.indexOf("\n", at);
		const lineEnd = newline === -1 ? text.length : newline;
		const line = text.slice(at, lineEnd);
		if (!open) {
			const opening = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
			if (opening && !(opening[1][0] === "`" && opening[2].includes("`"))) {
				open = { char: opening[1][0], length: opening[1].length, start: pasteHeader() ?? at, bodyStart: Math.min(lineEnd + 1, text.length) };
			}
		} else {
			const closing = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
			if (closing && closing[1][0] === open.char && closing[1].length >= open.length) {
				const header = pasteHeader();
				if (header !== null) {
					// Typed text left a fence open and an A2 paste starts here: that fence is never a block, the paste is.
					open = { char: closing[1][0], length: closing[1].length, start: header, bodyStart: Math.min(lineEnd + 1, text.length) };
				} else {
					spans.push({ start: open.start, end: lineEnd, bodyStart: open.bodyStart, bodyEnd: Math.max(open.bodyStart, at - 1) });
					open = null;
				}
			}
		}
		previous = { start: at, text: line, startsPiece: !previous || previous.text === "" };
		if (newline === -1) break;
		at = newline + 1;
	}
	return spans;
}

/** Every block of a user message's content, numbered from 1 in order of appearance. */
export function userBlocks(content: unknown): UserBlock[] {
	const blocks: UserBlock[] = [];
	partsOf(content).forEach((part, index) => {
		const gone = goneImageOf(part);
		if (gone) {
			// Still a block: the numbers of those after it, which earlier folds and markers name, must not move.
			blocks.push({ n: blocks.length + 1, kind: "image", part: index, mimeType: gone.mimeType, sha256: gone.gone?.data ?? "" });
		} else if (part?.type === "text" && typeof part.text === "string") {
			for (const span of fencedSpans(part.text)) {
				const body = part.text.slice(span.bodyStart, span.bodyEnd);
				blocks.push({ n: blocks.length + 1, kind: "fenced", part: index, ...span, lines: pastedLineCount(body), chars: body.length, sha256: sha256(body) });
			}
		} else if (part?.type === "image" && typeof part.data === "string") {
			blocks.push({ n: blocks.length + 1, kind: "image", part: index, mimeType: String(part.mimeType ?? "image"), sha256: sha256(part.data) });
		}
	});
	return blocks;
}

/** What a block holds, as the tools and the marker name it. */
export function describeBlock(block: UserBlock): string {
	if (block.kind === "image") return `an image (${block.mimeType})`;
	return `a block of ${block.lines.toLocaleString("en-US")} line${block.lines === 1 ? "" : "s"} (${block.chars.toLocaleString("en-US")} chars)`;
}

export function blockMarker(entryId: string, block: UserBlock, summary: string): string {
	const read = block.kind === "image" ? "shows it again" : "reads the original by lines";
	return [
		`[Folded by the agent, not the user's words: ${describeBlock(block)}. context_read id="${blockId(entryId, block.n)}" ${read}.]`,
		`Summary: ${summary}`,
		"[End of folded block]",
	].join("\n");
}

/** The block's body in the stored message, or null when the message no longer holds what the record hashed. */
function bodyOf(content: unknown, block: UserBlock): string | null {
	const part = partsOf(content)[block.part];
	const gone = block.kind === "image" ? goneImageOf(part) : null;
	// Its bytes are gone, not the fold: the summary stands in for them.
	if (gone) return gone.gone?.data === undefined || gone.gone.data === block.sha256 ? "" : null;
	if (block.kind === "image") return part?.type === "image" && typeof part.data === "string" && sha256(part.data) === block.sha256 ? part.data : null;
	if (part?.type !== "text" || typeof part.text !== "string") return null;
	const body = part.text.slice(block.bodyStart, block.bodyEnd);
	return sha256(body) === block.sha256 ? body : null;
}

/** Whether a block lies inside the text of a skill the user unloaded from the same message: that one took it already. */
export function insideUnloadedSkill(block: UserBlock, folds: readonly BlockFoldRecord[]): boolean {
	return folds.some(({ skill, block: taken }) => skill !== undefined && taken !== block && block.kind === "fenced" && taken.kind === "fenced" && block.part === taken.part && block.start >= taken.start && block.end <= taken.end);
}

/**
 * The message as the model sees it with these folds: rebuilt from the original each time, since pi keeps only the
 * newest edit of an entry. Null when a fold no longer matches the stored message.
 */
export function foldedContent(entryId: string, content: unknown, folds: readonly BlockFoldRecord[]): string | ContentPart[] | null {
	for (const fold of folds) if (bodyOf(content, fold.block) === null) return null;
	const standing = folds.filter((fold) => !insideUnloadedSkill(fold.block, folds));
	const parts = partsOf(content).map((part, index) => {
		const mine = standing.filter((fold) => fold.block.part === index);
		if (mine.length === 0) return part;
		const image = mine.find((fold) => fold.block.kind === "image");
		if (image) return { type: "text", text: blockMarker(entryId, image.block, image.summary) };
		let text = String(part.text);
		const byStart = [...mine].sort((a, b) => (b.block.kind === "fenced" ? b.block.start : 0) - (a.block.kind === "fenced" ? a.block.start : 0));
		for (const fold of byStart) {
			if (fold.block.kind !== "fenced") continue;
			text = text.slice(0, fold.block.start) + (fold.skill !== undefined ? unloadedSkillMarker(fold.skill) : blockMarker(entryId, fold.block, fold.summary)) + text.slice(fold.block.end);
		}
		return { ...part, text };
	});
	return typeof content === "string" ? String(parts[0].text) : parts;
}

export type BlockRead =
	| { kind: "text"; text: string }
	| { kind: "image"; data: string; mimeType: string }
	| { kind: "refused"; text: string };

/** Lines `offset`… of a block's original, at most `limit` lines and {@link READ_MAX_CHARS} characters. */
export function readBlock(content: unknown, block: UserBlock, offset = 1, limit = READ_DEFAULT_LINES): BlockRead {
	const body = bodyOf(content, block);
	if (body === null) return { kind: "refused", text: "The stored message no longer matches the fold's record, so it cannot be read." };
	const part = partsOf(content)[block.part];
	if (block.kind === "image" && goneImageOf(part)) return { kind: "refused", text: String(part.text) };
	if (block.kind === "image") return { kind: "image", data: body, mimeType: block.mimeType };
	return readLines(body, offset, limit, "block");
}

/** Lines `offset`… of a text, at most `limit` lines and {@link READ_MAX_CHARS} characters, with where to go on. */
export function readLines(body: string, offset = 1, limit = READ_DEFAULT_LINES, what = "text"): BlockRead {
	const lines = body.endsWith("\n") ? body.slice(0, -1).split("\n") : body.split("\n");
	const total = lines.length;
	const from = Math.max(1, Math.floor(offset));
	if (from > total) return { kind: "refused", text: `The ${what} has ${total} line${total === 1 ? "" : "s"}; offset ${from} is past its end.` };
	const wanted = Math.max(1, Math.min(READ_MAX_LINES, Math.floor(limit)));
	const shown: string[] = [];
	let chars = 0;
	let clipped = false;
	for (let index = from - 1; index < total && shown.length < wanted; index++) {
		const line = lines[index];
		if (chars + line.length + 1 > READ_MAX_CHARS) {
			if (shown.length === 0) {
				shown.push(line.slice(0, READ_MAX_CHARS));
				clipped = true;
			}
			break;
		}
		shown.push(line);
		chars += line.length + 1;
	}
	const to = from + shown.length - 1;
	const head = `Lines ${from}-${to} of ${total}${clipped ? ` (line ${from} clipped to ${READ_MAX_CHARS} chars)` : ""}:`;
	const tail = to < total ? `\n[Next: offset=${to + 1}]` : `\n[End of ${what}]`;
	return { kind: "text", text: `${head}\n${shown.join("\n")}${tail}` };
}

export function isBlockFoldRecord(data: unknown): data is BlockFoldRecord {
	const record = data as Partial<BlockFoldRecord> | undefined;
	return record?.kind === "block" && typeof record.target === "string" && typeof record.summary === "string" && typeof record.block?.n === "number";
}

/** The longest a topic fold's Done, Decided and Still open may each be. */
export const MAX_TOPIC_SECTION_CHARS = 2_000;

/**
 * A finished topic folded into one summary: `from` carries it, every other entry of the range is dropped. The user's
 * instructions in `keep` are copied into the carrier by the host, word for word.
 */
export interface TopicFoldRecord {
	kind: "topic";
	from: string;
	/** Every entry the fold took out of the context, `from` included, in order. */
	entries: string[];
	keep: string[];
	done: string;
	decided: string;
	open: string;
	userMessages: number;
	freedTokens: number;
}

export const topicId = (from: string) => `${from}/topic`;

export function parseTopicId(id: string): string | null {
	return id.endsWith("/topic") ? id.slice(0, -"/topic".length) : null;
}

export function isTopicFoldRecord(data: unknown): data is TopicFoldRecord {
	const record = data as Partial<TopicFoldRecord> | undefined;
	return (
		record?.kind === "topic" &&
		typeof record.from === "string" &&
		Array.isArray(record.entries) &&
		record.entries.every((id) => typeof id === "string") &&
		Array.isArray(record.keep) &&
		[record.done, record.decided, record.open].every((text) => typeof text === "string")
	);
}

/** The carrier's head and summary; the kept messages follow it, then {@link TOPIC_END}. */
export function topicHead(record: Pick<TopicFoldRecord, "from" | "entries" | "userMessages" | "done" | "decided" | "open" | "keep">): string {
	const sections = [
		`[Topic folded by the agent, not the user's words: ${record.entries.length} messages, ${record.userMessages} of them the user's. context_read id="${topicId(record.from)}" lists them, and any of their ids reads one back.]`,
		`Done: ${record.done || "nothing"}`,
		`Decided: ${record.decided || "nothing"}`,
		`Still open: ${record.open || "nothing"}`,
	];
	if (record.keep.length) sections.push("[The user's instructions from that topic that still apply, word for word:]");
	return sections.join("\n");
}

export const TOPIC_END = "[End of folded topic]";
