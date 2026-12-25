/**
 * What is left of a chat picture whose file dev3 removed: a line in `removed.json` beside it, written before the file
 * goes. The file wins over the line, so a crash between the two leaves a picture that is still there.
 * decisions/2026/12/25/closed-chat-images-go-after-30-days.md
 */
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const REMOVED_IMAGES_FILE = "removed.json";

export interface RemovedImage {
	/** ISO time of the removal. */
	at: string;
	/** Whole days between the task's close and the removal. */
	days: number;
	/** SHA-256 of the image's base64: what its `img-` name and a context fold's record were made from. */
	data?: string;
}

/** The pictures removed from `folder`, by file name; none when nothing was, or the list cannot be read. */
export function readRemovedImages(folder: string): ReadonlyMap<string, RemovedImage> {
	try {
		const { files } = JSON.parse(readFileSync(join(folder, REMOVED_IMAGES_FILE), "utf8")) as { files?: Record<string, RemovedImage> };
		return new Map(Object.entries(files ?? {}).filter(([, image]) => typeof image?.at === "string" && typeof image.days === "number"));
	} catch {
		return new Map();
	}
}

/** Adds to the list, on disk before it returns. Throws when it cannot: then no file may go. */
export function recordRemovedImages(folder: string, removed: ReadonlyMap<string, RemovedImage>): void {
	const file = join(folder, REMOVED_IMAGES_FILE);
	const temp = `${file}.tmp-${randomUUID()}`;
	try {
		const fd = openSync(temp, "wx");
		try {
			writeFileSync(fd, JSON.stringify({ files: Object.fromEntries([...readRemovedImages(folder), ...removed]) }));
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

/** The removal of a picture that is not there any more; null while its file is, or when dev3 did not remove it. */
export function removalOf(folder: string, name: string): RemovedImage | null {
	return existsSync(join(folder, name)) ? null : (readRemovedImages(folder).get(name) ?? null);
}

/** One clause for the agent, wherever it meets the picture. */
export const removedImageReason = ({ days }: RemovedImage): string => `dev3 removed it ${days} ${days === 1 ? "day" : "days"} after this task was closed, to free disk space`;

const sizeText = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

/** What the agent reads where the picture was. */
export function goneImageText(image: { mimeType: string; bytes?: number; width?: number; height?: number }, removed: RemovedImage | undefined): string {
	const facts = [image.mimeType, image.width && image.height ? `${image.width}x${image.height}` : "", image.bytes ? sizeText(image.bytes) : ""].filter(Boolean).join(", ");
	return `[An image was here (${facts}). ${removed ? `${removedImageReason(removed)}. It cannot be shown again.` : "Its file is gone."}]`;
}
