import { mkdirSync } from "node:fs";
import { lstat, open, readdir, rename, rm } from "node:fs/promises";
import type { Project } from "../shared/types";
import { projectWorktreesRoot, storesInProject } from "../shared/project-storage";
import { MAX_UPLOAD_BYTES } from "../shared/uploads";
import * as data from "./data";
import { createLogger } from "./logger";
import { DEV3_HOME } from "./paths";

const log = createLogger("uploads");

const IMAGE_MIME_EXTENSIONS: Record<string, string> = {
	"image/png": ".png",
	"image/jpeg": ".jpg",
	"image/gif": ".gif",
	"image/webp": ".webp",
	"image/bmp": ".bmp",
	"image/svg+xml": ".svg",
};

export interface UploadedFileInfo {
	filename?: string;
	mimeType?: string;
}

export class UploadTooLargeError extends Error {
	constructor() {
		super("File too large (max 100 MB)");
	}
}

function sanitizeUploadedFilename(filename?: string): string | null {
	if (!filename) return null;
	const baseName = filename.split(/[/\\]/).pop()?.trim() ?? "";
	const sanitized = baseName.replace(/[\0-\x1f\x7f]/g, "");
	if (!sanitized) return null;
	// Prefix "upload-<13digits>-<4hex>-" is ~26 ASCII bytes; NAME_MAX is 255 bytes.
	// Cap the suffix at 200 bytes to stay well within the limit on any OS/encoding.
	const MAX_BYTES = 200;
	if (Buffer.byteLength(sanitized, "utf8") <= MAX_BYTES) return sanitized;
	const buf = Buffer.from(sanitized, "utf8");
	// Walk back from the cut point to avoid slicing a multibyte UTF-8 sequence.
	let end = MAX_BYTES;
	while (end > 0 && (buf[end]! & 0xc0) === 0x80) end--;
	return buf.subarray(0, end).toString("utf8") || null;
}

function buildUploadedFilename(opts?: UploadedFileInfo): string {
	const hex = Math.floor(Math.random() * 0xffff).toString(16).padStart(4, "0");
	const prefix = `upload-${Date.now()}-${hex}`;
	const safeName = sanitizeUploadedFilename(opts?.filename);
	if (safeName) {
		return `${prefix}-${safeName}`;
	}

	// Only a pasted image comes without a name.
	return `${prefix}${IMAGE_MIME_EXTENSIONS[opts?.mimeType?.toLowerCase() ?? ""] ?? ".png"}`;
}

function uploadsDir(project: Project): string {
	return `${projectWorktreesRoot(DEV3_HOME, project.path, storesInProject(project) ? "project" : undefined)}/uploads`;
}

/** Where a new upload goes: the folder exists afterwards, the file does not yet. */
async function newUpload(projectId: string, info: UploadedFileInfo): Promise<{ dir: string; name: string }> {
	const project = await data.getProject(projectId);
	const dir = uploadsDir(project);
	mkdirSync(dir, { recursive: true });
	return { dir, name: buildUploadedFilename(info) };
}

export async function saveUploadedFile(projectId: string, fileData: Buffer | Uint8Array, info: UploadedFileInfo = {}): Promise<{ path: string }> {
	const { dir, name } = await newUpload(projectId, info);
	const path = `${dir}/${name}`;
	await Bun.write(path, fileData);
	log.info("Uploaded file saved", { size: fileData.length });
	return { path };
}

/**
 * Writes an upload to disk as it arrives. Until the last byte it is a hidden `.part` file, which goes when the upload
 * breaks, so nobody ever reads half a file. Null for an empty one.
 */
export async function saveUploadStream(projectId: string, body: AsyncIterable<Uint8Array>, info: UploadedFileInfo = {}, maxBytes = MAX_UPLOAD_BYTES): Promise<{ path: string } | null> {
	const { dir, name } = await newUpload(projectId, info);
	const part = `${dir}/.${name}.part`;
	const path = `${dir}/${name}`;
	let size = 0;
	try {
		const file = await open(part, "wx");
		try {
			for await (const chunk of body) {
				size += chunk.byteLength;
				if (size > maxBytes) throw new UploadTooLargeError();
				await file.appendFile(chunk);
			}
		} finally {
			await file.close();
		}
		if (size > 0) await rename(part, path);
	} finally {
		await rm(part, { force: true });
	}
	log.info("Uploaded file saved", { size });
	return size > 0 ? { path } : null;
}

/** Exactly the name `saveUploadStream` gives an unfinished file. */
const PART_FILE = /^\.upload-\d{13}-[0-9a-f]{4}(-.+|\.[a-z]+)\.part$/s;
/** Another dev3 on this machine may be writing one right now; no upload stays silent for a day. */
const BROKEN_AFTER_MS = 24 * 60 * 60 * 1000;
const CLEANUP_DELAY_MS = 5_000;

/** Removes what an upload left when dev3 quit in the middle of it. */
export async function removeBrokenUploads(now = Date.now()): Promise<void> {
	for (const project of await data.loadProjects()) {
		const dir = uploadsDir(project);
		for (const name of await readdir(dir).catch(() => [])) {
			if (!PART_FILE.test(name)) continue;
			try {
				const info = await lstat(`${dir}/${name}`);
				if (!info.isFile() || now - info.mtimeMs < BROKEN_AFTER_MS) continue;
				await rm(`${dir}/${name}`, { force: true });
				log.info("Removed a broken upload", { size: info.size });
			} catch (err) {
				log.warn("Could not remove a broken upload", { error: String(err) });
			}
		}
	}
}

/** Delayed, so it never holds up boot. */
export function scheduleBrokenUploadCleanup(): void {
	const timer = setTimeout(() => {
		removeBrokenUploads().catch((err) => log.warn("Broken upload cleanup failed", { error: String(err) }));
	}, CLEANUP_DELAY_MS);
	timer.unref?.();
}
