import { realpathSync, statSync } from "node:fs";

/** What the name resolves to on disk right now. An upgrade keeps the path but
 *  changes this: Homebrew re-points its symlink into a new versioned dir, npm
 *  rewrites the file in place (new inode, size or mtime). */
export function binaryFingerprint(binary: string): string {
	try {
		const resolved = /[\\/]/.test(binary) ? binary : Bun.which(binary);
		if (!resolved) return "missing";
		const real = realpathSync(resolved);
		const st = statSync(real);
		return `${real}|${st.ino}|${st.size}|${st.mtimeMs}`;
	} catch {
		return "unreadable";
	}
}
