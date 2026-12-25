import { MAX_UPLOAD_BYTES } from "../../shared/uploads";
import { api } from "../rpc";
import { isRemote } from "./platform";

/** POSIX single quotes: nothing expands inside (not even interactive `!`); `'` is spelled `'\''`. */
export function quotePosix(path: string): string {
	return `'${path.replace(/'/g, "'\\''")}'`;
}

/**
 * For a file over the upload limit, its original host path, quoted, or null.
 * Desktop only: a browser viewer's file is on its own device. The host proves the
 * path against the macOS drag pasteboard (drag-file-paths.ts) and is null elsewhere.
 */
export async function oversizedDropPath(file: File): Promise<string | null> {
	if (file.size <= MAX_UPLOAD_BYTES || isRemote()) return null;
	try {
		const path = await api.request.resolveDroppedFilePath({ name: file.name, size: file.size, lastModified: file.lastModified });
		return path ? quotePosix(path) : null;
	} catch (err) {
		console.error("[droppedFiles] resolving the oversized drop path failed:", err);
		return null;
	}
}
