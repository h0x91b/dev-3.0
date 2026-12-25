import { existsSync, lstatSync, readdirSync, realpathSync } from "node:fs";
import { claudeProjectsDir } from "../shared/conversation-search-core";
import { listPinnedClaudeConfigDirs } from "./claude-config-dirs";

/**
 * Where an agent CLI keeps its state on this machine — the home store PLUS every
 * dev3 agent account.
 *
 * dev3 injects `CLAUDE_CONFIG_DIR=~/.dev3.0/agent-accounts/claude/<id>` (and
 * `CODEX_HOME` for Codex) into the sessions it launches, so an account directory
 * IS that session's config directory: its transcripts land there and a scan of
 * the home store alone cannot see them. Every discovery path must resolve its
 * roots here, or half a machine's history is invisible.
 *
 * Missing directories are normal — a machine has whichever accounts it has.
 */

/** Account transcripts live in the machine's store, including for redirected app instances. */
export function agentAccountStoreRoot(home: string, kind: "claude" | "codex"): string {
	return `${home}/.dev3.0/agent-accounts/${kind}`;
}

/** Enumerate `~/.dev3.0/agent-accounts/<kind>/*`, newest-agnostic, existing only. */
function accountDirs(home: string, kind: "claude" | "codex"): string[] {
	const parent = agentAccountStoreRoot(home, kind);
	let entries: string[];
	try {
		entries = readdirSync(parent);
	} catch {
		return [];
	}
	return entries.map((entry) => `${parent}/${entry}`).filter((dir) => existsSync(dir));
}

/**
 * Claude config dirs: `~/.claude` first, then each agent account.
 *
 * An account whose directory is a symlink onto the home store is skipped — dev3
 * creates that shape for the "use my own login" account, and following it would
 * report every home transcript a second time.
 */
export function claudeConfigDirs(home: string, pinnedDirs: string[] = listPinnedClaudeConfigDirs()): string[] {
	const homeStore = `${home}/.claude`;
	const dirs = [homeStore];
	const homeReal = realpathOf(homeStore);
	for (const dir of accountDirs(home, "claude")) {
		if (isSymlink(dir) && homeReal && realpathOf(dir) === homeReal) continue;
		dirs.push(dir);
	}
	// Dirs a launch pinned through CLAUDE_CONFIG_DIR (e.g. each project's own .claude) hold transcripts too.
	const seen = new Set(dirs.map((dir) => realpathOf(dir) ?? dir));
	for (const dir of pinnedDirs) {
		const real = realpathOf(dir);
		if (!real || seen.has(real)) continue;
		seen.add(real);
		dirs.push(dir);
	}
	return dirs;
}

/**
 * The `projects/` dir of every Claude config dir, each real directory once: account
 * dirs often symlink it to one shared store, and reading it per account multiplies the work.
 */
export function claudeProjectRoots(home: string): string[] {
	const seen = new Set<string>();
	return claudeConfigDirs(home).map(claudeProjectsDir).filter((dir) => {
		const real = realpathOf(dir);
		if (!real || seen.has(real)) return false;
		seen.add(real);
		return true;
	});
}

/** Codex rollout stores: `~/.codex/sessions` plus each agent account's. */
export function codexSessionRoots(home: string): string[] {
	const roots = [`${home}/.codex/sessions`, ...accountDirs(home, "codex").map((dir) => `${dir}/sessions`)];
	return roots.filter((root) => existsSync(root));
}

function isSymlink(path: string): boolean {
	try {
		return lstatSync(path).isSymbolicLink();
	} catch {
		return false;
	}
}

function realpathOf(path: string): string | null {
	try {
		return realpathSync(path);
	} catch {
		return null;
	}
}
