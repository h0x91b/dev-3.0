/**
 * What was read from files or a folder, for as long as none of them changed. A look at a file costs a tenth of reading
 * it, and every call looks: an account that was signed out, or a new file in a folder, counts from the next call on.
 */
import { statSync } from "node:fs";

/** A second write within one step of a file system's clock leaves the same stamp, so what just changed is read again. */
const SETTLED_MS = 2_000;
const MAX_KEPT = 5_000;
const kept = new Map<string, { stamp: string; value: unknown }>();

/** The file as it is now, "none" when there is none; null when it changed too lately to tell, or nobody can say. */
function stampOf(path: string): string | null {
	try {
		const stat = statSync(path, { bigint: true });
		const age = Date.now() - Number(stat.ctimeMs);
		return age > SETTLED_MS ? `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}` : null;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ENOENT" ? "none" : null;
	}
}

/** `read()` of `paths`, or what it gave last time. The value is shared: never change it. */
export function unchangedRead<T>(paths: readonly string[], read: () => T): T {
	const key = paths.join("\0");
	const stamps = paths.map(stampOf);
	const stamp = stamps.includes(null) ? null : stamps.join("|");
	const known = kept.get(key);
	if (known && known.stamp === stamp) return known.value as T;
	kept.delete(key);
	const value = read();
	if (stamp !== null) {
		kept.set(key, { stamp, value });
		if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value as string);
	}
	return value;
}

/** The names in a folder. Windows may note a change to a folder late, so there it is always read. */
export function folderNames(dir: string, read: () => string[]): string[] {
	return process.platform === "win32" ? read() : unchangedRead([dir], read);
}
