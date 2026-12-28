/**
 * The files behind `shared/unsent-text.ts`: `~/.dev3.0/unsent-text/<task id>/<hash of the key>.json`, readable by the
 * user only. Nothing here logs a value. Writes are synchronous, so an answered save is on disk whatever kills dev3 next.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseUnsentKey, type StoredAttachments, type UnsentEntry, type UnsentKey, type UnsentSave, type UnsentSaved, type UnsentSend } from "../shared/unsent-text";

/** Far above any message; a page may not fill the disk through one box. */
const MAX_VALUE_CHARS = 8 * 1024 * 1024;
const MAX_BLOB_CHARS = 64 * 1024 * 1024;
/** Sends a slot remembers, to cut their words from a save that arrives after them. */
const MAX_SENT = 4;
/** A leftover without text, or an attachment no slot names, is swept at a start once this old. */
const SWEEP_AGE_MS = 60 * 60_000;
/** A closed task's page may still have a save on its way. */
const GONE_MS = 15_000;

/** A send that was taken: enough to recognise its words, never the words. */
interface Sent { id: string; length: number; hash: string; blobs: string[] }
interface Slot { version: 1; key: UnsentKey; rev: number; at: number; by: string; value: unknown; sent: Sent[] }
type Message = { text?: unknown; copies?: unknown } & Partial<StoredAttachments>;

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const isBlobId = (id: unknown): id is string => typeof id === "string" && /^[0-9a-f]{64}$/.test(id);

function blobsIn(value: unknown, found = new Set<string>()): Set<string> {
	if (value && typeof value === "object") {
		for (const [name, each] of Object.entries(value)) {
			if (name === "blob" && isBlobId(each)) found.add(each);
			else blobsIn(each, found);
		}
	}
	return found;
}

const isEmpty = (message: Message) => !(typeof message.text === "string" && message.text.trim()) && !message.images?.length && !message.pastes?.length;

/** Whether `value` holds a message, or a recalled copy, with text other than `words`. */
function hasOtherText(value: unknown, words: string): boolean {
	const message = value as Message | null;
	const all = Array.isArray(message?.copies) ? (message.copies as Message[]) : [message];
	return all.some((each) => typeof each?.text === "string" && each.text !== words);
}

/**
 * `value` without what was sent; null when nothing is left. `words`: the sent text itself, known only as it is taken.
 * `theirs`: another window wrote the value, so only words equal to the sent ones are a copy of them.
 */
function cut(value: unknown, sent: Sent, words?: string, theirs = false): unknown {
	if (!value || typeof value !== "object") return null;
	const message = value as Message;
	if (Array.isArray(message.copies)) {
		const copies = (message.copies as Message[]).map((copy) => cut(copy, sent, words, theirs)).filter(Boolean);
		return copies.length ? { ...message, copies } : null;
	}
	// A pick or another value that is no message goes whole.
	if (typeof message.text !== "string") return null;
	const { text } = message;
	if (theirs && text !== words) return value;
	const whole = sha(text.slice(0, sent.length)) === sent.hash;
	// The last save may be a few keys behind what was sent.
	const behind = !whole && words !== undefined && words.startsWith(text);
	if (!whole && !behind) return value;
	const taken = [...sent.blobs];
	const stays = ({ blob }: { blob: string }) => {
		const at = taken.indexOf(blob);
		if (at >= 0) taken.splice(at, 1);
		return at < 0;
	};
	const rest: Message = {
		...message,
		text: whole ? text.slice(sent.length).replace(/^\n\n/, "") : "",
		...(message.images ? { images: message.images.filter(stays) } : {}),
		...(message.pastes ? { pastes: message.pastes.filter(stays) } : {}),
	};
	return isEmpty(rest) ? null : rest;
}

export class UnsentTextStore {
	private readonly gone = new Map<string, number>();

	constructor(private readonly root: string, private readonly now: () => number = Date.now) {}

	private dir(key: UnsentKey): string {
		const { owner, kind } = parseUnsentKey(key);
		// The owner becomes a folder name, and a remote page chooses it.
		if (!/^[A-Za-z0-9-]{1,80}$/.test(owner) || !kind) throw new Error("Not a message box");
		return join(this.root, owner);
	}

	private write(dir: string, name: string, content: string): void {
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		const temp = join(dir, `${name}.${randomUUID()}.tmp`);
		try {
			writeFileSync(temp, content, { mode: 0o600 });
			renameSync(temp, join(dir, name));
		} catch (error) {
			rmSync(temp, { force: true });
			throw error;
		}
	}

	private readFile(path: string): Slot | null {
		try {
			const slot = JSON.parse(readFileSync(path, "utf8")) as Slot;
			return slot?.version === 1 && typeof slot.key === "string" ? { ...slot, sent: Array.isArray(slot.sent) ? slot.sent : [] } : null;
		} catch {
			return null;
		}
	}

	private read(key: UnsentKey): Slot {
		return this.readFile(join(this.dir(key), `${sha(key)}.json`)) ?? { version: 1, key, rev: 0, at: 0, by: "", value: null, sent: [] };
	}

	/** Writes the slot, or removes the file of one with nothing to remember, then the attachments nothing names any more. */
	private put(before: Slot, next: Omit<Slot, "rev">): number {
		const dir = this.dir(next.key);
		const rev = Math.max(this.now(), before.rev + 1);
		if (next.value === null && next.sent.length === 0) rmSync(join(dir, `${sha(next.key)}.json`), { force: true });
		else this.write(dir, `${sha(next.key)}.json`, JSON.stringify({ ...next, rev }));
		const dropped = [...blobsIn(before.value)];
		if (dropped.length) {
			const used = new Set(this.slotsOf(dir).flatMap((slot) => [...blobsIn(slot.value)]));
			for (const id of dropped) if (!used.has(id)) rmSync(join(dir, `${id}.blob`), { force: true });
		}
		return rev;
	}

	private names(dir: string): string[] {
		try {
			return readdirSync(dir);
		} catch {
			return [];
		}
	}

	private slotsOf(dir: string): Slot[] {
		return this.names(dir).filter((name) => name.endsWith(".json")).flatMap((name) => this.readFile(join(dir, name)) ?? []);
	}

	/** Every box with text in it. `isOpen`: whether the page that wrote it is alive. */
	list(isOpen: (by: string) => boolean = () => false): UnsentEntry[] {
		return this.owners().flatMap((owner) => this.slotsOf(join(this.root, owner)))
			.filter((slot) => slot.value !== null)
			.map(({ key, rev, value, by }) => ({ key, rev, value, open: isOpen(by) }));
	}

	value(key: UnsentKey): unknown {
		return this.read(key).value;
	}

	save({ key, base, value, sendId, idleMs, by }: UnsentSave): UnsentSaved {
		const before = this.read(key);
		if (this.isGone(parseUnsentKey(key).owner)) return { rev: before.rev };
		if (JSON.stringify(value ?? null).length > MAX_VALUE_CHARS) throw new Error("This text is too long to keep");
		const taken = typeof sendId === "string" ? before.sent.find((sent) => sent.id === sendId) : undefined;
		const next = taken ? cut(value, taken) : value ?? null;
		const at = this.now() - Math.max(0, Number(idleMs) || 0);
		if (base !== before.rev && before.value !== null && JSON.stringify(before.value) !== JSON.stringify(next)) {
			return { conflict: true, rev: before.rev, value: before.value, older: at < before.at };
		}
		const dir = this.dir(key);
		const missing = [...blobsIn(next)].filter((id) => !this.has(dir, id));
		if (missing.length) return { missing };
		return { rev: this.put(before, { version: 1, key, at, by: String(by), value: next, sent: before.sent }) };
	}

	/**
	 * dev3 took this message: its words leave the disk now, and a save still on its way cannot bring them back.
	 * Null: the box holds another window's own text, which its sender must not be told about.
	 */
	take(send: UnsentSend & { images?: readonly { data: string }[]; pastes?: readonly string[] }): UnsentEntry | null {
		const before = this.read(send.key);
		const sent: Sent = {
			id: String(send.id),
			length: send.text.length,
			hash: sha(send.text),
			blobs: [...(send.images ?? []).map((image) => sha(image.data)), ...(send.pastes ?? []).map(sha)],
		};
		const theirs = before.by !== send.by && before.rev !== send.base;
		const value = cut(before.value, sent, send.text, theirs);
		const next = { version: 1 as const, key: send.key, at: before.at, by: before.by, value, sent: [...before.sent, sent].slice(-MAX_SENT) };
		// A push under the sender's id would hand its page the revision without the text, and its next save would replace it.
		const spared = theirs && hasOtherText(before.value, send.text);
		if (spared && JSON.stringify(value) === JSON.stringify(before.value)) {
			this.write(this.dir(send.key), `${sha(send.key)}.json`, JSON.stringify({ ...next, rev: before.rev }));
			return null;
		}
		const rev = this.put(before, next);
		return spared ? null : { key: send.key, rev, value };
	}

	putBlob(key: UnsentKey, data: string): string {
		if (data.length > MAX_BLOB_CHARS) throw new Error("This attachment is too big to keep");
		const id = sha(data);
		const dir = this.dir(key);
		if (!this.isGone(parseUnsentKey(key).owner) && !this.has(dir, id)) this.write(dir, `${id}.blob`, data);
		return id;
	}

	readBlob(key: UnsentKey, id: string): string | null {
		if (!isBlobId(id)) return null;
		try {
			return readFileSync(join(this.dir(key), `${id}.blob`), "utf8");
		} catch {
			return null;
		}
	}

	private has(dir: string, id: string): boolean {
		return !!statSync(join(dir, `${id}.blob`), { throwIfNoEntry: false });
	}

	/** The task closed or was deleted: everything typed in it goes. False when there was nothing. */
	forget(owner: string): boolean {
		if (!/^[A-Za-z0-9-]{1,80}$/.test(owner)) return false;
		this.gone.set(owner, this.now());
		const dir = join(this.root, owner);
		if (!statSync(dir, { throwIfNoEntry: false })) return false;
		rmSync(dir, { recursive: true, force: true });
		return true;
	}

	private isGone(owner: string): boolean {
		const at = this.gone.get(owner);
		if (at === undefined) return false;
		if (this.now() - at < GONE_MS) return true;
		this.gone.delete(owner);
		return false;
	}

	/** The tasks with something kept, and the New Task form. */
	owners(): string[] {
		return this.names(this.root).filter((name) => /^[A-Za-z0-9-]{1,80}$/.test(name));
	}

	/** At a start: what a crash left half done, and slots that only remember a send. */
	sweep(): void {
		for (const owner of this.owners()) {
			const dir = join(this.root, owner);
			const used = new Set(this.slotsOf(dir).flatMap((slot) => [...blobsIn(slot.value)]));
			for (const name of this.names(dir)) {
				const path = join(dir, name);
				const stat = statSync(path, { throwIfNoEntry: false });
				if (!stat || this.now() - stat.mtimeMs < SWEEP_AGE_MS) continue;
				const idle = name.endsWith(".tmp") || (name.endsWith(".blob") && !used.has(name.slice(0, -5))) || (name.endsWith(".json") && this.readFile(path)?.value === null);
				if (idle) rmSync(path, { force: true });
			}
			if (this.names(dir).length === 0) rmSync(dir, { recursive: true, force: true });
		}
	}
}
