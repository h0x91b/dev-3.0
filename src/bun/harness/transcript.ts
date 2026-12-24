/**
 * Reads a harness task's conversation from pi's session file on the main thread, without pi.
 * The session is a tree; the conversation is the path from the newest entry back to the root.
 */
import { lstatSync, readdirSync } from "node:fs";
import { open } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { HARNESS_PROMPT_IMAGE_TYPES, type HarnessBlock, type HarnessBlockFold, type HarnessMessageImage, type HarnessToolResult, type HarnessTranscriptMessage, type HarnessUsageLimits } from "../../shared/harness-conversation";
import { APPROVAL_MESSAGE_TYPE, type ApprovalDetails, PARKED_BATCH_REASON, PARKED_REASON } from "./approvals";
import { ASK_USER_TOOL, LEGACY_ASK_USER_SHOWN } from "./ask-user";
import { tokensOf } from "./context-tokens";
import { base64ImageFacts } from "./image-size";
import { type BlockFoldRecord, FOLD_ENTRY_TYPE, isBlockFoldRecord, isTopicFoldRecord, type TopicFoldRecord } from "./context-fold";
import { EDIT_ENTRY_TYPE } from "./edit";
import { IMAGES_LEFT_OUT_TYPE, type ImagesLeftOut } from "./image-refusal";
import { LIMITS_ENTRY_TYPE, STAMP_ENTRY_TYPE, STYLE_ENTRY_TYPE } from "./meter";
import { QUESTION_NOTE_TYPE, storedQuestionNote } from "./question-note";
import { SUBAGENT_DIR, SUBAGENT_TOOL } from "./protocol";
import { failureOf } from "./provider-auth";
import { readStoredImage, STORED_IMAGE_KEY, storedImageOf } from "./stored-images";
import { readThinkingTimes, type ThinkingTimes } from "./thinking-times";
import { clipMiddle, clipToolArgs, fitTranscriptBudget, THINKING_LIMIT, TOOL_TEXT_LIMIT, toolResultView } from "./tool-view";

export interface SessionEntry {
	type: string;
	tokensBefore?: unknown;
	customType?: string;
	content?: unknown;
	data?: unknown;
	targetId?: unknown;
	replacement?: { content?: unknown } | null;
	details?: unknown;
	id?: string;
	parentId?: string | null;
	timestamp?: string;
	message?: {
		role?: string;
		content?: unknown;
		toolCallId?: string;
		toolName?: string;
		details?: unknown;
		isError?: boolean;
		provider?: string;
		model?: string;
		stopReason?: string;
		errorMessage?: string;
		diagnostics?: { type: string; details?: unknown }[];
		/** A reply's request start, in ms: what names it in the thinking times. A tool result's: when it was made. */
		timestamp?: number;
		/** pi's time for a tool call (pi 1.7 on). */
		durationMs?: unknown;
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

export function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.filter((block): block is { type: "text"; text: string } => block?.type === "text" && typeof block.text === "string" && !storedImageOf(block))
		.map((block) => block.text)
		.join("\n\n");
}

type ImageBlock = { mimeType?: unknown; data?: unknown; [IMAGE_FACTS]?: unknown };

/** What the cut left of an image's bytes, or what a small kept one says itself. */
function factsOf(block: ImageBlock): Pick<HarnessMessageImage, "bytes" | "width" | "height"> {
	const facts = block[IMAGE_FACTS] ?? (typeof block.data === "string" && block.data ? base64ImageFacts(block.data) : null);
	if (!facts || typeof facts !== "object") return {};
	const { bytes, width, height } = facts as Record<string, unknown>;
	const count = (value: unknown) => (typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined);
	const [b, w, h] = [count(bytes), count(width), count(height)];
	return { ...(b ? { bytes: b } : {}), ...(w && h ? { width: w, height: h } : {}) };
}

/** A user message's images, by place, type, size and pixel size: the bytes were cut before the parse. */
function imagesOf(content: unknown): HarnessMessageImage[] {
	if (!Array.isArray(content)) return [];
	// Indexed among every image block, as readUserMessageImage counts them.
	return content
		.filter((block) => block?.type === "image")
		.flatMap((block: ImageBlock, index) => (typeof block.mimeType === "string" ? [{ index, mimeType: block.mimeType, ...factsOf(block) }] : []));
}

/** The blocks the agent folded on a user message, by their records. */
function foldsOf(records: readonly BlockFoldRecord[], content: unknown): HarnessBlockFold[] {
	const parts: { type?: string }[] = typeof content === "string" ? [{ type: "text" }] : Array.isArray(content) ? content : [];
	// Offsets name a place in the shown text only when it is one text block, as every prompt dev3 sends is.
	const oneText = parts.filter((part) => part?.type === "text").length === 1;
	return records
		.map(({ block, summary }): HarnessBlockFold =>
			block.kind === "image"
				? { block: block.n, kind: "image", summary, image: parts.slice(0, block.part).filter((part) => part?.type === "image").length }
				: { block: block.n, kind: "fenced", lines: block.lines, chars: block.chars, summary, ...(oneText ? { at: [block.start, block.end] as [number, number] } : {}) },
		)
		.sort((a, b) => a.block - b.block);
}

type ContentBlock = { type?: string; text?: unknown; thinking?: unknown; redacted?: unknown; id?: unknown; name?: unknown; arguments?: unknown };

/**
 * An assistant message's text, thinking and tool calls in order, each tool with its result once it has one, and each
 * thinking block with its time when dev3 timed it (`thinkingTimes`, by pi's content index).
 */
function blocksOf(content: unknown, results: Map<string, HarnessToolResult>, thinkingTimes?: ReadonlyMap<number, number>): HarnessBlock[] {
	if (typeof content === "string") return content ? [{ kind: "text", text: content }] : [];
	if (!Array.isArray(content)) return [];
	const blocks: HarnessBlock[] = [];
	for (const [index, block] of (content as ContentBlock[]).entries()) {
		if (block?.type === "text" && typeof block.text === "string" && block.text) blocks.push({ kind: "text", text: block.text });
		else if (block?.type === "thinking" && typeof block.thinking === "string" && (block.thinking || block.redacted)) {
			const durationMs = thinkingTimes?.get(index);
			blocks.push({
				kind: "thinking",
				text: block.redacted ? "" : clipMiddle(block.thinking, THINKING_LIMIT),
				...(block.redacted ? { redacted: true as const } : {}),
				...(durationMs !== undefined ? { durationMs } : {}),
			});
		} else if (block?.type === "toolCall" && typeof block.id === "string" && typeof block.name === "string") {
			const result = results.get(block.id);
			blocks.push({ kind: "tool", id: block.id, name: block.name, args: clipToolArgs(block.name, block.arguments), ...(result ? { result } : {}) });
		}
	}
	return blocks;
}

/** The newest messages a transcript returns; older ones stay in the file. */
export const TRANSCRIPT_MESSAGE_LIMIT = 200;
export const CHUNK_BYTES = 64 * 1024;
export const PREFIX_BYTES = 512;
// pi writes every entry as {type, id, parentId, timestamp, ...} and every message as {role, ...}.
const ENTRY_PREFIX = /^\{"type":"([^"\\]*)","id":"([^"\\]*)","parentId":(?:null|"([^"\\]*)")/;
const ROLE_PREFIX = /"message":\{"role":"([a-zA-Z]+)"/;

export interface EntryHead {
	type: string;
	id: string;
	parentId: string | null;
	/** Undefined when the prefix did not show it. */
	role?: string;
}

/** One line of the file as the chunks it was read in: joined only if it is parsed. */
export class Line {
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

/**
 * The newest context edit of each entry, read backwards, and whether the agent wrote it. pi omits a failed attempt and
 * its results with the same null edit right after them (`_omitRecoveryAttempt`), while an agent's edit is committed after
 * the newer reply that asked for it. A drop with no reply between its target and itself is pi's (review 2691 W1).
 */
class ContextEdits<T> {
	private readonly edits = new Map<string, { replacement: T | null; repliesAfter: number }>();
	private replies = 0;

	/** `repliesBetween`: replies between this edit and the first line read, when the edit is newer than all of them. */
	edit(targetId: string, replacement: T | null, repliesBetween = 0): void {
		if (!this.edits.has(targetId)) this.edits.set(targetId, { replacement, repliesAfter: this.replies - repliesBetween });
	}

	/** Called once per assistant reply, after its own edit was looked up. */
	passReply(): void {
		this.replies++;
	}

	agentEdit(id: string): { replacement: T | null } | undefined {
		const found = this.edits.get(id);
		return found && (found.replacement !== null || this.replies > found.repliesAfter) ? found : undefined;
	}
}

/** The id fields from the line's first bytes, so a tool result megabytes long is never parsed to be skipped. */
export function headOf(line: Line): { head: EntryHead | null; parsed?: SessionEntry } {
	const prefix = line.prefix(PREFIX_BYTES).toString("utf8");
	const match = ENTRY_PREFIX.exec(prefix);
	if (match) {
		const role = ROLE_PREFIX.exec(prefix)?.[1];
		return { head: { type: match[1], id: match[2], parentId: match[3] ?? null, role } };
	}
	const parsed = parseLine(line, true);
	// No parentId key: not a tree entry (pi's own header has none either), so never the leaf.
	if (!parsed || typeof parsed.id !== "string" || !("parentId" in parsed)) return { head: null };
	const parentId = typeof parsed.parentId === "string" ? parsed.parentId : null;
	return { head: { type: parsed.type, id: parsed.id, parentId, role: parsed.message?.role }, parsed };
}

/**
 * An image block's base64, in a tool result or a user's attachment: the view only names it, so it is cut before the
 * parse (review 2571 n8). Anchored to the block's type, so a tool argument named `data` survives (review 2693 W1).
 */
const IMAGE_DATA = /("type":"image",(?:"mimeType":"[^"\\]*",)?)"data":"([A-Za-z0-9+/=]{256,})"/g;

/** Where the cut leaves an image's size and pixel size, read from its head first: a key no pi block has. */
const IMAGE_FACTS = "dev3ImageFacts";

const cutImageData = (_match: string, head: string, data: string) => `${head}"data":"","${IMAGE_FACTS}":${JSON.stringify(base64ImageFacts(data))}`;
const dropImageData = (_match: string, head: string) => `${head}"data":""`;
// Only a user's attachment shows its size; a tool result's image is never named, so its head is not decoded.
const USER_LINE = '"role":"user"';

/** A stored image as the image it is, its bytes left in the file: what a reader of the line sees after the base64 cut. */
function withStoredImagesNamed(entry: SessionEntry): SessionEntry {
	const content = entry.message?.content;
	if (!Array.isArray(content)) return entry;
	const named = content.map((block) => {
		const image = storedImageOf(block);
		return image ? { type: "image", mimeType: image.mimeType, data: "", [IMAGE_FACTS]: image, [STORED_IMAGE_KEY]: image } : block;
	});
	return { ...entry, message: { ...entry.message, content: named } };
}

export function parseLine(line: Line, withoutImageData = false): SessionEntry | null {
	try {
		const text = line.whole().toString("utf8");
		const entry = JSON.parse(withoutImageData ? text.replace(IMAGE_DATA, text.includes(USER_LINE) ? cutImageData : dropImageData) : text) as SessionEntry;
		return entry && typeof entry.type === "string" ? (text.includes(`"${STORED_IMAGE_KEY}"`) ? withStoredImagesNamed(entry) : entry) : null;
	} catch {
		// A torn last line: the write in progress, or a crash mid-write.
		return null;
	}
}

/** The file's lines, last first, read in chunks from the end; each byte is copied at most once more. */
export async function* linesFromEnd(path: string): AsyncGenerator<Line> {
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

/** What pi appends to a prompt about images it resized or converted, for the model: the user never wrote it. */
const IMAGE_NOTES = /\n\n(?:\[Image: original \d+x\d+, displayed at \d+x\d+\. Multiply coordinates by \d+\.\d+ to map to original image\.\](?:\n|$)|\[Image converted from \S+ to \S+\.\](?:\n|$))+$/;

/** A stored user message's text as dev3 sent it, and the notes pi put after it. */
function userTextOf(content: unknown): { text: string; imageNotes?: string } {
	const text = textOf(content);
	const imageNotes = Array.isArray(content) && content.some((block) => block?.type === "image") ? IMAGE_NOTES.exec(text)?.[0] : undefined;
	return imageNotes ? { text: text.slice(0, -imageNotes.length), imageNotes } : { text };
}

/** pi stores `/skill:name args` expanded into the skill's whole file; the user wrote, and sees, the command. */
const EXPANDED_SKILL = /^<skill name="([^"]+)" location="[^"]*">\n[\s\S]*?\n<\/skill>(?:\n\n([\s\S]*))?$/;
export function collapseSkillCommand(text: string): string {
	const match = EXPANDED_SKILL.exec(text);
	return match ? `/skill:${match[1]}${match[2] ? ` ${match[2]}` : ""}` : text;
}

export function toMessage(entry: SessionEntry, results: Map<string, HarnessToolResult>, thinkingTimes: () => ThinkingTimes): HarnessTranscriptMessage | null {
	const { message } = entry;
	if (entry.type !== "message" || !message) return null;
	const base = { id: entry.id as string, at: entry.timestamp ?? "" };
	if (message.role === "user") {
		const { text: sent, ...notes } = userTextOf(message.content);
		const text = collapseSkillCommand(sent);
		const images = imagesOf(message.content);
		return text || images.length ? { ...base, role: "user", text, ...notes, ...(images.length ? { images } : {}) } : null;
	}
	if (message.role !== "assistant") return null;
	const timed = typeof message.timestamp === "number" ? thinkingTimes().get(message.timestamp) : undefined;
	const blocks = blocksOf(message.content, results, timed);
	const failed = message.stopReason === "error";
	const stopped = message.stopReason === "aborted";
	const failure = failed ? failureOf(message) : undefined;
	if (blocks.length === 0 && !failed && !stopped) return null;
	return {
		...base,
		role: "assistant",
		blocks,
		...(message.provider && message.model ? { model: `${message.provider}/${message.model}` } : {}),
		...(failed ? { error: message.errorMessage || message.stopReason } : {}),
		...(failure ? { failure } : {}),
		...(stopped ? { stopped: true as const } : {}),
	};
}

/** What came of a parked batch (H4b-2a), from the message dev3's extension stored ahead of the next prompt. */
export function toCustomMessage(entry: SessionEntry): HarnessTranscriptMessage | null {
	if (entry.type !== "custom_message" || typeof entry.id !== "string") return null;
	if (entry.customType === "dev3-crash-continuation" && typeof entry.content === "string" && entry.content.trim()) {
		return { id: entry.id, at: entry.timestamp ?? "", role: "crash-continuation", blocks: [{ kind: "text", text: entry.content }] };
	}
	if (entry.customType === IMAGES_LEFT_OUT_TYPE && typeof entry.content === "string") {
		const details = entry.details as Partial<ImagesLeftOut> | undefined;
		return { id: entry.id, at: entry.timestamp ?? "", role: "images-left-out", attached: Number(details?.attached) > 0, returned: Number(details?.returned) > 0, toolImages: details?.toolImages === true, tooMany: details?.tooMany === true, blocks: [{ kind: "text", text: entry.content }] };
	}
	if (entry.customType !== APPROVAL_MESSAGE_TYPE) return null;
	const details = entry.details as Partial<ApprovalDetails> | undefined;
	if (typeof details?.decision !== "string") return null;
	const ran = Array.isArray(details.ran) ? details.ran : [];
	return {
		id: entry.id,
		at: entry.timestamp ?? "",
		role: "approval",
		decision: details.decision,
		parked: Array.isArray(details.parked) ? details.parked.filter((id): id is string => typeof id === "string") : [],
		blocks: ran.map((run) => ({ kind: "tool" as const, id: String(run.id), name: String(run.name), args: clipToolArgs(String(run.name), run.args), result: toolResultView(run.result, run.isError === true, { toolName: String(run.name), durationMs: run.durationMs }) })),
	};
}

const HELD_FOR_THE_USER: ReadonlySet<string> = new Set([PARKED_REASON, PARKED_BATCH_REASON]);

/** A stopped reply with nothing in it: only the message before it says whether it is shown (`withoutQuestionCuts`). */
const emptyStop = (message: HarnessTranscriptMessage) => message.role === "assistant" && !!message.stopped && !message.error && message.blocks.length === 0;

/**
 * Drops the empty, aborted message pi stores when dev3 cuts a run after a parked batch, or an older dev3 did after a question
 * (review 2576 B1): the turn ended waiting for the user, nobody stopped it.
 */
export function withoutQuestionCuts(messages: HarnessTranscriptMessage[]): HarnessTranscriptMessage[] {
	return messages.filter((message, index) => {
		if (!emptyStop(message)) return true;
		const previous = messages[index - 1];
		const waited =
			previous?.role === "assistant" &&
			previous.blocks.some(
				(block) =>
					block.kind === "tool" &&
					block.result &&
					((block.name === ASK_USER_TOOL && !block.result.isError && block.result.text === LEGACY_ASK_USER_SHOWN) || (block.result.isError && HELD_FOR_THE_USER.has(block.result.text))),
			);
		return !waited;
	});
}

/**
 * The newest user and assistant messages on the active branch, oldest first, each assistant tool call with its
 * result. Reads the file backwards, off the event loop's critical path, and parses only the entries it returns.
 */
export async function readHarnessTranscript(
	dir: string,
	sessionId: string,
	limit = TRANSCRIPT_MESSAGE_LIMIT,
): Promise<{ messages: HarnessTranscriptMessage[]; truncated: boolean; broken?: true }> {
	const file = findHarnessSessionFile(dir, sessionId);
	return file ? readHarnessTranscriptFile(file, limit) : { messages: [], truncated: false };
}

/** What entries newer than a page say about the messages in it: they were written after it, so its own lines never do. */
export interface NewerMarks {
	/** The agent's context edits, newest first, each with the replies written between it and the page's end. */
	edits: { line: Line; repliesBetween: number }[];
	/** The agent's block and topic folds, newest first. */
	folds: Line[];
}

/** {@link readHarnessTranscript} of one session file: a subagent's, found by {@link findSubagentSessionFile}. */
export async function readHarnessTranscriptFile(file: string, limit = TRANSCRIPT_MESSAGE_LIMIT): Promise<{ messages: HarnessTranscriptMessage[]; truncated: boolean; broken?: true }> {
	const { messages, more, broken } = await readBranchLines(linesFromEnd(file), dirname(file), { limit });
	return { messages: fitTranscriptBudget(messages), truncated: more, ...(broken ? { broken } : {}) };
}

/**
 * The messages of a stretch of one session file, oldest first, from its lines newest first. The newest line starts
 * the branch; lines of other branches are skipped, unless `branch` says the lines are one branch's already, and gives
 * what newer entries say of them. Stops once it holds `limit` messages.
 * `more`: older lines remain on the branch. `broken`: the branch names a parent the lines never had.
 */
export async function readBranchLines(lines: AsyncIterable<Line>, dir: string, { limit = Infinity, branch }: { limit?: number; branch?: NewerMarks } = {}): Promise<{ messages: HarnessTranscriptMessage[]; more: boolean; broken: boolean }> {
	const newestFirst: HarnessTranscriptMessage[] = [];
	// An empty stopped reply may yet be dropped: it never fills the page, and never ends it before its question is read.
	let counted = 0;
	const add = (message: HarnessTranscriptMessage) => {
		newestFirst.push(message);
		if (!emptyStop(message)) counted++;
	};
	const full = () => counted >= limit && !emptyStop(newestFirst[newestFirst.length - 1]);
	const page = (more: boolean, broken = false) => {
		const messages = withoutQuestionCuts(newestFirst.reverse());
		return { messages: messages.length > limit ? messages.slice(-limit) : messages, more: more || messages.length > limit, broken };
	};
	// A tool's result is written after the call it answers, so the backward walk meets it first.
	const results = new Map<string, HarnessToolResult>();
	// Parents are always written before their children, so one backward pass walks the active branch.
	let wanted: string | null | undefined;
	// The user message just walked past: an edit's marker is its parent (H8 item 8), or sits behind the model and
	// thinking-level changes pi records at the start of a run (review 2683 W2).
	let childUser: HarnessTranscriptMessage | null = null;
	// A full page that ends on a user message waits for the entry before it, which says whether it was edited (N1).
	let fullPage: boolean | null = null;
	// The agent's context edits by target (H10a). An edit is written after its target, and the newest one wins.
	const contextEdits = new ContextEdits<string>();
	const markEdit = (entry: SessionEntry | null, repliesBetween = 0) => {
		if (typeof entry?.targetId === "string") contextEdits.edit(entry.targetId, entry.replacement ? clipMiddle(textOf(entry.replacement.content), TOOL_TEXT_LIMIT) : null, repliesBetween);
	};
	// dev3's own record beside the session; a subagent's folder has none. Read once, on the first reply.
	let thinkingTimes: ThinkingTimes | undefined;
	const timesOf = () => (thinkingTimes ??= readThinkingTimes(dir));
	// Its block folds by user message: each record is written after its target, so the walk meets it first.
	const blockFolds = new Map<string, BlockFoldRecord[]>();
	// Its topic folds by carrier, and which topic each folded entry went into: the newest fold wins.
	const topics = new Map<string, TopicFoldRecord>();
	const topicOf = new Map<string, string>();
	const markFold = (data: unknown) => {
		// A skill the user unloaded is their own doing: the history shows their message as sent, with no mark of the agent's.
		if (isBlockFoldRecord(data) && data.skill === undefined) blockFolds.set(data.target, [...(blockFolds.get(data.target) ?? []), data]);
		if (isTopicFoldRecord(data)) {
			// Newest first: an older fold from the same message must not overwrite it (review 2728 W2).
			if (!topics.has(data.from)) topics.set(data.from, data);
			for (const id of data.entries) if (!topicOf.has(id)) topicOf.set(id, data.from);
		}
	};
	// dev3's note on what the user message before it is to the waiting question: written after it, so met first.
	let questionNote: { kind: "aside" | "answer"; toolCallId: string } | null = null;
	const markTopic = (message: HarnessTranscriptMessage) => {
		const topic = topicOf.get(message.id);
		if (topic === undefined) return;
		message.topic = topic;
		const record = topic === message.id ? topics.get(topic) : undefined;
		if (record && message.role === "user") {
			message.topicFold = { messages: record.entries.length, userMessages: record.userMessages, kept: record.keep.length, done: record.done, decided: record.decided, open: record.open, freedTokens: record.freedTokens };
		}
	};
	for (const { line, repliesBetween } of branch?.edits ?? []) markEdit(parseLine(line, true), repliesBetween);
	for (const line of branch?.folds ?? []) markFold(parseLine(line, true)?.data);
	for await (const line of lines) {
		const { head, parsed } = headOf(line);
		// The session header is the tree's root, never a leaf; pi's own index skips it too.
		if (!head || head.type === "session") continue;
		if (!branch && wanted !== undefined && head.id !== wanted) continue;
		wanted = head.parentId;
		const meterEntry = head.type === "custom" && [LIMITS_ENTRY_TYPE, STYLE_ENTRY_TYPE, STAMP_ENTRY_TYPE].some((type) => line.whole().includes(`"${type}"`) && (parsed ?? parseLine(line, true))?.customType === type);
		const foldEntry = head.type === "custom" && line.whole().includes(`"${FOLD_ENTRY_TYPE}"`) ? (parsed ?? parseLine(line, true)) : null;
		if (foldEntry?.customType === FOLD_ENTRY_TYPE) {
			markFold(foldEntry.data);
			if (wanted === null) break;
			continue;
		}
		if (head.type === "model_change" || head.type === "thinking_level_change" || meterEntry) {
			if (wanted === null) break;
			continue;
		}
		const child = childUser;
		childUser = null;
		if (head.type === "custom" && child?.role === "user" && line.whole().includes(`"${EDIT_ENTRY_TYPE}"`)) {
			if ((parsed ?? parseLine(line, true))?.customType === EDIT_ENTRY_TYPE) child.edited = true;
		}
		if (fullPage !== null) return page(fullPage);
		if (head.type === "context_edit") {
			markEdit(parsed ?? parseLine(line, true));
		} else if (head.type === "custom") {
			// Edit markers and other custom entries carry no message.
		} else if (head.type === "message" && head.role === "toolResult") {
			const entry = parsed ?? parseLine(line, true);
			const result = entry?.message;
			if (typeof result?.toolCallId === "string") {
				const view = toolResultView(result, result.isError === true, { toolName: typeof result.toolName === "string" ? result.toolName : undefined, entryId: head.id, durationMs: result.durationMs });
				const replacement = contextEdits.agentEdit(head.id)?.replacement;
				results.set(result.toolCallId, typeof replacement === "string" ? { ...view, contextReplacement: replacement } : view);
			}
		} else if (head.type === "message" && (head.role === undefined || head.role === "user" || head.role === "assistant")) {
			const entry = parsed ?? parseLine(line, true);
			const message = entry ? toMessage(entry, results, timesOf) : null;
			// A reply folded into a topic shows the topic's one marker, not a "dropped" line of its own.
			if (message?.role === "assistant" && contextEdits.agentEdit(head.id)?.replacement === null && !topicOf.has(head.id)) message.dropped = true;
			if (message) markTopic(message);
			if (entry?.message?.role === "assistant") contextEdits.passReply();
			if (message) add(message);
			if (entry?.message?.role === "user" || entry?.message?.role === "assistant") {
				if (message?.role === "user" && questionNote) message.question = questionNote;
				questionNote = null;
			}
			if (message?.role === "user") {
				const folds = blockFolds.get(head.id);
				if (folds) message.folds = foldsOf(folds, entry?.message?.content);
				childUser = message;
			}
			if (full()) {
				if (message?.role !== "user" || wanted === null) return page(wanted !== null);
				fullPage = true;
			}
		} else if (head.type === "compaction") {
			const entry = parsed ?? parseLine(line, true);
			if (typeof entry?.id === "string") {
				const tokensBefore = typeof entry.tokensBefore === "number" && Number.isFinite(entry.tokensBefore) ? entry.tokensBefore : null;
				add({ id: entry.id, at: entry.timestamp ?? "", role: "compaction", tokensBefore });
			}
			if (full()) return page(wanted !== null);
		} else if (head.type === "custom_message") {
			const entry = parsed ?? parseLine(line, true);
			if (entry?.customType === QUESTION_NOTE_TYPE) questionNote = storedQuestionNote(entry.details);
			const message = entry ? toCustomMessage(entry) : null;
			if (message) {
				markTopic(message);
				add(message);
			}
			if (full()) return page(wanted !== null);
		}
		if (wanted === null) break;
	}
	return page(false, wanted !== null && wanted !== undefined);
}

/** A conversation's totals as the session file holds them, with cost per provider so a subscription can be left out. */
export interface SessionUsage {
	tokens: { input: number; output: number; cacheRead: number; cacheWrite: number };
	contextTokens: number | null;
	model: { provider: string; id: string } | null;
	costByProvider: Record<string, number>;
	/** What subagents billed to an API key spent: real money, whichever sign-in the session's own replies use (H9). */
	apiCost: number;
	/** A subagent ran on a subscription, so its list-price cost is left out. */
	subagentOnSubscription: boolean;
	replies: number;
	/** What the agent's context edits took out, by the same rough count its tools report. */
	freedTokens: number;
	/** The part of `contextTokens` the agent's edits committed after that reply took out, old meter lines included, by the same rough count; 0 without a context. */
	contextFreed: number;
	/** The newest limits recorded with the window they belong to (`recordMeterLimits`). */
	limits?: HarnessUsageLimits;
}

/** The token points of a limits entry that names its window; undefined for any other. */
function usageLimits(data: unknown): HarnessUsageLimits | undefined {
	const { soft, compactsAt, window } = (data ?? {}) as { soft?: unknown; compactsAt?: unknown; window?: unknown };
	if (typeof soft !== "number" || typeof window !== "number") return undefined;
	return { window, cleanupAt: Math.round(soft * window), compactAt: typeof compactsAt === "number" ? Math.round(compactsAt * window) : null };
}

type UsageRecord = { input?: unknown; output?: unknown; cacheRead?: unknown; cacheWrite?: unknown; totalTokens?: unknown; cost?: unknown };
type SubagentUsageRecord = UsageRecord & { priced?: unknown; billing?: unknown };

const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);

/** pi stores a reply's cost as `{total}`; a subagent's tool result carries its run's cost as a plain number. */
function costOf(cost: unknown): number {
	return typeof cost === "number" ? count(cost) : cost && typeof cost === "object" ? count((cost as { total?: unknown }).total) : 0;
}

function addTokens(usage: SessionUsage, record: UsageRecord): void {
	usage.tokens.input += count(record.input);
	usage.tokens.output += count(record.output);
	usage.tokens.cacheRead += count(record.cacheRead);
	usage.tokens.cacheWrite += count(record.cacheWrite);
}

/** Entries that record a model call of their own: summaries (review 2669 S1) and pi's `usage` entries, as the meter counts them. */
const SPENDING_ENTRIES = new Set(["compaction", "branch_summary", "usage"]);

/**
 * Sums every reply on the active branch, compacted ones included. What a codemode call, a compaction or a branch
 * summary spent goes to the reply before it, on that reply's provider; a subagent's follows its own `billing`.
 * The context is the newest answered reply's request, unknown when a compaction is newer than it.
 */
export async function readHarnessUsage(dir: string, sessionId: string): Promise<SessionUsage> {
	const usage: SessionUsage = { tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextTokens: null, model: null, costByProvider: {}, apiCost: 0, subagentOnSubscription: false, replies: 0, freedTokens: 0, contextFreed: 0 };
	const file = findHarnessSessionFile(dir, sessionId);
	if (!file) return usage;
	let wanted: string | null | undefined;
	let compactedSince = false;
	let contextFound = false;
	let calledCost = 0;
	let limitsFound = false;
	let cutTokens = 0;
	// Context edits by target, newest first, as the transcript reads them: the target comes later in this walk.
	const contextEdits = new ContextEdits<unknown>();
	const sinceContext = new FreedSinceContext();
	for await (const line of linesFromEnd(file)) {
		const { head } = headOf(line);
		if (!head || head.type === "session") continue;
		if (wanted !== undefined && head.id !== wanted) continue;
		wanted = head.parentId;
		if (head.type === "compaction" && !contextFound) compactedSince = true;
		if (!limitsFound && head.type === "custom" && line.whole().includes(`"${LIMITS_ENTRY_TYPE}"`)) {
			const entry = parseLine(line) as { customType?: unknown; data?: unknown } | null;
			if (entry?.customType === LIMITS_ENTRY_TYPE) {
				limitsFound = true;
				const limits = usageLimits(entry.data);
				if (limits) usage.limits = limits;
			}
		}
		if (!contextFound && !compactedSince && head.type === "custom" && line.whole().includes(`"${STAMP_ENTRY_TYPE}"`)) {
			const stamp = (parseLine(line) as { data?: { cut?: { tokens?: unknown }; system?: { tokens?: unknown } } } | null)?.data;
			cutTokens += count(stamp?.cut?.tokens) + count(stamp?.system?.tokens);
		}
		let entryTokens: number | null = null;
		if (head.type === "context_edit") {
			const entry = parseLine(line, true);
			if (typeof entry?.targetId === "string") {
				const replacement = entry.replacement ? entry.replacement.content : null;
				contextEdits.edit(entry.targetId, replacement);
				sinceContext.edit(entry.targetId, replacement === null ? 0 : tokensOf(replacement), !contextFound && !compactedSince);
			}
		} else {
			const edit = contextEdits.agentEdit(head.id);
			// Image bytes are cut: the count sizes an image by its block, and a folded user message may carry megabytes of them.
			if (edit || sinceContext.targets(head.id)) entryTokens = tokensOf(parseLine(line, true)?.message?.content);
			if (edit) usage.freedTokens += Math.max(0, (entryTokens ?? 0) - (edit.replacement === null ? 0 : tokensOf(edit.replacement)));
			if (head.type === "message" && head.role === "assistant") contextEdits.passReply();
		}
		if (SPENDING_ENTRIES.has(head.type) && line.whole().includes('"usage"')) {
			const entry = parseLine(line) as (SessionEntry & { usage?: UsageRecord; provider?: unknown }) | null;
			if (entry?.usage) {
				addTokens(usage, entry.usage);
				// A `usage` entry (pi's cache warm) names its provider; a summary takes the reply's before it.
				if (entry.type === "usage" && typeof entry.provider === "string") usage.costByProvider[entry.provider] = (usage.costByProvider[entry.provider] ?? 0) + costOf(entry.usage.cost);
				else calledCost += costOf(entry.usage.cost);
			}
		} else if (head.type === "message" && head.role === "toolResult" && line.whole().includes('"usage"')) {
			const message = parseLine(line, true)?.message as (SessionEntry["message"] & { usage?: UsageRecord; toolName?: string }) | undefined;
			// A codemode call stores its model's usage on the result, on the session's own sign-in.
			calledCost += costOf(message?.usage?.cost);
			// A subagent stores its run's in `details`; only dev3's subagent tool is read (review 2665 D7).
			const child = message?.toolName === SUBAGENT_TOOL ? (message.details as { usage?: SubagentUsageRecord } | undefined)?.usage : undefined;
			if (child) {
				addTokens(usage, child);
				if (child.billing === "subscription") usage.subagentOnSubscription = true;
				else if (child.priced === false) {
					// No prices for its model: nothing to show.
				} else if (child.billing === "api") usage.apiCost += costOf(child.cost);
				else calledCost += costOf(child.cost);
			}
		} else if (head.type === "message" && (head.role === undefined || head.role === "assistant")) {
			const message = parseLine(line)?.message as (SessionEntry["message"] & { usage?: UsageRecord }) | undefined;
			if (message?.role === "assistant" && message.usage) {
				const { input, output, cacheRead, cacheWrite, totalTokens, cost } = message.usage;
				addTokens(usage, message.usage);
				const provider = message.provider ?? "";
				usage.costByProvider[provider] = (usage.costByProvider[provider] ?? 0) + costOf(cost) + calledCost;
				calledCost = 0;
				if (usage.replies === 0 && message.provider && message.model) usage.model = { provider: message.provider, id: message.model };
				// A reply that failed before the model answered holds no tokens: the context is the one before it.
				const total = count(totalTokens) || count(input) + count(output) + count(cacheRead) + count(cacheWrite);
				if (!contextFound && total > 0) {
					contextFound = true;
					if (!compactedSince) usage.contextTokens = total;
				}
				usage.replies++;
			}
		}
		// After the reply branch: the measured reply is itself part of the context it measured.
		if (entryTokens !== null) sinceContext.reach(head.id, entryTokens, contextFound);
		if (wanted === null) break;
	}
	usage.contextFreed = usage.contextTokens === null ? 0 : sinceContext.freed + cutTokens;
	return usage;
}

/**
 * What the agent's edits committed after the measured reply took out of that reply's context, read backwards: each
 * target's size then (its earlier edit, else its original) less its size after the newest edit. A target newer than
 * the measured reply was never counted in it, so it frees nothing here; neither does pi's omission of a failed attempt,
 * which always targets an entry newer than the last answered reply.
 */
class FreedSinceContext {
	private readonly after = new Map<string, number>();
	freed = 0;

	/** `fresh`: committed after the measured reply. An older edit of a fresh target is the size the reply saw. */
	edit(targetId: string, tokens: number, fresh: boolean): void {
		const after = this.after.get(targetId);
		if (fresh) {
			if (after === undefined) this.after.set(targetId, tokens);
		} else if (after !== undefined) this.settle(targetId, tokens, after);
	}

	targets(id: string): boolean {
		return this.after.has(id);
	}

	/** The target's own entry; `measured`: it is the measured reply or older. */
	reach(id: string, tokens: number, measured: boolean): void {
		const after = this.after.get(id);
		if (after === undefined) return;
		if (measured) this.settle(id, tokens, after);
		else this.after.delete(id);
	}

	private settle(id: string, before: number, after: number): void {
		this.freed += Math.max(0, before - after);
		this.after.delete(id);
	}
}

/**
 * A subagent's session file, from the newest `subagent` result in the parent's session naming `subagentId`, or
 * exactly the result stored as `entryId` (an old session may repeat a subagent id). Its `details.sessionFile` must
 * name a plain file directly in the task's subagent folder: anything else is null.
 */
export async function findSubagentSessionFile(dir: string, sessionId: string, subagentId: string, entryId?: string): Promise<string | null> {
	const file = findHarnessSessionFile(dir, sessionId);
	if (!file) return null;
	for await (const line of linesFromEnd(file)) {
		const { head, parsed } = headOf(line);
		if (head?.type !== "message" || head.role !== "toolResult" || (entryId !== undefined && head.id !== entryId)) continue;
		const message = (parsed ?? parseLine(line, true))?.message as (SessionEntry["message"] & { toolName?: string }) | undefined;
		const details = (message?.details ?? {}) as { subagentId?: unknown; sessionFile?: unknown };
		if (message?.toolName !== SUBAGENT_TOOL || details.subagentId !== subagentId) continue;
		return typeof details.sessionFile === "string" ? subagentFileIn(dir, details.sessionFile) : null;
	}
	return null;
}

/** A live subagent's session file by its pi session id, under the same containment as a stored one. */
export function liveSubagentSessionFile(dir: string, sessionId: string): string | null {
	const found = findHarnessSessionFile(join(dir, SUBAGENT_DIR), sessionId);
	return found ? subagentFileIn(dir, join(SUBAGENT_DIR, basename(found))) : null;
}

/**
 * `relativeFile` resolved against the task folder when it is a plain `.jsonl` file directly in its subagent folder,
 * that folder a real directory: lstat refuses a symlink at either level, so nothing leads out of the task folder.
 */
export function subagentFileIn(dir: string, relativeFile: string): string | null {
	const folder = resolve(dir, SUBAGENT_DIR);
	const file = resolve(dir, relativeFile);
	if (dirname(file) !== folder || !file.endsWith(".jsonl")) return null;
	try {
		return lstatSync(folder).isDirectory() && lstatSync(file).isFile() ? file : null;
	} catch {
		return null;
	}
}

/** A tool call exactly as the session stored it: the arguments an approved call would run with. */
export interface StoredToolCall {
	id: string;
	name: string;
	arguments: unknown;
}

/**
 * One image a user attached to message `entryId`, as a data URL, by its place among that message's images.
 * The only reader that parses the image bytes, and only of that one line; null when the entry or image is gone.
 */
export async function readUserMessageImage(dir: string, sessionId: string, entryId: string, index: number): Promise<string | null> {
	const file = findHarnessSessionFile(dir, sessionId);
	if (!file || !Number.isInteger(index) || index < 0) return null;
	for await (const line of linesFromEnd(file)) {
		const { head } = headOf(line);
		if (head?.id !== entryId) continue;
		const message = parseLine(line)?.message;
		if (head.type !== "message" || message?.role !== "user" || !Array.isArray(message.content)) return null;
		const image = (message.content as { type?: unknown; data?: unknown; mimeType?: unknown }[]).filter((block) => block?.type === "image")[index];
		const mimeType = image?.mimeType;
		const stored = storedImageOf(image);
		const data = stored ? readStoredImage(dir, stored) : image?.data;
		if (typeof data !== "string" || typeof mimeType !== "string" || !(HARNESS_PROMPT_IMAGE_TYPES as readonly string[]).includes(mimeType)) return null;
		return `data:${mimeType};base64,${data}`;
	}
	return null;
}

/** A user message's text and time exactly as the transcript gives them, for the paste reader's split; null when gone. */
export async function readUserMessageText(dir: string, sessionId: string, entryId: string): Promise<{ text: string; at: string } | null> {
	const file = findHarnessSessionFile(dir, sessionId);
	if (!file) return null;
	for await (const line of linesFromEnd(file)) {
		const { head } = headOf(line);
		if (head?.id !== entryId) continue;
		const entry = parseLine(line, true);
		if (head.type !== "message" || entry?.message?.role !== "user") return null;
		return { text: collapseSkillCommand(userTextOf(entry.message.content).text), at: entry.timestamp ?? "" };
	}
	return null;
}

/**
 * The calls of the newest assistant message on the active branch that holds `toolCallId`, unclipped, or null when
 * there is none. The parked batch's card shows these in full (review 2577 W5).
 */
export async function readStoredToolCalls(dir: string, sessionId: string, toolCallId: string): Promise<StoredToolCall[] | null> {
	const file = findHarnessSessionFile(dir, sessionId);
	if (!file) return null;
	let wanted: string | null | undefined;
	for await (const line of linesFromEnd(file)) {
		const { head, parsed } = headOf(line);
		if (!head || head.type === "session") continue;
		if (wanted !== undefined && head.id !== wanted) continue;
		wanted = head.parentId;
		if (head.type === "message" && (head.role === undefined || head.role === "assistant")) {
			const message = (parsed ?? parseLine(line))?.message;
			const content = message?.role === "assistant" && Array.isArray(message.content) ? (message.content as ContentBlock[]) : [];
			const calls = content.flatMap((block) =>
				block?.type === "toolCall" && typeof block.id === "string" && typeof block.name === "string" ? [{ id: block.id, name: block.name, arguments: block.arguments }] : [],
			);
			if (calls.some((call) => call.id === toolCallId)) return calls;
		}
		if (wanted === null) break;
	}
	return null;
}
