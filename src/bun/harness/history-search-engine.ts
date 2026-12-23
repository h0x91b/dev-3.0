/**
 * The searchable text of a chat's session file, and the queries over it. Runs in `workers/harness-search-worker.ts`,
 * never on the host's event loop. The session is append-only, so one forward read fills the index and each later query
 * reads only what was added; the active branch is walked from the newest entry, as the transcript reader does.
 */
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import type { HarnessTranscriptMessage } from "../../shared/harness-conversation";
import { type HarnessHistoryHit, type HarnessHistorySearchResult, HISTORY_SEARCH_PAGE, historyMatcher, historySnippet, MAX_HISTORY_SEARCH_PAGE, type SearchSegment, searchSegments } from "../../shared/harness-history-search";
import { ASK_USER_TOOL, storedAnswer } from "./ask-user";
import { INBOX_LOG_FILE, readInboxLog } from "./inbox";
import { LEDGER_FILE, readLedger } from "./ledger";
import { findHarnessSessionFile, headOf, Line, parseLine, toMessage } from "./transcript";
import { userPartsReader } from "./user-parts";

const CHUNK_BYTES = 1024 * 1024;
/** Characters of message text one session's index keeps; the rest is read back from the file when a query needs it. */
export const INDEX_TEXT_BUDGET = 32_000_000;
const MAX_INDEXES = 2;
/** How long one stretch of matching runs before a newer query or a cancel may get in. */
const SLICE_MS = 12;
const MAX_COUNTED_MATCHES = 999;
/** A message can be stored before the record that says who sent it: this many of the newest are split again. */
const RESPLIT_ENTRIES = 50;
/** Bytes compared to tell an appended file from one pi rewrote in place. */
const STAMP_BYTES = 256;

interface IndexedEntry {
	id: string;
	parentId: string | null;
	/** Set for what can hold text: a message, or an `ask_user` result with the user's answer. */
	role?: "user" | "assistant";
	/** The message whose card shows this one's text. */
	shownIn?: string;
	offset: number;
	length: number;
	/** Null: not kept, or to be split again. */
	segments: SearchSegment[] | null;
	at: string;
}

type Alive = () => boolean;
type UserMessage = Extract<HarnessTranscriptMessage, { role: "user" }>;
type UserParts = (message: UserMessage) => { message: UserMessage; pastes: string[] };

const NO_TIMES = () => new Map<number, Map<number, number>>();
const NO_RESULTS = new Map();
/** Far enough into a line to reach a tool result's name, past a long call id. */
const RESULT_HEAD_BYTES = 2048;
const ASK_USER_RESULT = `"toolName":"${ASK_USER_TOOL}"`;
const breathe = () => new Promise<void>((resolve) => setImmediate(resolve));

function sizeOf(path: string): number {
	try {
		return statSync(path).size;
	} catch {
		return -1;
	}
}

const charsOf = (segments: readonly SearchSegment[]) => segments.reduce((sum, segment) => sum + segment.text.length, 0);

class SessionTextIndex {
	private entries = new Map<string, IndexedEntry>();
	private leaf: IndexedEntry | null = null;
	private offset = 0;
	private inode = -1;
	private headStamp = "";
	private tailStamp = "";
	private chars = 0;
	private branch: IndexedEntry[] | null = null;
	private recordSizes = "";
	private userParts: UserParts = (message) => ({ message, pastes: [] });
	private found: { query: string; hits: { entry: IndexedEntry; matches: number }[] } | null = null;

	constructor(
		private readonly dir: string,
		private readonly file: string,
		private readonly budget: number,
	) {}

	private reset(): void {
		this.entries = new Map();
		this.leaf = null;
		this.offset = 0;
		this.chars = 0;
		this.branch = null;
		this.found = null;
	}

	private stamp(from: number, to: number): string {
		const fd = openSync(this.file, "r");
		try {
			const bytes = Buffer.alloc(Math.max(0, to - from));
			return bytes.subarray(0, readSync(fd, bytes, 0, bytes.length, from)).toString("latin1");
		} finally {
			closeSync(fd);
		}
	}

	private headEnd = () => Math.min(STAMP_BYTES, this.offset);

	private rewritten(size: number, inode: number): boolean {
		if (this.offset === 0) return false;
		if (inode !== this.inode || size < this.offset) return true;
		return this.stamp(0, this.headEnd()) !== this.headStamp || this.stamp(Math.max(0, this.offset - STAMP_BYTES), this.offset) !== this.tailStamp;
	}

	/** Who sent each message is in dev3's own records beside the session, read again only when they grew. */
	private refreshUserParts(): void {
		const sizes = `${sizeOf(join(this.dir, LEDGER_FILE))}:${sizeOf(join(this.dir, INBOX_LOG_FILE))}`;
		if (sizes === this.recordSizes) return;
		this.recordSizes = sizes;
		this.userParts = userPartsReader(readLedger(this.dir), readInboxLog(this.dir));
		this.found = null;
		const users = this.messages().filter((entry) => entry.role === "user");
		for (const entry of users.slice(-RESPLIT_ENTRIES)) {
			if (entry.segments) this.chars -= charsOf(entry.segments);
			entry.segments = null;
		}
	}

	/** Reads what was appended since the last query. False when the query was dropped on the way; the next continues. */
	private async refresh(alive: Alive): Promise<boolean> {
		const { size, ino } = statSync(this.file);
		if (this.rewritten(size, ino)) this.reset();
		this.inode = ino;
		this.refreshUserParts();
		if (size <= this.offset) return alive();
		const file = await open(this.file, "r");
		try {
			let position = this.offset;
			let pieces: Buffer[] = [];
			while (position < size) {
				const chunk = Buffer.alloc(Math.min(CHUNK_BYTES, size - position));
				const { bytesRead } = await file.read(chunk, 0, chunk.length, position);
				if (bytesRead === 0) break;
				position += bytesRead;
				let start = 0;
				for (let newline = chunk.indexOf(0x0a); newline >= 0 && newline < bytesRead; newline = chunk.indexOf(0x0a, start)) {
					if (newline > start) pieces.push(chunk.subarray(start, newline));
					if (pieces.length > 0) this.add(new Line(pieces), this.offset, pieces.reduce((sum, piece) => sum + piece.length, 0));
					pieces = [];
					start = newline + 1;
					this.offset = position - bytesRead + start;
				}
				if (start < bytesRead) pieces.push(chunk.subarray(start, bytesRead));
				if (!alive()) return false;
			}
			return true;
		} finally {
			await file.close();
			this.headStamp = this.stamp(0, this.headEnd());
			this.tailStamp = this.stamp(Math.max(0, this.offset - STAMP_BYTES), this.offset);
			this.branch = null;
			this.found = null;
		}
	}

	private add(line: Line, offset: number, length: number): void {
		const { head } = headOf(line);
		if (!head || head.type === "session") return;
		const mayTalk =
			head.type === "message" &&
			(head.role === undefined || head.role === "user" || head.role === "assistant" || (head.role === "toolResult" && line.prefix(RESULT_HEAD_BYTES).includes(ASK_USER_RESULT)));
		const entry: IndexedEntry = { id: head.id, parentId: head.parentId, offset, length, segments: null, at: "" };
		if (mayTalk) this.read(entry, line);
		this.entries.set(entry.id, entry);
		this.leaf = entry;
	}

	/** Fills an entry from its line; keeps the text while the budget has room, and returns it either way. */
	private read(entry: IndexedEntry, line: Line): SearchSegment[] {
		const stored = parseLine(line, true);
		if (stored?.message?.role === "toolResult") return this.readAnswer(entry, stored);
		const message = stored ? toMessage(stored, NO_RESULTS, NO_TIMES) : null;
		if (message?.role !== "user" && message?.role !== "assistant") return [];
		entry.role = message.role;
		entry.at = message.at;
		const split = message.role === "user" ? this.userParts(message) : { message, pastes: [] };
		return this.keep(entry, searchSegments(split.message, split.pastes));
	}

	private readAnswer(entry: IndexedEntry, stored: NonNullable<ReturnType<typeof parseLine>>): SearchSegment[] {
		const text = storedAnswer(stored.message ?? {});
		let asked = this.entries.get(entry.parentId ?? "");
		while (asked && asked.role !== "assistant") asked = this.entries.get(asked.parentId ?? "");
		if (!text?.trim() || !asked) return [];
		entry.role = "user";
		entry.at = stored.timestamp ?? "";
		entry.shownIn = asked.id;
		return this.keep(entry, [{ text, speaker: "you" }]);
	}

	private keep(entry: IndexedEntry, segments: SearchSegment[]): SearchSegment[] {
		const chars = charsOf(segments);
		if (this.chars + chars <= this.budget) {
			this.chars += chars;
			entry.segments = segments;
		}
		return segments;
	}

	private segmentsOf(entry: IndexedEntry): SearchSegment[] {
		if (entry.segments) return entry.segments;
		const fd = openSync(this.file, "r");
		try {
			const bytes = Buffer.alloc(entry.length);
			readSync(fd, bytes, 0, entry.length, entry.offset);
			return this.read(entry, new Line([bytes]));
		} finally {
			closeSync(fd);
		}
	}

	/** The active branch's messages, oldest first: an edited-away branch is not in the chat any more. */
	private messages(): IndexedEntry[] {
		if (this.branch) return this.branch;
		const newestFirst: IndexedEntry[] = [];
		for (let entry = this.leaf; entry; entry = entry.parentId === null ? null : (this.entries.get(entry.parentId) ?? null)) if (entry.role) newestFirst.push(entry);
		return (this.branch = newestFirst.reverse());
	}

	private async match(query: string, matcher: RegExp, alive: Alive): Promise<{ entry: IndexedEntry; matches: number }[] | null> {
		if (this.found?.query === query) return this.found.hits;
		const hits: { entry: IndexedEntry; matches: number }[] = [];
		let sliceEnd = performance.now() + SLICE_MS;
		for (const entry of this.messages()) {
			let matches = 0;
			for (const { text } of this.segmentsOf(entry)) {
				matcher.lastIndex = 0;
				while (matches < MAX_COUNTED_MATCHES && matcher.exec(text)) matches++;
			}
			if (matches > 0) hits.push({ entry, matches });
			if (performance.now() < sliceEnd) continue;
			await breathe();
			if (!alive()) return null;
			sliceEnd = performance.now() + SLICE_MS;
		}
		this.found = { query, hits };
		return hits;
	}

	async search(query: string, start: number | undefined, limit: number, alive: Alive): Promise<{ total: number; start: number; hits: HarnessHistoryHit[] } | null> {
		if (!(await this.refresh(alive))) return null;
		const matcher = historyMatcher(query);
		if (!matcher) return { total: 0, start: 0, hits: [] };
		const found = await this.match(query, matcher, alive);
		if (!found) return null;
		const from = Math.min(Math.max(0, start ?? found.length - limit), found.length);
		return {
			total: found.length,
			start: from,
			hits: found.slice(from, from + limit).map(({ entry, matches }, index) => this.hit(entry, matches, from + index, matcher)),
		};
	}

	private hit(entry: IndexedEntry, matches: number, rank: number, matcher: RegExp): HarnessHistoryHit {
		const base = { rank, entryId: entry.shownIn ?? entry.id, at: entry.at, matches };
		for (const { text, speaker, from, pasted } of this.segmentsOf(entry)) {
			matcher.lastIndex = 0;
			const match = matcher.exec(text);
			if (match) return { ...base, speaker, ...(from ? { from } : {}), ...(pasted ? { pasted } : {}), ...historySnippet(text, match.index, match[0].length) };
		}
		return { ...base, speaker: entry.role === "user" ? "you" : "agent", before: "", match: "", after: "" };
	}
}

export interface HistorySearchJob {
	view: string;
	/** The chat's own folder and session id, as the host resolved them: never a path a client sent. */
	dir: string;
	sessionId: string;
	query: string;
	start?: number;
	limit?: number;
}

/** Queries in turn over a few sessions' indexes. A view's newer query or its cancel ends its older one early. */
export class HistorySearchEngine {
	private readonly indexes = new Map<string, SessionTextIndex>();
	private readonly current = new Map<string, { key: string; waiting: number }>();
	private tail: Promise<unknown> = Promise.resolve();

	constructor(private readonly budget = INDEX_TEXT_BUDGET) {}

	cancel(view: string): void {
		this.current.delete(view);
	}

	search(job: HistorySearchJob): Promise<HarnessHistorySearchResult> {
		const key = `${job.sessionId}\n${job.query}`;
		let token = this.current.get(job.view);
		// Pages of one query do not end each other.
		if (token?.key !== key) this.current.set(job.view, (token = { key, waiting: 0 }));
		const mine = token;
		mine.waiting++;
		const alive = () => this.current.get(job.view) === mine;
		const run = this.tail.then(() => (alive() ? this.run(job, alive) : { status: "superseded" as const }));
		this.tail = run.catch(() => {});
		return run.finally(() => {
			if (--mine.waiting === 0 && alive()) this.current.delete(job.view);
		});
	}

	private async run(job: HistorySearchJob, alive: Alive): Promise<HarnessHistorySearchResult> {
		const file = findHarnessSessionFile(job.dir, job.sessionId);
		if (!file) return { status: "ok", sessionId: job.sessionId, total: 0, start: 0, hits: [] };
		const index = this.indexes.get(file) ?? new SessionTextIndex(job.dir, file, this.budget);
		this.indexes.delete(file);
		this.indexes.set(file, index);
		if (this.indexes.size > MAX_INDEXES) this.indexes.delete(this.indexes.keys().next().value as string);
		const limit = Math.min(Math.max(1, Math.floor(job.limit ?? HISTORY_SEARCH_PAGE)), MAX_HISTORY_SEARCH_PAGE);
		const page = await index.search(job.query, job.start === undefined ? undefined : Math.floor(job.start), limit, alive);
		return page ? { status: "ok", sessionId: job.sessionId, ...page } : { status: "superseded" };
	}
}
