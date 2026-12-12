/**
 * An image an agent's reply names, read from the task's worktree (design D4, review 2572 B1). The reply
 * is partly attacker-influenced and the worktree may be someone else's branch, so the file's real path,
 * symlinks resolved, must lie inside the worktree's real path, and its bytes must be an image.
 */
import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";

export const HARNESS_IMAGE_MAX_BYTES = 4 * 1024 * 1024;

const startsWith = (bytes: Buffer, prefix: number[], at = 0) => prefix.every((byte, index) => bytes[at + index] === byte);
const ascii = (text: string) => [...text].map((char) => char.charCodeAt(0));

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

/** A `data:` URL of the image, or null for anything else: outside the worktree, missing, too big, not an image. */
export async function readWorktreeImage(worktreePath: string, src: string): Promise<string | null> {
	const named = namedPath(worktreePath, src);
	if (!named) return null;
	try {
		const [root, target] = await Promise.all([realpath(worktreePath), realpath(named)]);
		if (!inside(root, target)) return null;
		const info = await stat(target);
		if (!info.isFile() || info.size > HARNESS_IMAGE_MAX_BYTES) return null;
		const bytes = await readFile(target);
		const mime = imageMimeOf(bytes);
		return mime ? `data:${mime};base64,${bytes.toString("base64")}` : null;
	} catch {
		return null;
	}
}
