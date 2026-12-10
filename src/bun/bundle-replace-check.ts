import { accessSync, constants as fsConstants, readdirSync } from "node:fs";
import { dirname, join } from "node:path";

export interface BundleReplaceObstacle {
	dir: string;
	problem: "not-writable" | "not-readable";
}

function notWritable(dir: string): boolean {
	try {
		accessSync(dir, fsConstants.W_OK);
		return false;
	} catch {
		return true;
	}
}

/**
 * The first directory that would stop an in-place bundle swap (`rm` of the old tree,
 * `rename` of the new one into its parent), or null when the user owns all of it.
 * A swap that dies halfway deletes everything it could before the first locked dir.
 */
export function findBundleReplaceObstacle(bundlePath: string): BundleReplaceObstacle | null {
	const parent = dirname(bundlePath);
	if (notWritable(parent)) return { dir: parent, problem: "not-writable" };
	const pending = [bundlePath];
	while (pending.length > 0) {
		const dir = pending.pop() as string;
		if (notWritable(dir)) return { dir, problem: "not-writable" };
		try {
			for (const entry of readdirSync(dir, { withFileTypes: true })) {
				if (entry.isDirectory()) pending.push(join(dir, entry.name));
			}
		} catch {
			return { dir, problem: "not-readable" };
		}
	}
	return null;
}
