/**
 * A chat's images, kept as files beside its session instead of base64 inside it. The session line holds a text block
 * that names the file, so an older dev3 reads a sentence where the image was, never a broken image. In the worker the
 * block is an image again whose bytes are read on first use: most images left the model's context long ago
 * (decisions/2026/12/23/harness-images-beside-session.md).
 */
import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { traceBlocking } from "../stall-breadcrumbs";
import { base64ImageFacts } from "./image-size";
import { goneImageText, readRemovedImages, type RemovedImage } from "./removed-images";

export const STORED_IMAGES_DIR = "images";
/** The key that makes a text block a stored image. */
export const STORED_IMAGE_KEY = "dev3Image";
/** Smaller base64 stays in the line: a file of its own would save nothing. */
export const MIN_STORED_CHARS = 4_096;

export interface StoredImage {
	file: string;
	mimeType: string;
	bytes: number;
	width?: number;
	height?: number;
	/** The block had its bytes before its type: it comes back with its keys in the same order. */
	dataFirst?: true;
	/** Only in the worker: its file is not there any more. `data` is the hash of its base64, when dev3 removed it. */
	gone?: { data?: string };
}

type Block = { type?: string; data?: unknown; mimeType?: unknown; [STORED_IMAGE_KEY]?: unknown };
type Holder = { content?: unknown; details?: unknown };
type Entry = { type?: string; message?: Holder; replacement?: Holder | null; content?: unknown };

const FILE_NAME = /^[0-9a-f]{64}$/;

/** The image a block names, or null: a name that is not a plain hash never becomes a path. */
export function storedImageOf(block: unknown): StoredImage | null {
	const image = (block as Block | null)?.[STORED_IMAGE_KEY] as Partial<StoredImage> | undefined;
	return image && typeof image.file === "string" && FILE_NAME.test(image.file) && typeof image.mimeType === "string" ? (image as StoredImage) : null;
}

const pathOf = (dir: string, image: StoredImage) => join(dir, STORED_IMAGES_DIR, image.file);

/** The stored image a block stands for when its file is gone: in the worker the block is a text then. */
export function goneImageOf(block: unknown): StoredImage | null {
	const image = storedImageOf(block);
	return image?.gone ? image : null;
}

/** A stored image's base64; null once its file is gone. */
export function readStoredImage(dir: string, image: StoredImage): string | null {
	try {
		return traceBlocking("harness image read", () => readFileSync(pathOf(dir, image)).toString("base64"));
	} catch {
		return null;
	}
}

function writeOnce(dir: string, name: string, bytes: Buffer): void {
	const folder = join(dir, STORED_IMAGES_DIR);
	const file = join(folder, name);
	if (existsSync(file) && statSync(file).size === bytes.length) return;
	mkdirSync(folder, { recursive: true });
	const temp = `${file}.tmp-${randomUUID()}`;
	try {
		const fd = openSync(temp, "wx");
		try {
			writeFileSync(fd, bytes);
			// The line that names this file may replace the only other copy of these bytes.
			fsyncSync(fd);
		} finally {
			closeSync(fd);
		}
		renameSync(temp, file);
	} catch (error) {
		rmSync(temp, { force: true });
		throw error;
	}
}

function storeBlock(dir: string, block: Block): unknown {
	if (block?.type !== "image" || typeof block.mimeType !== "string" || typeof block.data !== "string" || block.data.length < MIN_STORED_CHARS) return block;
	const bytes = Buffer.from(block.data, "base64");
	// Only what reads back to the very same text leaves the line: hashes and the prompt cache depend on it.
	if (bytes.toString("base64") !== block.data) return block;
	const file = createHash("sha256").update(bytes).digest("hex");
	try {
		writeOnce(dir, file, bytes);
	} catch {
		return block;
	}
	const { type: _type, data: _data, mimeType, ...rest } = block;
	const keys = Object.keys(block);
	const image: StoredImage = { file, mimeType, ...base64ImageFacts(block.data), ...(keys.indexOf("data") < keys.indexOf("mimeType") ? { dataFirst: true as const } : {}) };
	return { ...rest, type: "text", text: `[An image is here, kept in ${STORED_IMAGES_DIR}/${file}. This version of dev3 cannot show it.]`, [STORED_IMAGE_KEY]: image };
}

/** The entry with every content list passed through `each`; the same object when nothing changed. */
function mapBlocks<T extends Entry>(entry: T, each: (block: Block) => unknown): T {
	const list = (content: unknown): unknown => {
		if (!Array.isArray(content)) return content;
		const next = content.map(each);
		return next.some((block, index) => block !== content[index]) ? next : content;
	};
	const inside = <H extends Holder>(holder: H): H => {
		const content = list(holder.content);
		return content === holder.content ? holder : { ...holder, content };
	};
	if (entry.type === "message" && entry.message) {
		const message = inside(entry.message);
		return message === entry.message ? entry : { ...entry, message };
	}
	if (entry.type === "context_edit" && entry.replacement) {
		const replacement = inside(entry.replacement);
		return replacement === entry.replacement ? entry : { ...entry, replacement };
	}
	return entry.type === "custom_message" ? inside(entry) : entry;
}

/** A context edit's result without its plan: pi writes each edit of it as an entry of its own, and no reader opens this copy. */
function withoutDrafts<T extends Entry>(entry: T): T {
	const details = entry.type === "message" ? (entry.message?.details as { drafts?: unknown } | undefined) : undefined;
	// Still a list: the meter knows an accepted edit by it.
	return Array.isArray(details?.drafts) && details.drafts.length > 0 ? { ...entry, message: { ...entry.message, details: { ...details, drafts: [] } } } : entry;
}

/** What goes into the session file: the entry without its images' bytes, once those are safely in files, and without copies. */
const storedForm = <T extends Entry>(dir: string, entry: T): T => withoutDrafts(mapBlocks(entry, (block) => storeBlock(dir, block)));

function lazyImage(dir: string, block: Block, removed: () => ReadonlyMap<string, RemovedImage>): unknown {
	const image = storedImageOf(block);
	if (!image) return block;
	if (!existsSync(pathOf(dir, image))) {
		const removal = removed().get(image.file);
		return { ...block, text: goneImageText(image, removal), [STORED_IMAGE_KEY]: { ...image, gone: removal?.data ? { data: removal.data } : {} } };
	}
	const { type: _type, text: _text, [STORED_IMAGE_KEY]: _image, ...rest } = block as Block & { text?: unknown };
	let data: string | undefined;
	const bytes = { enumerable: true, get: () => (data ??= readStoredImage(dir, image) ?? "") };
	const mimeType = { enumerable: true, value: image.mimeType, writable: true, configurable: true };
	return Object.defineProperties({ type: "image" }, { ...(image.dataFirst ? { data: bytes, mimeType } : { mimeType, data: bytes }), ...Object.getOwnPropertyDescriptors(rest) });
}

/** pi's session manager as this module needs it: its write step is not public. */
interface Session {
	fileEntries: Entry[];
	byId: Map<string, Entry & { id?: string }>;
	_persist(entry: Entry): void;
}

/** Gives an opened session its images back, and keeps every later one out of its file; once `ended`, nothing goes in. */
export function keepImagesBeside(manager: unknown, dir: string, ended: () => boolean = () => false): void {
	const session = manager as Session;
	if (!Array.isArray(session.fileEntries) || !(session.byId instanceof Map) || typeof session._persist !== "function") throw new Error("This pi build cannot keep a chat's images in files");
	let removals: ReadonlyMap<string, RemovedImage> | undefined;
	const removed = () => (removals ??= readRemovedImages(join(dir, STORED_IMAGES_DIR)));
	session.fileEntries.forEach((entry, index) => {
		const whole = mapBlocks(entry, (block) => lazyImage(dir, block, removed)) as Entry & { id?: string };
		if (whole === entry) return;
		session.fileEntries[index] = whole;
		if (whole.id) session.byId.set(whole.id, whole);
	});
	const persist = session._persist;
	session._persist = function (this: Session, entry) {
		if (ended()) return;
		// The first write of a new session takes every entry so far, not only this one.
		const whole = this.fileEntries;
		if (!(this as unknown as { flushed: boolean }).flushed) this.fileEntries = whole.map((each) => storedForm(dir, each));
		try {
			persist.call(this, storedForm(dir, entry));
		} finally {
			this.fileEntries = whole;
		}
	};
}

const NEWLINE = 0x0a;
/** A line without either holds nothing to take out. */
const TAKEN_OUT = [Buffer.from('"type":"image"'), Buffer.from('"drafts":[{')];
/** How much is copied before the worker's heartbeat gets a turn. */
const BREATH_BYTES = 16 * 1024 * 1024;
const breathe = () => new Promise<void>((resolve) => setImmediate(resolve));

function writeAll(fd: number, bytes: Buffer): void {
	for (let done = 0; done < bytes.length; ) done += writeSync(fd, bytes, done);
}

/**
 * Moves the images an older dev3 left inside a session into files, and drops its copies of context edits, the first
 * time a turn opens it. Every other line
 * keeps its bytes. The new file replaces the old one in one rename, so a crash or a full disk leaves the old one
 * whole. Hold the task's run lock, and call it before anything is appended. Returns whether the file changed.
 */
export async function slimStoredSession(manager: unknown, dir: string, ended: () => boolean = () => false): Promise<boolean> {
	const session = manager as Session & { getSessionFile(): string | undefined };
	const file = session.getSessionFile();
	if (!file) return false;
	const moved = new Map<string, Entry>();
	for (const entry of session.fileEntries as (Entry & { id?: string })[]) {
		// A block that is read from its file already must not be loaded just to be looked at.
		const stored = withoutDrafts(mapBlocks(entry, (block) => (block?.type === "image" && Object.getOwnPropertyDescriptor(block, "data")?.get ? block : storeBlock(dir, block))));
		if (stored === entry || !entry.id) continue;
		moved.set(entry.id, stored);
		await breathe();
	}
	if (moved.size === 0) return false;
	const old = readFileSync(file);
	const temp = `${file}.tmp-${randomUUID()}`;
	try {
		const fd = openSync(temp, "wx", statSync(file).mode);
		try {
			let copied = 0;
			let written = 0;
			for (let start = 0; start < old.length; ) {
				const newline = old.indexOf(NEWLINE, start);
				const end = newline < 0 ? old.length : newline;
				const line = old.subarray(start, end);
				if (TAKEN_OUT.some((mark) => line.includes(mark))) {
					const stored = moved.get((JSON.parse(line.toString("utf8")) as { id?: string }).id ?? "");
					if (stored) {
						writeAll(fd, old.subarray(copied, start));
						writeAll(fd, Buffer.from(JSON.stringify(stored)));
						copied = end;
					}
				}
				if (end - written > BREATH_BYTES) {
					written = end;
					await breathe();
				}
				start = end + 1;
			}
			writeAll(fd, old.subarray(copied));
			fsyncSync(fd);
		} finally {
			closeSync(fd);
		}
		if (ended()) throw new Error("The turn was ended");
		if (statSync(file).size !== old.length) throw new Error("The session grew while it was rewritten");
		renameSync(temp, file);
		return true;
	} catch {
		// The chat goes on with the file it had; the next turn tries again.
		rmSync(temp, { force: true });
		return false;
	}
}

/** The entries of a stored session that hold images inside their line, and the base64 they hold. pi is not needed for it. */
function* inlineImageEntries(session: Buffer): Generator<{ entry: Entry; count: number; chars: number }> {
	for (let start = 0; start < session.length; ) {
		const newline = session.indexOf(NEWLINE, start);
		const end = newline < 0 ? session.length : newline;
		const line = session.subarray(start, end);
		start = end + 1;
		if (line.length < MIN_STORED_CHARS || !line.includes(TAKEN_OUT[0])) continue;
		let entry: Entry;
		try {
			entry = JSON.parse(line.toString("utf8")) as Entry;
		} catch {
			continue;
		}
		let count = 0;
		let chars = 0;
		mapBlocks(entry, (block) => {
			if (block?.type === "image" && typeof block.data === "string" && block.data.length >= MIN_STORED_CHARS) {
				count++;
				chars += block.data.length;
			}
			return block;
		});
		if (count > 0) yield { entry, count, chars };
	}
}

/** How many images a stored session still holds inside itself, and how much of the file they are. */
export function inlineImagesIn(session: Buffer): { count: number; chars: number } {
	let count = 0;
	let chars = 0;
	for (const each of inlineImageEntries(session)) {
		count += each.count;
		chars += each.chars;
	}
	return { count, chars };
}

/** {@link slimStoredSession} on the host, for a chat no turn may ever open: by the entries that hold images alone. */
export async function slimClosedSession(file: string, dir: string, ended: () => boolean): Promise<boolean> {
	// A rewrite a crash cut short left a whole copy.
	for (const name of readdirSync(dir)) if (name.startsWith(`${basename(file)}.tmp-`)) rmSync(join(dir, name), { force: true });
	const fileEntries: Entry[] = [];
	for (const { entry } of inlineImageEntries(await readFile(file))) {
		fileEntries.push(entry);
		await breathe();
	}
	return fileEntries.length > 0 && slimStoredSession({ fileEntries, getSessionFile: () => file }, dir, ended);
}
