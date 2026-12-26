/**
 * An image, video or audio file an agent's reply names, read from the task's worktree (design D4, review 2572 B1). The reply
 * is partly attacker-influenced and the worktree may be someone else's branch, so the file's real path,
 * symlinks resolved, must lie inside the worktree's real path, and its bytes must be an image.
 */
import { open, readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { previewMediaKind } from "../../shared/file-link-types";

export const HARNESS_IMAGE_MAX_BYTES = 4 * 1024 * 1024;

const startsWith = (bytes: Buffer, prefix: number[], at = 0) => prefix.every((byte, index) => bytes[at + index] === byte);
const ascii = (text: string) => [...text].map((char) => char.charCodeAt(0));

/** The stored extension of each picture type a reply shows. */
export const IMAGE_EXT: Readonly<Record<string, string>> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/avif": "avif", "image/svg+xml": "svg" };

/** The image type the file's own bytes declare, whatever its name says. */
export function imageMimeOf(bytes: Buffer): string | null {
	if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
	if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
	if (startsWith(bytes, ascii("GIF87a")) || startsWith(bytes, ascii("GIF89a"))) return "image/gif";
	if (startsWith(bytes, ascii("RIFF")) && startsWith(bytes, ascii("WEBP"), 8)) return "image/webp";
	if (startsWith(bytes, ascii("ftypavif"), 4)) return "image/avif";
	// An SVG shown through `<img>` cannot run script or fetch anything.
	const head = bytes.subarray(0, 512).toString("utf8").replace(/^\uFEFF/, "").trimStart();
	if ((head.startsWith("<svg") || head.startsWith("<?xml")) && head.includes("<svg")) return "image/svg+xml";
	return null;
}

/** The path a reply's image `src` names under the worktree, before links are resolved; null when unusable. */
function namedPath(worktreePath: string, src: string): string | null {
	const bare = src.replace(/[?#].*$/, "");
	let decoded: string;
	try {
		decoded = decodeURIComponent(bare);
	} catch {
		decoded = bare;
	}
	if (!decoded || decoded.includes("\0")) return null;
	// A root-relative path (`/docs/shot.png`) means the worktree root, as it does in a repo.
	return resolve(worktreePath, decoded.replace(/^[/\\]+/, ""));
}

function inside(root: string, path: string): boolean {
	const rel = relative(root, path);
	return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

/** The file `src` names under the worktree as its real path, or null: missing, not a file, or outside once links are resolved. */
export async function worktreeFile(worktreePath: string, src: string): Promise<{ path: string; size: number } | null> {
	const named = namedPath(worktreePath, src);
	if (!named) return null;
	const [root, target] = await Promise.all([realpath(worktreePath), realpath(named)]);
	if (!inside(root, target)) return null;
	const info = await stat(target);
	return info.isFile() ? { path: target, size: info.size } : null;
}

/** Whether the first bytes are those of a video or audio container, whatever the file is called. */
export function isMediaContainer(bytes: Buffer): boolean {
	// QuickTime from before `ftyp` starts with one of its other atoms.
	if (["moov", "mdat", "wide", "free"].some((atom) => startsWith(bytes, ascii(atom), 4))) return true;
	if (startsWith(bytes, ascii("ftyp"), 4)) return !startsWith(bytes, ascii("avi"), 8) && !startsWith(bytes, ascii("hei"), 8) && !startsWith(bytes, ascii("mif1"), 8);
	if (startsWith(bytes, [0x1a, 0x45, 0xdf, 0xa3])) return true;
	if (startsWith(bytes, ascii("ID3")) || startsWith(bytes, ascii("OggS")) || startsWith(bytes, ascii("fLaC"))) return true;
	if (startsWith(bytes, ascii("RIFF")) && startsWith(bytes, ascii("WAVE"), 8)) return true;
	// A bare MPEG audio or ADTS frame: eleven sync bits.
	return bytes.length > 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0;
}

/** The real path of a video or audio file a reply names, by its name, its target's name and its bytes; null otherwise. */
export async function worktreeMediaPath(worktreePath: string, src: string): Promise<string | null> {
	try {
		const file = await worktreeFile(worktreePath, src);
		if (!file || !previewMediaKind(src.replace(/[?#].*$/, "")) || !previewMediaKind(file.path)) return null;
		const handle = await open(file.path, "r");
		try {
			const head = Buffer.alloc(16);
			const { bytesRead } = await handle.read(head, 0, head.length, 0);
			return isMediaContainer(head.subarray(0, bytesRead)) ? file.path : null;
		} finally {
			await handle.close();
		}
	} catch {
		return null;
	}
}

/** A `data:` URL of the image, or null for anything else: outside the worktree, missing, too big, not an image. */
export async function readWorktreeImage(worktreePath: string, src: string): Promise<string | null> {
	try {
		const file = await worktreeFile(worktreePath, src);
		if (!file || file.size > HARNESS_IMAGE_MAX_BYTES) return null;
		const bytes = await readFile(file.path);
		const mime = imageMimeOf(bytes);
		return mime ? `data:${mime};base64,${bytes.toString("base64")}` : null;
	} catch {
		return null;
	}
}
