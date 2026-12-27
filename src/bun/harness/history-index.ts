/**
 * Where each entry of a session file starts, so a page deep in a long chat reads its own lines and no others. Built by
 * one pass over the file's line heads the first time a chat is paged, then extended by what pi appended since.
 * It holds ids and offsets, never message text, and only for the few chats paged last.
 */
import { type FileHandle, open } from "node:fs/promises";
import { dirname } from "node:path";
import type { HarnessTranscriptMessage } from "../../shared/harness-conversation";
import { type HistoryAnchor, MAX_PAGE_MESSAGES } from "../../shared/harness-history";
import { OFFER_TOOL } from "../../shared/message-offers";
import { PERMISSION_TOOL } from "../../shared/permission-requests";
import { APPROVAL_MESSAGE_TYPE } from "./approvals";
import { ASK_USER_TOOL } from "./ask-user";
import { IMAGES_LEFT_OUT_TYPE } from "./image-refusal";
import { FOLD_ENTRY_TYPE, isBlockFoldRecord, isTopicFoldRecord } from "./context-fold";
import { headOf, Line, type NewerMarks, parseLine, readBranchLines } from "./transcript";
import { fitTranscriptBudget } from "./tool-view";

const SCAN_BYTES = 1024 * 1024;
const MAX_INDEXED_FILES = 3;
/** A page stops adding messages past this many stored bytes: one huge message is a page of its own. */
const PAGE_BYTES = 1_000_000;
/** Tool and thinking bodies one page carries whole; the rest are shortened, as in the newest messages. */
const PAGE_BODY_BUDGET = 400_000;
/** Far enough into a line to reach a tool result's name, past a long call id. */
const RESULT_HEAD_BYTES = 2048;
const ASK_USER_RESULT = `"toolName":"${ASK_USER_TOOL}"`;
const TEXT_BLOCK = '"type":"text"';
const CARD_RESULTS = [OFFER_TOOL, PERMISSION_TOOL].map((tool) => `"toolName":"${tool}"`);

interface Entry {
	id: string;
	parentId: string | null;
	offset: number;
	length: number;
	/** It may show as a message of its own. */
	shows: boolean;
	/** It shows words, not only a folded step of tool calls: a page is counted in these. */
	words: boolean;
	reply: boolean;
	/** It may hold the human's own words: a user-role message, or the result of an `ask_user` call. */
	user?: "message" | "answer";
	/** The result of a call that put a card for the user in the chat: the card's id, null until its line is read. */
	card?: { id: string | null };
	/** The entries a context edit or a fold marks. */
	marks?: { kind: "edit" | "fold"; targets: string[] };
}

class SessionIndex {
	entries: Entry[] = [];
	private byId = new Map<string, number>();
	/** Entry numbers from the root to the newest entry. */
	branch: number[] = [];
	/** Each entry's place on the branch. */
	private at = new Map<number, number>();
	/** Entries whose parent the file does not hold: what came between was lost. */
	private gaps = new Set<number>();
	private end = 0;
	private inode = 0;

	constructor(readonly path: string) {}

	async refresh(file: FileHandle): Promise<void> {
		const { size, ino } = await file.stat();
		if (ino !== this.inode || size < this.end || !(await this.stillHolds(file))) this.reset(ino);
		if (size > this.end) await this.scan(file, size);
	}

	private reset(inode: number): void {
		this.entries = [];
		this.byId.clear();
		this.branch = [];
		this.at.clear();
		this.gaps.clear();
		this.end = 0;
		this.inode = inode;
	}

	/** pi rewrites an old session in place when it migrates it: the last known entry has then moved. */
	private async stillHolds(file: FileHandle): Promise<boolean> {
		const last = this.entries[this.entries.length - 1];
		if (!last) return true;
		return headOf(await readLine(file, last)).head?.id === last.id;
	}

	private async scan(file: FileHandle, size: number): Promise<void> {
		let position = this.end;
		let unfinished: Buffer[] = [];
		let start = this.end;
		while (position < size) {
			const chunk = Buffer.alloc(Math.min(SCAN_BYTES, size - position));
			const { bytesRead } = await file.read(chunk, 0, chunk.length, position);
			if (bytesRead === 0) break;
			let from = 0;
			for (let newline = chunk.indexOf(0x0a, from); newline >= 0 && newline < bytesRead; newline = chunk.indexOf(0x0a, from)) {
				const pieces = [...unfinished, chunk.subarray(from, newline)].filter((piece) => piece.length > 0);
				unfinished = [];
				if (pieces.length > 0) this.add(new Line(pieces), start, position + newline - start);
				from = newline + 1;
				start = position + from;
			}
			if (from < bytesRead) unfinished.push(chunk.subarray(from, bytesRead));
			position += bytesRead;
		}
		// A last line without its newline is still being written: the next refresh reads it again.
		this.end = start;
		this.follow();
	}

	private add(line: Line, offset: number, length: number): void {
		const { head, parsed } = headOf(line);
		if (!head || head.type === "session") return;
		const entry: Entry = { id: head.id, parentId: head.parentId, offset, length, shows: false, words: false, reply: false };
		if (head.type === "message") {
			const role = head.role ?? (parsed ?? parseLine(line, true))?.message?.role;
			entry.reply = role === "assistant";
			entry.shows = role === "user" || role === "assistant";
			if (role === "user") entry.user = "message";
			else if (role === "toolResult") {
				const start = line.prefix(RESULT_HEAD_BYTES);
				if (start.includes(ASK_USER_RESULT)) entry.user = "answer";
				else if (CARD_RESULTS.some((result) => start.includes(result))) entry.card = { id: null };
			}
		} else if (head.type === "compaction") entry.shows = true;
		else if (head.type === "custom_message") {
			const type = (parsed ?? parseLine(line, true))?.customType;
			entry.shows = type === APPROVAL_MESSAGE_TYPE || type === IMAGES_LEFT_OUT_TYPE || type === "dev3-crash-continuation";
		} else if (head.type === "context_edit") {
			const target = (parsed ?? parseLine(line, true))?.targetId;
			if (typeof target === "string") entry.marks = { kind: "edit", targets: [target] };
		} else if (head.type === "custom" && line.whole().includes(`"${FOLD_ENTRY_TYPE}"`)) {
			const record = parsed ?? parseLine(line, true);
			const data = record?.customType === FOLD_ENTRY_TYPE ? record.data : null;
			if (isBlockFoldRecord(data)) entry.marks = { kind: "fold", targets: [data.target] };
			else if (isTopicFoldRecord(data)) entry.marks = { kind: "fold", targets: [data.from, ...data.entries] };
		}
		// Quotes inside a call's arguments are escaped, so only a block of the message itself matches.
		entry.words = entry.shows && (!entry.reply || line.whole().includes(TEXT_BLOCK));
		this.byId.set(entry.id, this.entries.push(entry) - 1);
	}

	/** Brings the branch up to the newest entry: appended when it continues the branch, walked again when an edit left it. */
	private follow(): void {
		const newest = this.entries.length - 1;
		if (newest < 0) return;
		const fresh: number[] = [];
		const gaps: number[] = [];
		let entry: number | undefined = newest;
		while (entry !== undefined && !this.at.has(entry)) {
			fresh.push(entry);
			const { parentId } = this.entries[entry];
			if (parentId === null) break;
			let parent = this.byId.get(parentId);
			// A parent is always written first. One the file lost must not hide everything older than it.
			if (parent === undefined || parent >= entry) {
				gaps.push(entry);
				parent = entry > 0 ? entry - 1 : undefined;
			}
			entry = parent;
		}
		const joins = entry !== undefined && this.at.has(entry) ? (this.at.get(entry) as number) + 1 : 0;
		for (const left of this.branch.splice(joins)) {
			this.at.delete(left);
			this.gaps.delete(left);
		}
		for (const next of fresh.reverse()) this.at.set(next, this.branch.push(next) - 1);
		for (const gap of gaps) this.gaps.add(gap);
	}

	placeOf(id: string): number {
		const entry = this.byId.get(id);
		return entry === undefined ? -1 : (this.at.get(entry) ?? -1);
	}

	entryAt(place: number): Entry {
		return this.entries[this.branch[place]];
	}

	/** What was stored before this place is lost, up to the entry the file holds before it. */
	isGap(place: number): boolean {
		return this.gaps.has(this.branch[place]);
	}

	/** How many entries that may show lie before a place. */
	shownBefore(place: number): number {
		let count = 0;
		for (let at = 0; at < place && at < this.branch.length; at++) if (this.entryAt(at).shows) count++;
		return count;
	}

	/** The place of the entry that may show with `count` such entries before it, or the last one. */
	shownAt(count: number): number {
		let last = -1;
		for (let at = 0, before = 0; at < this.branch.length; at++) {
			if (!this.entryAt(at).shows) continue;
			last = at;
			if (before++ >= count) break;
		}
		return last;
	}

	/** The place of the nearest entry that may show, from `place` on in `step`'s direction; -1 when none is left. */
	nextShown(place: number, step: 1 | -1): number {
		for (let at = place; at >= 0 && at < this.branch.length; at += step) if (this.entryAt(at).shows) return at;
		return -1;
	}
}

async function readLine(file: FileHandle, entry: Entry): Promise<Line> {
	const buffer = Buffer.alloc(entry.length);
	await file.read(buffer, 0, entry.length, entry.offset);
	return new Line([buffer]);
}

/** Paged last, most recent last. Each holds the read in flight, so two pages never index one file at once. */
const indexes = new Map<string, { index: SessionIndex; busy: Promise<unknown> }>();

async function withIndex<T>(path: string, read: (index: SessionIndex, file: FileHandle) => Promise<T>): Promise<T> {
	const slot = indexes.get(path) ?? { index: new SessionIndex(path), busy: Promise.resolve() };
	indexes.delete(path);
	indexes.set(path, slot);
	for (const oldest of indexes.keys()) {
		if (indexes.size <= MAX_INDEXED_FILES) break;
		indexes.delete(oldest);
	}
	const turn = slot.busy.then(async () => {
		const file = await open(path, "r");
		try {
			await slot.index.refresh(file);
			return await read(slot.index, file);
		} finally {
			await file.close();
		}
	});
	slot.busy = turn.catch(() => {});
	return turn;
}

/** Entries that may show, walking from `place`, until `count` of them have words or they fill a page: the last one's place. */
function reach(index: SessionIndex, place: number, step: 1 | -1, count: number): number {
	let last = place;
	let bytes = 0;
	for (let at = place, taken = 0, words = 0; at >= 0 && words < count && taken < MAX_PAGE_MESSAGES; at = index.nextShown(at + step, step), taken++) {
		if (index.entryAt(at).words) words++;
		bytes += index.entryAt(at).length;
		if (taken > 0 && bytes > PAGE_BYTES) break;
		last = at;
	}
	return last;
}

/** What entries newer than `to` say about the ones from `from` to it. */
async function newerMarks(index: SessionIndex, file: FileHandle, from: number, to: number): Promise<NewerMarks> {
	const marks: NewerMarks = { edits: [], folds: [] };
	const found: { entry: Entry; repliesBetween: number }[] = [];
	let replies = 0;
	for (let place = to + 1; place < index.branch.length; place++) {
		const entry = index.entryAt(place);
		if (entry.reply) replies++;
		if (!entry.marks) continue;
		const inside = entry.marks.targets.some((id) => {
			const at = index.placeOf(id);
			return at >= from && at <= to;
		});
		if (inside) found.push({ entry, repliesBetween: replies });
	}
	for (const { entry, repliesBetween } of found.reverse()) {
		const line = await readLine(file, entry);
		if (entry.marks?.kind === "edit") marks.edits.push({ line, repliesBetween });
		else marks.folds.push(line);
	}
	return marks;
}

/** The shown messages stored from place `from` to `to`, oldest first. */
async function readPlaces(index: SessionIndex, file: FileHandle, from: number, to: number): Promise<HarnessTranscriptMessage[]> {
	const next = index.nextShown(to + 1, 1);
	// With whatever follows the last message until the next one: its tool results, and dev3's notes on it.
	const end = next < 0 ? index.branch.length - 1 : next - 1;
	// From the message before: it says whether an empty stopped reply shows, and the first message's edit mark sits between.
	const before = index.nextShown(from - 1, -1);
	const start = Math.max(0, before);
	async function* lines() {
		for (let place = end; place >= start; place--) yield await readLine(file, index.entryAt(place));
	}
	const { messages } = await readBranchLines(lines(), dirname(index.path), { branch: await newerMarks(index, file, start, end) });
	const page = messages.filter((message) => index.placeOf(message.id) >= from);
	let shown = page.length - 1;
	for (let place = end; place > before; place--) {
		while (shown > 0 && index.placeOf(page[shown - 1].id) >= place) shown--;
		if (index.isGap(place) && page[shown] && index.placeOf(page[shown].id) >= place) page[shown].gap = true;
	}
	return page;
}

export interface StoredPage {
	messages: HarnessTranscriptMessage[];
	hasOlder: boolean;
	hasNewer: boolean;
	older: number;
	newer: number;
	target?: string;
}

/**
 * Up to `limit` messages with words, and those between them, next to `anchor` on the active branch; null when the anchor is not on it. Entries that show
 * nothing take no part, so a page with neighbours is empty only at the conversation's end.
 */
export async function readHistoryPage(path: string, anchor: HistoryAnchor | "tail", limit: number): Promise<StoredPage | null> {
	return withIndex(path, async (index, file) => {
		const last = index.branch.length - 1;
		const at = anchor === "tail" ? last : "at" in anchor ? index.shownAt(anchor.at) : index.placeOf("before" in anchor ? anchor.before : "after" in anchor ? anchor.after : anchor.around);
		if (at < 0) return anchor === "tail" ? { messages: [], hasOlder: false, hasNewer: false, older: 0, newer: 0 } : null;
		const around = anchor !== "tail" && ("around" in anchor || "at" in anchor);
		const forward = anchor !== "tail" && "after" in anchor;
		let from: number;
		let to: number;
		if (around) {
			// The nearest message at or before it stands for an entry that is never shown, such as a tool's result.
			let centre = index.nextShown(at, -1);
			if (centre < 0) centre = index.nextShown(at, 1);
			if (centre < 0) return null;
			const half = Math.ceil(limit / 2);
			from = reach(index, centre, -1, half + 1);
			to = reach(index, centre, 1, limit - half);
		} else {
			const step = forward ? 1 : -1;
			const near = index.nextShown(anchor === "tail" ? at : at + step, step);
			if (near < 0) return { messages: [], hasOlder: forward, hasNewer: anchor !== "tail" && !forward, older: forward ? index.shownBefore(at + 1) : 0, newer: forward ? 0 : index.shownBefore(index.branch.length) - index.shownBefore(at) };
			const far = reach(index, near, step, limit);
			from = Math.min(near, far);
			to = Math.max(near, far);
		}
		let messages = await readPlaces(index, file, from, to);
		// Entries that turned out to show nothing: look further the same way rather than hand back an empty page.
		while (messages.length === 0 && !around) {
			const near = forward ? index.nextShown(to + 1, 1) : index.nextShown(from - 1, -1);
			if (near < 0) break;
			const far = reach(index, near, forward ? 1 : -1, limit);
			from = Math.min(near, far);
			to = Math.max(near, far);
			messages = await readPlaces(index, file, from, to);
		}
		const older = index.shownBefore(from);
		const newer = index.shownBefore(index.branch.length) - index.shownBefore(to + 1);
		const page: StoredPage = { messages: fitTranscriptBudget(messages, PAGE_BODY_BUDGET), hasOlder: older > 0, hasNewer: newer > 0, older, newer };
		if (!around) return page;
		let target = messages[0]?.id;
		for (const message of messages) if (index.placeOf(message.id) <= at) target = message.id;
		return target === undefined ? null : { ...page, target };
	});
}

/**
 * The nearest message before or after a shown one whose stored line `isUsers` accepts, on the active branch; null when
 * the anchor is not on it. Only user messages and `ask_user` results are read: an answer counts as the message that asked.
 */
export async function findUserMessage(path: string, anchor: { before: string } | { after: string }, isUsers: (line: Line) => boolean): Promise<{ target: string | null; more: boolean } | null> {
	return withIndex(path, async (index, file) => {
		const step = "after" in anchor ? 1 : -1;
		const from = index.placeOf("after" in anchor ? anchor.after : anchor.before);
		if (from < 0) return null;
		let target: string | null = null;
		for (let at = from + step; at >= 0 && at < index.branch.length; at += step) {
			const entry = index.entryAt(at);
			if (!entry.user) continue;
			let shown = at;
			if (entry.user === "answer") while (shown >= 0 && !index.entryAt(shown).reply) shown--;
			// An answer to the anchor's own question is on screen already.
			if (shown < 0 || (step > 0 && shown <= from)) continue;
			const { id } = index.entryAt(shown);
			if (id === target || !isUsers(await readLine(file, entry))) continue;
			if (target !== null) return { target, more: true };
			target = id;
		}
		return { target, more: false };
	});
}

/** The messages of the active branch that show these cards, by card id. One an edit took off the branch is not in it. */
export async function findCardMessages(path: string, cardIds: ReadonlySet<string>): Promise<Map<string, string>> {
	return withIndex(path, async (index, file) => {
		const found = new Map<string, string>();
		for (let at = index.branch.length - 1; at >= 0 && found.size < cardIds.size; at--) {
			const { card } = index.entryAt(at);
			if (!card) continue;
			card.id ??= String((parseLine(await readLine(file, index.entryAt(at)), true)?.message?.details as { offerId?: unknown } | undefined)?.offerId ?? "");
			if (!cardIds.has(card.id)) continue;
			let shown = at;
			while (shown >= 0 && !index.entryAt(shown).reply) shown--;
			if (shown >= 0) found.set(card.id, index.entryAt(shown).id);
		}
		return found;
	});
}

/** Test-only: forget every index between tests. */
export const _resetHistoryIndexes = () => indexes.clear();
