/**
 * Takes the text of removed discussions out of a chat's files: the session, the ledger and the message log. A line
 * becomes a shorter one of the same length, in place, so every other line keeps its bytes and its offset, and whoever
 * appends or reads meanwhile is never disturbed. Entries keep their ids and what the model spent on them.
 * decisions/2026/12/24/discussion-resolve-and-remove.md
 */
import { closeSync, fsyncSync, openSync, readdirSync, readFileSync, rmSync, writeSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { DISCUSSION_TOOL, removedDiscussionPart } from "../../shared/harness-discussions";
import { withoutReplay } from "./account-replay";
import { APPROVAL_MESSAGE_TYPE } from "./approvals";
import { FOLD_ENTRY_TYPE, isBlockFoldRecord, isTopicFoldRecord } from "./context-fold";
import { discussionText, removedDiscussions, threadsIn } from "./discussions";
import { INBOX_LOG_FILE, type InboxLogRecord, inboxTextHash, readInboxLog, removeInboxMessages } from "./inbox";
import { appendLedger, isHarnessSessionFile, LEDGER_FILE, type LedgerRecord, readLedger } from "./ledger";
import { recordedTexts } from "./user-parts";

/** What an erased entry is: pi, every reader here and an older dev3 pass it by. */
export const ERASED_ENTRY_TYPE = "dev3-erased";
/** Stands where the question was when the work that came of it stays. */
export const REMOVED_NOTE_TYPE = "dev3-discussion-removed";
export const REMOVED_NOTE = "[dev3] The user removed the side discussion this work came from. The work itself stays.";

const RETRY_NOTES = new Set(["dev3-retry", "dev3-crash-continuation"]);
/** A turn that only looked things up for its answer leaves nothing worth keeping without it. */
const LOOKS_ONLY = new Set(["read", "grep", "find", "ls"]);

type Block = { type?: string; text?: unknown; id?: unknown; name?: unknown; arguments?: { discussionId?: unknown } };
export interface StoredEntry {
	type: string;
	id?: string;
	parentId?: string | null;
	timestamp?: string;
	customType?: string;
	data?: unknown;
	targetId?: string;
	content?: unknown;
	replacement?: { content?: unknown } | null;
	message?: { role?: string; content?: unknown; toolCallId?: unknown; provider?: string; model?: string; usage?: unknown };
}

/** What happens to one entry. `words`: exactly these texts leave it. `calls`: these tool calls do, and its thinking. */
type Erasure = { kind: "drop" } | { kind: "note" } | { kind: "words"; words: readonly string[] } | { kind: "calls"; calls: ReadonlySet<unknown> };
export type ErasePlan = ReadonlyMap<string, Erasure>;

export interface DiscussionSource {
	records: readonly LedgerRecord[];
	log: ReadonlyMap<string, InboxLogRecord>;
}

const DROP: Erasure = { kind: "drop" };
const blocksOf = (content: unknown): Block[] => (Array.isArray(content) ? (content as Block[]).filter((block) => block && typeof block === "object") : []);
const textsOf = (content: unknown): string[] => (typeof content === "string" ? [content] : blocksOf(content).flatMap((block) => (block.type === "text" && typeof block.text === "string" ? [block.text] : [])));
const callsOf = (entry: StoredEntry): Block[] => blocksOf(entry.message?.content).filter((block) => block.type === "toolCall");

/** `text` without `words`; its ends are trimmed as the message log's empty pieces expect. */
const cutWords = (text: string, words: readonly string[]): string => {
	const left = words.reduce((rest, word) => rest.split(word).join(""), text);
	return left === text ? text : left.trim();
};

function cutContent(content: unknown, words: readonly string[]): unknown {
	if (typeof content === "string") return cutWords(content, words);
	return Array.isArray(content) ? content.map((block: Block) => (block?.type === "text" && typeof block.text === "string" ? { ...block, text: cutWords(block.text, words) } : block)) : content;
}

/** Every id a message of these threads was sent under. */
function noticesOf(ids: ReadonlySet<string>, { records, log }: DiscussionSource): Set<string> {
	const notices = new Set<string>();
	for (const record of records) if ((record.type === "discussion-opened" || record.type === "discussion-message" || record.type === "discussion-notice") && ids.has(record.id)) notices.add(record.notice);
	for (const record of log.values()) if (record.discussion && ids.has(record.discussion.id)) notices.add(record.id);
	return notices;
}

/**
 * Finds these threads' messages in a stored text, word for word: by the length and hash recorded when they were sent,
 * or as dev3 writes them now, which also finds one inside a longer text. Nothing is told from what a text looks like.
 */
function wordsFinder(ids: ReadonlySet<string>, source: DiscussionSource): (text: string) => string[] {
	const exact = threadsIn(source.records).filter((thread) => ids.has(thread.id)).flatMap((thread) => thread.messages.flatMap((message, index) => (message.from === "user" ? [discussionText(thread, index).trim()] : [])));
	const notices = noticesOf(ids, source);
	const recorded = (sent: readonly string[]): InboxLogRecord[][] => {
		const found = sent.map((id) => source.log.get(id));
		return found.every((record): record is InboxLogRecord => record !== undefined) ? [found] : [];
	};
	const batches = [
		...[...notices].flatMap((id) => recorded([id])),
		...source.records.flatMap((record) => (record.type === "run-start" && !record.prompt?.length && record.inbox && record.inbox.length > 1 && record.inbox.some((id) => notices.has(id)) ? recorded(record.inbox) : [])),
	].filter((batch) => batch.some((record) => record.chars > 0));
	return (text) => {
		const words = new Set(exact.filter((word) => text.includes(word)));
		if (words.size === 0) {
			for (const batch of batches) {
				const texts = recordedTexts(text, batch);
				if (!texts) continue;
				batch.forEach((record, index) => notices.has(record.id) && texts[index] && words.add(texts[index]));
				break;
			}
		}
		// A shorter one never cuts a longer one apart.
		return [...words].sort((a, b) => b.length - a.length);
	};
}

/**
 * What to do with each entry that holds something of the threads `ids`. Pure: the same entries and records give the
 * same plan, and entries erased before are in none.
 */
export function planErase(entries: readonly StoredEntry[], source: DiscussionSource, ids: ReadonlySet<string>): Map<string, Erasure> {
	const plan = new Map<string, Erasure>();
	if (ids.size === 0) return plan;
	const find = wordsFinder(ids, source);
	const known = new Set(source.records.flatMap((record) => (record.type === "discussion-opened" ? [record.id] : [])));
	const starts = source.records.flatMap((record) => (record.type === "run-start" ? [{ runId: record.runId, at: Date.parse(record.at) }] : []));
	const set = (entry: StoredEntry, erasure: Erasure) => entry.id && plan.set(entry.id, erasure);
	const names = (call: Block, stray: boolean) => call.name === DISCUSSION_TOOL && (ids.has(String(call.arguments?.discussionId)) || (stray && !known.has(String(call.arguments?.discussionId))));

	/** What followed a turn's opening message that held nothing but these threads. */
	let turn: { opened: StoredEntry; entries: StoredEntry[] } | null = null;
	const close = () => {
		if (!turn) return;
		const { opened, entries: work } = turn;
		turn = null;
		const calls = work.flatMap(callsOf);
		const answers = new Set(calls.filter((call) => names(call, true)).map((call) => call.id));
		if (work.every((entry) => entry.customType !== APPROVAL_MESSAGE_TYPE) && calls.every((call) => answers.has(call.id) || LOOKS_ONLY.has(String(call.name)))) {
			for (const entry of [opened, ...work]) set(entry, DROP);
			return;
		}
		set(opened, { kind: "note" });
		for (const entry of work) {
			if (entry.message?.role === "assistant") set(entry, { kind: "calls", calls: answers });
			else if (entry.message && answers.has(entry.message.toolCallId)) set(entry, DROP);
		}
	};

	const answered = new Set<unknown>();
	let run = -1;
	let lastTurn = -1;
	for (const entry of entries) {
		const at = Date.parse(entry.timestamp ?? "");
		while (run + 1 < starts.length && starts[run + 1].at <= at) run++;
		if (entry.type === "custom_message" && turn && (entry.customType === APPROVAL_MESSAGE_TYPE || RETRY_NOTES.has(entry.customType ?? ""))) turn.entries.push(entry);
		if (entry.type !== "message") continue;
		if (entry.message?.role === "user") {
			const opens = run >= 0 && run !== lastTurn;
			lastTurn = run;
			const { content } = entry.message;
			const texts = textsOf(content);
			const words = [...new Set(texts.flatMap(find))];
			const whole = words.length > 0 && blocksOf(content).every((block) => block.type === "text") && texts.every((text) => !cutWords(text, words));
			if (opens || !whole) close();
			if (!words.length) continue;
			if (whole && opens) turn = { opened: entry, entries: [] };
			else set(entry, whole ? DROP : { kind: "words", words });
		} else if (turn) turn.entries.push(entry);
		else if (entry.message?.role === "assistant") {
			const calls = callsOf(entry).filter((call) => names(call, false)).map((call) => call.id);
			for (const id of calls) answered.add(id);
			if (calls.length) set(entry, { kind: "calls", calls: new Set(calls) });
		} else if (answered.has(entry.message?.toolCallId)) set(entry, DROP);
	}
	close();
	planCopies(entries, plan, find);
	return plan;
}

/** The copies the agent's context edits made: a folded topic keeps some messages word for word, a block fold a summary. */
function planCopies(entries: readonly StoredEntry[], plan: Map<string, Erasure>, find: (text: string) => string[]): void {
	const topics = new Set<string>();
	for (const entry of entries) if (entry.customType === FOLD_ENTRY_TYPE && isTopicFoldRecord(entry.data)) topics.add(entry.data.from);
	const unfolded = new Set<string>();
	for (const entry of entries) {
		if (entry.type !== "context_edit" || !entry.id || !entry.targetId || !entry.replacement) continue;
		const target = plan.get(entry.targetId);
		const topic = topics.has(entry.targetId);
		const words = [...new Set(textsOf(entry.replacement.content).flatMap(find))];
		// The topic's summary stands in this message's place: the message stays there, without its words.
		if (topic && target?.kind === "drop") plan.set(entry.targetId, { kind: "note" });
		if (words.length) plan.set(entry.id, { kind: "words", words });
		else if (target && !topic) {
			// Its blocks were counted in a text that is no longer there.
			unfolded.add(entry.targetId);
			plan.set(entry.id, DROP);
		}
	}
	for (const entry of entries) {
		if (entry.customType !== FOLD_ENTRY_TYPE || !entry.id || !isBlockFoldRecord(entry.data)) continue;
		const target = plan.get(entry.data.target);
		if (target?.kind === "drop" || target?.kind === "note" || unfolded.has(entry.data.target)) plan.set(entry.id, DROP);
	}
}

const headOf = ({ id, parentId, timestamp }: StoredEntry) => ({ id, parentId, timestamp });

/** The entry once `erasure` is done to it, never longer than it was. */
export function erasedEntry<T extends StoredEntry>(entry: T, erasure: Erasure): T {
	const gone = (): T => {
		const { message } = entry;
		// What the reply cost stays counted.
		if (message?.role === "assistant" && message.usage) return { type: "usage", ...headOf(entry), kind: ERASED_ENTRY_TYPE, provider: message.provider, model: message.model, usage: message.usage } as unknown as T;
		return { type: "custom", ...headOf(entry), customType: ERASED_ENTRY_TYPE } as unknown as T;
	};
	if (erasure.kind === "drop") return gone();
	if (erasure.kind === "note") return { type: "custom_message", ...headOf(entry), customType: REMOVED_NOTE_TYPE, content: REMOVED_NOTE, display: false } as unknown as T;
	if (erasure.kind === "words") {
		if (entry.type === "context_edit") return { ...entry, replacement: { ...entry.replacement, content: cutContent(entry.replacement?.content, erasure.words) } };
		return { ...entry, message: { ...entry.message, content: cutContent(entry.message?.content, erasure.words) } };
	}
	const bare = withoutReplay(entry.message as { content?: unknown });
	const content = blocksOf(bare.content).filter((block) => !(block.type === "toolCall" && erasure.calls.has(block.id)));
	return content.some((block) => block.type !== "text" || String(block.text ?? "").trim()) ? { ...entry, message: { ...bare, content } } : gone();
}

export const isErased = (entry: StoredEntry): boolean => entry.customType === ERASED_ENTRY_TYPE || entry.customType === REMOVED_NOTE_TYPE || (entry as { kind?: unknown }).kind === ERASED_ENTRY_TYPE;

const NEWLINE = 0x0a;
const SPACE = 0x20;

/**
 * Rewrites the lines `next` gives a new text for, each inside its own bytes, the rest of them spaces. `partial`: the
 * line has no line break yet.
 */
function overwriteLines(path: string, next: (line: Buffer, partial: boolean) => string | null): void {
	let bytes: Buffer;
	try {
		bytes = readFileSync(path);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
		throw error;
	}
	const changes: { at: number; line: Buffer }[] = [];
	for (let start = 0; start < bytes.length; ) {
		const newline = bytes.indexOf(NEWLINE, start);
		const end = newline < 0 ? bytes.length : newline;
		const text = end > start ? next(bytes.subarray(start, end), newline < 0) : null;
		if (text !== null) {
			const line = Buffer.alloc(end - start, SPACE);
			if (Buffer.byteLength(text) > line.length) throw new Error("An erased line does not fit its place");
			line.write(text);
			changes.push({ at: start, line });
		}
		start = end + 1;
	}
	if (changes.length === 0) return;
	const fd = openSync(path, "r+");
	try {
		for (const { at, line } of changes) for (let done = 0; done < line.length; ) done += writeSync(fd, line, done, line.length - done, at + done);
		fsyncSync(fd);
	} finally {
		closeSync(fd);
	}
}

const ENTRY_ID = /"id":"([^"\\]+)"/;
const ID_BYTES = 512;
const parsed = <T>(line: Buffer): T | null => {
	try {
		return JSON.parse(line.toString("utf8")) as T;
	} catch {
		return null;
	}
};

function eraseSession(file: string, plan: ErasePlan, ids: ReadonlySet<string>): void {
	overwriteLines(file, (line) => {
		const id = ENTRY_ID.exec(line.subarray(0, ID_BYTES).toString("latin1"))?.[1] ?? "";
		const erasure = plan.get(id);
		if (!erasure && ![...ids].some((thread) => line.includes(thread))) return null;
		const entry = parsed<StoredEntry>(line);
		// Torn by a crash: no reader can use it, but its words are there.
		if (!entry) return "";
		return erasure && entry.id === id ? JSON.stringify(erasedEntry(entry, erasure)) : null;
	});
	// A rewrite a crash cut short left a whole copy (`slimStoredSession`).
	for (const name of readdirSync(dirname(file))) if (name.startsWith(`${basename(file)}.tmp-`)) rmSync(join(dirname(file), name), { force: true });
}

const WORDED = new Set(["discussion-opened", "discussion-message", "discussion-replied"]);

function eraseRecords(dir: string, ids: ReadonlySet<string>): void {
	overwriteLines(join(dir, INBOX_LOG_FILE), (line) => {
		if (![...ids].some((id) => line.includes(id))) return null;
		const record = parsed<InboxLogRecord>(line);
		if (!record?.discussion || !ids.has(record.discussion.id) || record.discussion.removed) return null;
		return JSON.stringify({ id: record.id, chars: 0, sha256: inboxTextHash(""), discussion: removedDiscussionPart(record.discussion.id), human: true } satisfies InboxLogRecord);
	});
	overwriteLines(join(dir, LEDGER_FILE), (line, partial) => {
		if (![...ids].some((id) => line.includes(id))) return null;
		const record = parsed<LedgerRecord>(line);
		// Another dev3 may be writing the last line right now; a torn one before it is nobody's.
		if (!record) return partial ? null : "";
		if (!WORDED.has(record.type) || !("id" in record) || !ids.has(record.id)) return null;
		return JSON.stringify({ type: "discussion-blank", at: record.at, id: record.id } satisfies LedgerRecord);
	});
}

/** pi's session manager as this module needs it. */
export interface OpenSession {
	fileEntries: StoredEntry[];
	byId: Map<string, StoredEntry>;
	getSessionFile(): string | undefined;
}

export const discussionSource = (dir: string): DiscussionSource => ({ records: readLedger(dir), log: readInboxLog(dir) });

/** The plan done to the entries pi holds: from here on no request carries them. */
export function eraseInMemory(session: OpenSession, plan: ErasePlan): void {
	session.fileEntries.forEach((entry, index) => {
		const erasure = entry.id && plan.get(entry.id);
		if (!entry.id || !erasure) return;
		const erased = erasedEntry(entry, erasure);
		session.fileEntries[index] = erased;
		session.byId.set(entry.id, erased);
	});
}

/**
 * Erases the threads `ids` from an open session and dev3's records beside it. The records go last: until they are
 * gone a crash leaves what a second try needs to find the rest. Hold the task's run lock.
 */
export function eraseDiscussions(dir: string, session: OpenSession, ids: readonly string[]): void {
	const source = discussionSource(dir);
	const threads = new Set(ids);
	const plan = planErase(session.fileEntries, source, threads);
	eraseInMemory(session, plan);
	const file = session.getSessionFile();
	if (file) eraseSession(file, plan, threads);
	finish(dir, source, threads);
}

function finish(dir: string, source: DiscussionSource, ids: ReadonlySet<string>): void {
	removeInboxMessages(dir, [...noticesOf(ids, source)]);
	eraseRecords(dir, ids);
	appendLedger(dir, { type: "discussions-erased", at: new Date().toISOString(), ids: [...ids] });
}

/**
 * Finishes what a crash cut short: threads a stored compaction or a cleanup left out, still in the files. And those of a
 * conversation the user restarted: nothing reads it again, so no compaction of its own will come.
 */
export function eraseLeftOver(dir: string, session: OpenSession, taskId: string): void {
	const source = discussionSource(dir);
	const { records } = source;
	const waiting = new Set([...removedDiscussions(records)].flatMap(([id, { erased }]) => (erased ? [] : [id])));
	if (waiting.size === 0) return;
	const restarted = records.map((record) => record.type).lastIndexOf("new-conversation");
	const old = new Set(records.slice(0, restarted + 1).flatMap((record) => (record.type === "discussion-removed" && waiting.has(record.id) ? [record.id] : [])));
	const compacted = session.fileEntries.flatMap((entry) => (entry.type === "compaction" ? [Date.parse(entry.timestamp ?? "")] : []));
	const due = new Set(records.slice(restarted + 1).flatMap((record) => (record.type === "discussions-left-out" && (record.by === "cleanup" || compacted.some((at) => at >= Date.parse(record.at))) ? record.ids.filter((id) => waiting.has(id)) : [])));
	if (due.size > 0) eraseDiscussions(dir, session, [...due]);
	if (old.size === 0) return;
	for (const name of readdirSync(dir)) {
		const file = join(dir, name);
		if (!isHarnessSessionFile(name, taskId) || file === session.getSessionFile()) continue;
		const entries = readFileSync(file, "utf8").split("\n").flatMap((line) => parsed<StoredEntry>(Buffer.from(line)) ?? []);
		eraseSession(file, planErase(entries, source, old), old);
	}
	finish(dir, source, old);
}

/** Text of a stored user message without the words of threads the user removed, for a reader outside the chat. */
export function hideRemovedWords(dir: string): (text: string) => string {
	const source = discussionSource(dir);
	const waiting = new Set([...removedDiscussions(source.records)].flatMap(([id, { erased }]) => (erased ? [] : [id])));
	if (waiting.size === 0) return (text) => text;
	const find = wordsFinder(waiting, source);
	return (text) => cutWords(text, find(text));
}

export const waitingToErase = (records: readonly LedgerRecord[]): string[] => [...removedDiscussions(records)].flatMap(([id, { erased }]) => (erased ? [] : [id]));

/** `content` without the words of `ids`: for a copy the agent is about to store. */
export const contentWithout = (content: unknown, source: DiscussionSource, ids: ReadonlySet<string>): unknown => {
	const find = wordsFinder(ids, source);
	return cutContent(content, [...new Set(textsOf(content).flatMap(find))]);
};
