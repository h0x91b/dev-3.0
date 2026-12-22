import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, relative } from "node:path";

/** Every variable that decides where dev3, an agent CLI or an XDG tool keeps its data. */
export const ROOT_VARIABLES = ["HOME", "DEV3_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "TMPDIR"] as const;

function inside(root: string, path: string): boolean {
	const rel = relative(root, path);
	return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

/**
 * Refuses to run unless every root is an existing directory under /tmp. An allowlist, because the real home cannot be
 * looked up to exclude it: Bun's `userInfo().homedir` echoes $HOME. Missing paths throw, so no symlink goes unresolved.
 */
export function requireSandbox(env: Record<string, string | undefined> = process.env): string {
	const declared = env.PROFILE_PROTOTYPE_ROOT;
	if (!declared) throw new Error("PROFILE_PROTOTYPE_ROOT must name a disposable directory");
	const root = realpathSync(declared);
	if (!inside(realpathSync("/tmp"), root)) throw new Error(`PROFILE_PROTOTYPE_ROOT must be under /tmp, not ${root}`);
	for (const name of ROOT_VARIABLES) {
		const value = env[name];
		if (!value || !inside(root, realpathSync(value))) throw new Error(`${name} must point inside ${root}`);
	}
	if (env === process.env && !inside(root, realpathSync(homedir()))) throw new Error("the runtime resolves a different home directory");
	return root;
}
