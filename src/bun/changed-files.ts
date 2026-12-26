/**
 * For a poll that looks at the same files again and again: a file is read only when it changed, never on this thread,
 * and only its tail when that is all the poll needs. The synchronous sibling is `harness/unchanged-read.ts`.
 */
import { open, readdir, stat } from "node:fs/promises";

/** A second write within one step of a file system's clock leaves the same stamp, so what just changed is read again. */
const SETTLED_MS = 2_000;
const MAX_KEPT = 5_000;
/** More would take every thread of the pool, and other file work of the app would wait for this poll. */
const AT_ONCE = 4;

export interface FileFacts {
	path: string;
	mtimeMs: number;
}

export class ChangedFiles<T> {
	private readonly kept = new Map<string, { stamp: string; value: T | null }>();

	/** `parse` gets the text and must depend on nothing else. What it returns is shared: never change it. */
	constructor(private readonly parse: (text: string, file: FileFacts) => T | null, private readonly tailBytes = Number.POSITIVE_INFINITY) {}

	/** Null when the file is missing, or `parse` refuses it or throws. */
	async read(path: string): Promise<T | null> {
		try {
			const { dev, ino, size, mtimeNs, ctimeNs, mtimeMs, ctimeMs } = await stat(path, { bigint: true });
			const stamp = `${dev}:${ino}:${size}:${mtimeNs}:${ctimeNs}`;
			const known = this.kept.get(path);
			if (known?.stamp === stamp) return known.value;
			this.kept.delete(path);
			const text = await tailOf(path, this.tailBytes);
			const value = this.parsed(text, { path, mtimeMs: Number(mtimeMs) });
			// The stamp is older than the text, so a write in between is seen by the next look.
			if (Date.now() - Number(ctimeMs) > SETTLED_MS) {
				this.kept.set(path, { stamp, value });
				if (this.kept.size > MAX_KEPT) this.kept.delete(this.kept.keys().next().value as string);
			}
			return value;
		} catch {
			this.kept.delete(path);
			return null;
		}
	}

	private parsed(text: string, file: FileFacts): T | null {
		try {
			return this.parse(text, file);
		} catch {
			return null;
		}
	}
}

async function tailOf(path: string, bytes: number): Promise<string> {
	const file = await open(path, "r");
	try {
		const { size } = await file.stat();
		const length = Math.min(size, bytes);
		const buffer = Buffer.allocUnsafe(length);
		let filled = 0;
		while (filled < length) {
			const { bytesRead } = await file.read(buffer, filled, length - filled, size - length + filled);
			if (bytesRead === 0) break;
			filled += bytesRead;
		}
		return buffer.toString("utf8", 0, filled);
	} finally {
		await file.close();
	}
}

/** `work` for each item, a few at a time, results in the items' order. */
export async function eachOf<I, O>(items: readonly I[], work: (item: I) => Promise<O>): Promise<O[]> {
	const results = new Array<O>(items.length);
	let next = 0;
	const lane = async () => {
		while (next < items.length) {
			const at = next++;
			results[at] = await work(items[at]);
		}
	};
	await Promise.all(Array.from({ length: Math.min(AT_ONCE, items.length) }, lane));
	return results;
}

/** The files of a folder that `wanted` picks by name, with their times. Empty when there is no such folder. */
export async function filesIn(dir: string, wanted: (name: string) => boolean): Promise<FileFacts[]> {
	const names = await readdir(dir).catch((): string[] => []);
	const facts = await eachOf(names.filter(wanted), async (name): Promise<FileFacts | null> => {
		const path = `${dir}/${name}`;
		return stat(path).then(({ mtimeMs }) => ({ path, mtimeMs }), () => null);
	});
	return facts.filter((each) => each !== null);
}
