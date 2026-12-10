import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";

function inside(root: string, path: string): boolean {
	const rel = relative(root, path);
	return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * Refuses a write to `target` that a symlink inside `root` would carry outside it. A branch under
 * review controls its own `.dev3` and `.gitignore`, so a committed `.dev3 -> ../elsewhere` must not
 * turn a config save into a write anywhere else. Symlinks that stay inside `root` are fine.
 */
export function assertWriteStaysInside(root: string, target: string): void {
	const realRoot = realpathSync(root);
	const rel = relative(root, target);
	if (rel.startsWith("..") || isAbsolute(rel)) throw new Error(`Refusing to write outside ${root}`);
	let current = root;
	for (const part of rel.split(sep).filter(Boolean)) {
		current = join(current, part);
		let isLink: boolean;
		try {
			isLink = lstatSync(current).isSymbolicLink();
		} catch {
			return; // Missing from here on: it is created under a folder already checked.
		}
		if (!isLink) continue;
		let real: string;
		try {
			real = realpathSync(current);
		} catch {
			throw new Error(`Refusing to write through a broken symlink: ${rel}`);
		}
		if (!inside(realRoot, real)) throw new Error(`Refusing to write through a symlink that leaves the checkout: ${rel}`);
	}
}
