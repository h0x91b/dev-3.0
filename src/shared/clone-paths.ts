/** Spelling-insensitive identity of a clone path: `./dist/` and `dist` copy the same thing. */
function clonePathKey(path: string): string {
	return path.trim().replace(/^(\.\/)+/, "").replace(/\/+$/, "");
}

/** Joins path lists in order, keeping the first spelling of each path and dropping blanks. */
export function unionClonePaths(...lists: ReadonlyArray<readonly string[] | undefined>): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const list of lists) {
		for (const path of list ?? []) {
			const key = clonePathKey(path);
			if (key === "" || seen.has(key)) continue;
			seen.add(key);
			out.push(path);
		}
	}
	return out;
}

/**
 * What a new worktree actually receives: the resolved shared `clonePaths`, then the
 * personal `extraClonePaths`. `clonePaths: []` turns off only the shared list.
 */
export function effectiveClonePaths(config: { clonePaths?: readonly string[]; extraClonePaths?: readonly string[] }): string[] {
	return unionClonePaths(config.clonePaths, config.extraClonePaths);
}

/** The paths of `list` that `remove` does not name, in either spelling. */
export function withoutClonePaths(list: readonly string[] | undefined, remove: readonly string[] | undefined): string[] {
	const drop = new Set((remove ?? []).map(clonePathKey));
	return (list ?? []).filter((path) => !drop.has(clonePathKey(path)));
}
