/**
 * A harness task's on-disk inbox (design D3, H4a-2): one file per message dev3 delivers to the
 * agent. The run-lock holder drains it as one turn. The turn's `run-start` names the messages it
 * took and its `run-end` says whether pi got them, so a message pi had is never sent twice and
 * one a turn could not deliver (refused, failed before the prompt) waits for the next turn.
 */
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type HarnessAgentMessagePart, type HarnessQuestionPart, type HarnessPromptImage, type HarnessCommandPart, type HarnessCommandsRunningPart, type HarnessSubagentPart, type HarnessSubagentRestartPart, HarnessSubagentWaitsPart, MAX_MESSAGE_CHARS, MAX_PROMPT_IMAGES, MAX_PROMPT_IMAGES_BYTES } from "../../shared/harness-conversation";
import type { HarnessDiscussionPart } from "../../shared/harness-discussions";
import { traceBlocking } from "../stall-breadcrumbs";
import type { LedgerRecord, PromptPiece } from "./ledger";
import { folderNames } from "./unchanged-read";
import { OWN_AGENT_FULL_NAME } from "../../shared/own-agent-name";

export const INBOX_DIR = "inbox";
/** One line per queued message: what the view needs to show who sent it, kept after its file goes. */
export const INBOX_LOG_FILE = "messages.jsonl";
/** Past either bound a new message is refused, so a task nothing drains cannot fill the disk. */
export const MAX_INBOX_MESSAGES = 50;
export const MAX_INBOX_BYTES = 2_000_000;
/**
 * What another agent, a hand-off or a description can deliver in one message, and one turn takes from the inbox: below
 * the user's own limit, so traffic nobody typed cannot fill a turn with a megabyte.
 */
export const MAX_INBOX_MESSAGE_CHARS = 100_000;
/** An unreadable file older than this is no longer being written: it is dropped, not skipped forever. */
export const TORN_INBOX_FILE_MS = 5 * 60_000;
/**
 * The user's own queued messages and steers have the composer's limits, not the traffic bound above, and their own
 * count and size bound: images make them large, and the user can always see and delete them.
 */
export const MAX_USER_INBOX_MESSAGES = 20;
export const MAX_USER_INBOX_BYTES = 64 * 1024 * 1024;
/** Per task: the order the queue goes in and whether it goes as one turn. Rewritten in place, never renamed. */
export const QUEUE_FILE = "queue.json";

export interface InboxMessage {
	id: string;
	at: string;
	/** When the user last reworded it while it waited; `at` stays the time it was queued. */
	edited?: string;
	/** What goes to the model: for the user's own message, the typed text and its pastes as `composePrompt` built them. */
	text: string;
	/** The user typed it (a queued message or a steer); absent for traffic dev3 delivers. */
	from?: "user";
	/** dev3 wrote the text and the user only sent it, so none of it counts as their words. An edit drops this. */
	composed?: true;
	images?: HarnessPromptImage[];
	/** How `text` was built from typed and pasted text, when it carries pastes. */
	pieces?: PromptPiece[];
	/** The user sent it while a restart kept turns from starting: until a run takes it, a stopped or failed run does not hold it. */
	sent?: true;
	/** The user sent it (Enter, a review), not queued it with Tab: a running turn takes it as soon as it takes steers. */
	now?: true;
	/** A notice of dev3's that no running turn needs: it goes with the next turn, never into this one. */
	afterTurn?: true;
	/** What such a notice reports on, e.g. one PR: a newer one replaces it while it waits. */
	about?: string;
}

/**
 * What dev3 recorded when it queued a message: its trimmed length and hash, so the view can find exactly this
 * text in pi's stored prompt, and its sender when another agent sent it. The only source of a traffic card.
 */
export interface InboxLogRecord {
	id: string;
	chars: number;
	sha256: string;
	origin?: HarnessAgentMessagePart;
	/** The user's own message: its pieces, when it carries pastes (a later record for the same id is an edit). */
	user?: true;
	/** dev3's notice about one of the agent's own questions (`questions.ts`): never a row of the queue. */
	question?: HarnessQuestionPart;
	/** The user's message in a discussion beside a reply (`discussions.ts`): never a row of the queue either. */
	discussion?: HarnessDiscussionPart;
	/** A finished subagent's result (`subagent-state.ts`): never a row of the queue either. */
	subagent?: HarnessSubagentPart;
	/** An ended background command (`command-state.ts`): never a row of the queue either. */
	command?: HarnessCommandPart;
	/** A reminder of the ones that still run: never a row of the queue either. */
	commandsRunning?: HarnessCommandsRunningPart;
	/** The user's Restart of a failed one: never a row of the queue either. */
	subagentRestart?: HarnessSubagentRestartPart;
	/** One that waits for the user to choose who runs it: never a row of the queue either. */
	subagentWaits?: HarnessSubagentWaitsPart;
	/** The user's own act in a notice; an older dev3 also marked their reviews so. */
	human?: true;
	pieces?: PromptPiece[];
	/** How many images the user's own message carries; an older dev3 recorded none. */
	images?: number;
}

/** What dev3 tells the agent outside the queue: for the user, or about a subagent or a background command. */
export type HarnessNoticePart = HarnessQuestionPart | HarnessDiscussionPart | HarnessSubagentPart | HarnessSubagentRestartPart | HarnessSubagentWaitsPart | HarnessCommandPart | HarnessCommandsRunningPart;

export const noticePartOf = (record: InboxLogRecord | undefined): HarnessNoticePart | undefined => record?.question ?? record?.discussion ?? record?.subagent ?? record?.subagentRestart ?? record?.subagentWaits ?? record?.command ?? record?.commandsRunning;

function noticeRecord(part: HarnessNoticePart): Partial<InboxLogRecord> {
	if (part.kind === "subagent") return { subagent: part };
	if (part.kind === "command") return { command: part };
	if (part.kind === "commands-running") return { commandsRunning: part };
	if (part.kind === "subagent-restart") return { subagentRestart: part, human: true };
	if (part.kind === "subagent-waits") return { subagentWaits: part };
	if (part.kind === "discussion") return { discussion: part, human: true };
	return { question: part, ...(part.event === "answered" ? { human: true as const } : {}) };
}

export function inboxTextHash(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

interface ParsedLog {
	/** The file's inode, size and write time: the parse holds while they are these. */
	stamp: string;
	bytes: number;
	records: Map<string, InboxLogRecord>;
}

/** Log file bytes whose records stay in memory, over all chats; the least recently read go first, never the one just read. */
const KEPT_LOG_BYTES = 8 * 1024 * 1024;
const parsedLogs = new Map<string, ParsedLog>();
let keptLogBytes = 0;

function forgetLog(path: string): void {
	keptLogBytes -= parsedLogs.get(path)?.bytes ?? 0;
	parsedLogs.delete(path);
}

function keepLog(path: string, log: ParsedLog, limit: number): void {
	forgetLog(path);
	parsedLogs.set(path, log);
	keptLogBytes += log.bytes;
	for (const oldest of parsedLogs.keys()) {
		if (keptLogBytes <= limit || oldest === path) return;
		forgetLog(oldest);
	}
}

/** The recorded messages by id; a torn or unknown line is skipped. Shared between callers: read only. */
export function readInboxLog(dir: string, limit = KEPT_LOG_BYTES): Map<string, InboxLogRecord> {
	return traceBlocking("harness inbox read", () => readRecords(dir, limit));
}

function readRecords(dir: string, limit: number): Map<string, InboxLogRecord> {
	const path = join(dir, INBOX_LOG_FILE);
	const records = new Map<string, InboxLogRecord>();
	// Before the read: what is written meanwhile changes the stamp and is read next time.
	const stat = statSync(path, { bigint: true, throwIfNoEntry: false });
	if (!stat) {
		forgetLog(path);
		return records;
	}
	const stamp = `${stat.ino}:${stat.size}:${stat.mtimeNs}`;
	const known = parsedLogs.get(path);
	if (known?.stamp === stamp) {
		keepLog(path, known, limit);
		return known.records;
	}
	for (const line of readFileSync(path, "utf8").split("\n")) {
		if (!line.trim()) continue;
		try {
			const record = JSON.parse(line) as InboxLogRecord;
			if (typeof record?.id === "string" && typeof record.chars === "number" && typeof record.sha256 === "string") records.set(record.id, record);
		} catch {
			// Torn by a crash mid-append.
		}
	}
	keepLog(path, { stamp, bytes: Number(stat.size), records }, limit);
	return records;
}

export class HarnessInboxFullError extends Error {
	constructor(readonly queued: number) {
		super(`the queue of the task's agent (${OWN_AGENT_FULL_NAME.en}) is full: ${queued} messages wait unread. Nothing was sent. Wait until the agent has read them, then send what still matters as one message`);
		this.name = "HarnessInboxFullError";
	}
}

function logRecord(message: InboxMessage, origin?: HarnessAgentMessagePart): InboxLogRecord {
	const sent = message.text.trim();
	return {
		id: message.id,
		chars: sent.length,
		sha256: inboxTextHash(sent),
		...(origin ? { origin } : {}),
		...(message.from === "user" ? { user: true as const, ...(message.pieces?.length ? { pieces: message.pieces } : {}), ...(message.images?.length ? { images: message.images.length } : {}) } : {}),
	};
}

function inboxPath(dir: string): string {
	return join(dir, INBOX_DIR);
}

const STAMP_DIGITS = 15;
const FILE_NAME = new RegExp(`^\\d{${STAMP_DIGITS}}-(.+)\\.json$`);

function inboxFileName(stamp: number, id: string): string {
	return `${String(stamp).padStart(STAMP_DIGITS, "0")}-${id}.json`;
}

/** The message id an inbox file name carries, or null for a file that is not a message. */
export function inboxFileId(name: string): string | null {
	return FILE_NAME.exec(name)?.[1] ?? null;
}

function inboxFiles(dir: string): string[] {
	const path = inboxPath(dir);
	return folderNames(path, () => {
		try {
			return readdirSync(path).filter((name) => inboxFileId(name) !== null).sort();
		} catch {
			return [];
		}
	});
}

/** Strictly increasing in this process, so two messages within one millisecond keep their order. */
let lastStamp = 0;

/**
 * Queues `text`; the name sorts by arrival, and an exclusive create never overwrites another message.
 * `first` puts it ahead of everything already waiting (a task's description, decision B). `user` files the user's own
 * message, under the composer's limits instead of the traffic bound. `read` names what the running turn has read, which
 * waits for nothing and fills no bound though its file stays until the turn ends. `id` is the sender's own, for a repeatable delivery.
 */
export function enqueueInbox(
	dir: string,
	text: string,
	options: { id?: string; now?: Date; first?: boolean; origin?: HarnessAgentMessagePart; read?: ReadonlySet<string>; afterTurn?: { about?: string }; user?: { images?: HarnessPromptImage[]; pieces?: PromptPiece[]; composed?: true; sent?: boolean; now?: boolean } } = {},
): InboxMessage {
	const now = options.now ?? new Date();
	const files = inboxFiles(dir);
	const log = readInboxLog(dir);
	const own = options.user !== undefined;
	let bytes = Buffer.byteLength(text) + (options.user?.images ?? []).reduce((sum, image) => sum + image.data.length, 0);
	let count = 0;
	for (const name of files) {
		// Each bound counts its own kind: the user's images never starve traffic, nor traffic the user.
		const filed = inboxFileId(name) ?? "";
		if ((log.get(filed)?.user === true) !== own || options.read?.has(filed)) continue;
		count++;
		try {
			bytes += statSync(join(inboxPath(dir), name)).size;
		} catch {
			// Taken meanwhile.
		}
	}
	const full = own ? count >= MAX_USER_INBOX_MESSAGES || bytes > MAX_USER_INBOX_BYTES : count >= MAX_INBOX_MESSAGES || bytes > MAX_INBOX_BYTES;
	if (full) throw new HarnessInboxFullError(count);
	const message: InboxMessage = {
		id: options.id ?? randomUUID(),
		at: now.toISOString(),
		text,
		...(own ? { from: "user" as const, ...(options.user?.images?.length ? { images: options.user.images } : {}), ...(options.user?.pieces?.length ? { pieces: options.user.pieces } : {}), ...(options.user?.composed ? { composed: true as const } : {}), ...(options.user?.sent ? { sent: true as const } : {}), ...(options.user?.now ? { now: true as const } : {}) } : {}),
		...(options.afterTurn ? { afterTurn: true as const, ...(options.afterTurn.about ? { about: options.afterTurn.about } : {}) } : {}),
	};
	mkdirSync(inboxPath(dir), { recursive: true });
	// Recorded before the message exists: a message with no record would show as plain text, never the reverse.
	appendFileSync(join(dir, INBOX_LOG_FILE), `${JSON.stringify(logRecord(message, options.origin))}\n`);
	let stamp = 0;
	if (!options.first) stamp = lastStamp = Math.max(now.getTime(), lastStamp + 1);
	writeFileSync(join(inboxPath(dir), inboxFileName(stamp, message.id)), JSON.stringify(message), { flag: "wx" });
	return message;
}

/**
 * Files a notice under its own id, whatever the queue holds: the user's answer never bounces off a full inbox.
 * Filing it again changes nothing unless its text did: then the same file holds the new one.
 */
export function fileNotice(dir: string, id: string, text: string, part: HarnessNoticePart, now = new Date()): InboxMessage {
	const filed = readInboxMessage(dir, id);
	if (filed?.text === text) return filed;
	const message: InboxMessage = { id, at: filed?.at ?? now.toISOString(), text };
	mkdirSync(inboxPath(dir), { recursive: true });
	const record: InboxLogRecord = { ...logRecord(message), ...noticeRecord(part) };
	appendFileSync(join(dir, INBOX_LOG_FILE), `${JSON.stringify(record)}\n`);
	const path = filed && inboxFileOf(dir, id);
	if (path) {
		writeFileSync(path, JSON.stringify(message));
		return message;
	}
	const stamp = (lastStamp = Math.max(now.getTime(), lastStamp + 1));
	writeFileSync(join(inboxPath(dir), inboxFileName(stamp, id)), JSON.stringify(message), { flag: "wx" });
	return message;
}

/** The ids of the messages filed now: one directory read, cheap enough to repeat while a turn runs. */
export function inboxFileIds(dir: string): string[] {
	return inboxFiles(dir).map((name) => inboxFileId(name) as string);
}

function inboxFileOf(dir: string, id: string): string | null {
	const name = inboxFiles(dir).find((each) => inboxFileId(each) === id);
	return name ? join(inboxPath(dir), name) : null;
}

/** One waiting message as filed, or null when it is gone or unreadable. */
export function readInboxMessage(dir: string, id: string): InboxMessage | null {
	const path = inboxFileOf(dir, id);
	if (!path) return null;
	try {
		const parsed = JSON.parse(readFileSync(path, "utf8")) as InboxMessage;
		return parsed?.id === id && typeof parsed.text === "string" ? parsed : null;
	} catch {
		return null;
	}
}

/** The user's edit of their queued message: its file is rewritten in place and a new log record follows the old one. */
export function rewriteInboxMessage(dir: string, message: InboxMessage): void {
	const path = inboxFileOf(dir, message.id);
	if (!path) throw new Error("That queued message was already sent");
	appendFileSync(join(dir, INBOX_LOG_FILE), `${JSON.stringify(logRecord(message))}\n`);
	writeFileSync(path, JSON.stringify(message));
}

export interface QueueSettings {
	/** Message ids in the order they go; ids it does not name follow in arrival order. */
	order: string[];
	/** The queue goes as one turn (the default), or one turn per message. */
	together: boolean;
}

export function readQueueSettings(dir: string): QueueSettings {
	try {
		const parsed = JSON.parse(readFileSync(join(dir, QUEUE_FILE), "utf8")) as Partial<QueueSettings>;
		const order = Array.isArray(parsed.order) ? parsed.order.filter((id): id is string => typeof id === "string") : [];
		return { order, together: parsed.together !== false };
	} catch {
		return { order: [], together: true };
	}
}

export function writeQueueSettings(dir: string, settings: QueueSettings): void {
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, QUEUE_FILE), JSON.stringify(settings));
}

/** `messages` in queue order: the ones `order` names first, as it names them, then the rest as they arrived. */
export function inQueueOrder<T extends { id: string }>(messages: readonly T[], order: readonly string[]): T[] {
	const rank = new Map(order.map((id, index) => [id, index]));
	return messages
		.map((message, arrival) => ({ message, arrival, rank: rank.get(message.id) ?? Number.POSITIVE_INFINITY }))
		.sort((a, b) => a.rank - b.rank || a.arrival - b.arrival)
		.map(({ message }) => message);
}

/**
 * What the ledger says about queued messages: `taken` ones are not sent again; `settled` ones belong
 * to a turn that has ended, so their files can go. A run with no `run-end` may still be running, or
 * died with dev3 not knowing whether pi had them: taken, at most once, until `returnLostSteers` finds pi never did.
 */
export function inboxLedgerState(records: readonly LedgerRecord[]): { taken: Set<string>; settled: Set<string> } {
	const ends = new Map<string, Extract<LedgerRecord, { type: "run-end" }>>();
	for (const record of records) if (record.type === "run-end") ends.set(record.runId, record);
	const returned = new Set(records.flatMap((record) => (record.type === "steers-returned" ? record.inbox.map((id) => `${record.runId} ${id}`) : [])));
	const taken = new Set<string>();
	const settled = new Set<string>();
	for (const record of records) {
		if (record.type === "steer") {
			// pi never took it: it waits in the queue again, like a message whose turn never reached the prompt.
			const end = ends.get(record.runId);
			if (end?.steersUndelivered?.includes(record.inbox) || returned.has(`${record.runId} ${record.inbox}`)) continue;
			taken.add(record.inbox);
			if (end) settled.add(record.inbox);
			continue;
		}
		if (record.type !== "run-start" || !record.inbox) continue;
		const end = ends.get(record.runId);
		if (end?.promptSent === false) continue;
		for (const id of record.inbox) {
			if (returned.has(`${record.runId} ${id}`)) continue;
			taken.add(id);
			if (end) settled.add(id);
		}
	}
	return { taken, settled };
}

export type InboxDrop = { id: string | null; reason: "unreadable" | "oversized" | "overWindow"; bytes: number };

/**
 * The waiting messages in arrival order. A taken message is never returned, and its file goes once its
 * turn has ended. A file still being written is skipped; one unreadable past `TORN_INBOX_FILE_MS`, or
 * one longer than `maxChars`, is dropped through `onDrop` so it cannot hold up the queue behind it.
 */
export function readInbox(
	dir: string,
	records: readonly LedgerRecord[],
	options: { maxChars?: number; now?: number; onDrop?: (drop: InboxDrop) => void } = {},
): InboxMessage[] {
	const { taken, settled } = inboxLedgerState(records);
	const now = options.now ?? Date.now();
	const waiting: InboxMessage[] = [];
	const seen = new Set<string>();
	for (const name of inboxFiles(dir)) {
		const path = join(inboxPath(dir), name);
		const id = inboxFileId(name);
		// Two dev3 processes may file one scheduled message at the same moment: it is still one message.
		if (id && seen.has(id)) continue;
		if (id && taken.has(id)) {
			if (settled.has(id)) rmSync(path, { force: true });
			continue;
		}
		let message: InboxMessage | null = null;
		let bytes = 0;
		try {
			const raw = readFileSync(path, "utf8");
			bytes = Buffer.byteLength(raw);
			const parsed = JSON.parse(raw) as InboxMessage;
			if (typeof parsed?.id === "string" && typeof parsed.text === "string") message = parsed;
		} catch {
			// Being written, or torn by a crash.
		}
		if (!message) {
			let age = 0;
			try {
				age = now - statSync(path).mtimeMs;
			} catch {
				continue;
			}
			if (age > TORN_INBOX_FILE_MS) {
				rmSync(path, { force: true });
				options.onDrop?.({ id, reason: "unreadable", bytes });
			}
			continue;
		}
		const limit = message.from === "user" ? MAX_MESSAGE_CHARS : options.maxChars;
		if (limit !== undefined && message.text.trim().length > limit) {
			rmSync(path, { force: true });
			options.onDrop?.({ id: message.id, reason: "oversized", bytes });
			continue;
		}
		seen.add(message.id);
		waiting.push(message);
	}
	return waiting;
}

/**
 * The messages one turn takes, in queue order, at least one: as many as fit in `maxChars` together, traffic nobody typed
 * within `maxTrafficChars`, and their images within one message's limits. Only the head when the queue goes one by one.
 */
export function inboxBatch(messages: InboxMessage[], maxChars: number, options: { together?: boolean; maxTrafficChars?: number } = {}): InboxMessage[] {
	const batch: InboxMessage[] = [];
	let size = 0;
	let traffic = 0;
	let images = 0;
	let imageBytes = 0;
	for (const message of messages) {
		const chars = message.text.trim().length;
		const added = chars + (batch.length ? INBOX_SEPARATOR.length : 0);
		const own = message.from === "user";
		const pictures = message.images ?? [];
		const pictureBytes = pictures.reduce((sum, image) => sum + image.data.length, 0);
		if (batch.length) {
			if (options.together === false || size + added > maxChars) break;
			if (!own && options.maxTrafficChars !== undefined && traffic + chars > options.maxTrafficChars) break;
			if (images + pictures.length > MAX_PROMPT_IMAGES || imageBytes + pictureBytes > (MAX_PROMPT_IMAGES_BYTES * 4) / 3) break;
		}
		batch.push(message);
		size += added;
		if (!own) traffic += chars;
		images += pictures.length;
		imageBytes += pictureBytes;
	}
	return batch;
}

export const INBOX_SEPARATOR = "\n\n";

export function inboxPrompt(batch: InboxMessage[]): string {
	return batch.map((message) => message.text.trim()).join(INBOX_SEPARATOR);
}

/** Removes the files of messages a turn delivered to pi. */
export function removeInboxMessages(dir: string, ids: readonly string[]): void {
	if (ids.length === 0) return;
	const wanted = new Set(ids);
	for (const name of inboxFiles(dir)) {
		const id = inboxFileId(name);
		if (id && wanted.has(id)) rmSync(join(inboxPath(dir), name), { force: true });
	}
}
