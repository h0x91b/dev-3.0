/**
 * Where Claude Code keeps its user-level config for one launch. Claude Code reads
 * `CLAUDE_CONFIG_DIR` when set - settings.json, skills/ and its own .claude.json
 * all live inside it - and falls back to ~/.claude plus ~/.claude.json otherwise.
 * Anything dev3 writes for Claude must follow the same rule, or it lands in a
 * directory the agent never reads (`decisions/2026/10/01/claude-config-dir-everywhere.md`).
 */
import { createHash } from "node:crypto";
import path, { join } from "node:path";
import { type AgentAccountIdentity, ENV_UNSET } from "./agent-accounts";

// A folder can change logins. Keep provider identifiers out of the account dump.
export function claudeLoginDigest(identity: Pick<AgentAccountIdentity, "accountId" | "organizationId"> | null): string | undefined {
	if (!identity?.accountId) return undefined;
	return createHash("sha256").update(JSON.stringify([identity.accountId, identity.organizationId])).digest("hex");
}

/** Which subscription a Claude login spends: the person and the organization. Null unless both are known, since one person can hold several. */
export function claudeSubscriptionKey(identity: Pick<AgentAccountIdentity, "accountId" | "organizationId"> | null): string | null {
	return identity?.accountId && identity.organizationId ? (claudeLoginDigest(identity) ?? null) : null;
}

export interface ClaudeConfigLocation {
	/** The user-level config dir: skills/, settings.json, output-styles/. */
	dir: string;
	/** Claude Code's global state file (trust, per-project MCP state). */
	claudeJson: string;
	/** True when `CLAUDE_CONFIG_DIR` chose the dir, false for the ~/.claude default. */
	pinned: boolean;
}

/**
 * `~` expanded, separators normalized and trailing ones dropped, so one dir has one
 * spelling (registry, prune). A relative value is resolved against `cwd` - the agent's
 * cwd, which is what Claude uses. `pathApi` exists so tests can exercise Windows rules.
 */
export function normalizeClaudeConfigDir(
	raw: string | undefined,
	home: string,
	cwd?: string,
	pathApi: typeof path.posix = path,
): string | null {
	const trimmed = raw?.trim();
	if (!trimmed) return null;
	const homeRelative = trimmed === "~" || trimmed.startsWith("~/") || trimmed.startsWith(`~${pathApi.sep}`);
	let expanded = homeRelative ? home + trimmed.slice(1) : trimmed;
	expanded = cwd && !pathApi.isAbsolute(expanded) ? pathApi.resolve(cwd, expanded) : pathApi.normalize(expanded);
	const root = pathApi.parse(expanded).root;
	return expanded.length > root.length && expanded.endsWith(pathApi.sep) ? expanded.slice(0, -1) : expanded;
}

/** Resolve the config location from the env the agent will actually see, running in `cwd`. */
export function claudeConfigLocation(
	env: Record<string, string | undefined>,
	home: string,
	cwd?: string,
): ClaudeConfigLocation {
	const pinnedDir = normalizeClaudeConfigDir(env.CLAUDE_CONFIG_DIR, home, cwd);
	if (pinnedDir) return { dir: pinnedDir, claudeJson: join(pinnedDir, ".claude.json"), pinned: true };
	return { dir: join(home, ".claude"), claudeJson: join(home, ".claude.json"), pinned: false };
}

/** Explicit ~/.claude has its own .claude.json for usage, even though it allows account switching. */
export function explicitClaudeConfigDir(raw: string | null | undefined, home: string, cwd?: string): string | null {
	if (raw?.trim() === ENV_UNSET) return null;
	const location = claudeConfigLocation({ CLAUDE_CONFIG_DIR: raw ?? undefined }, home, cwd);
	return location.pinned ? location.dir : null;
}

/** Project pin for launch policy. The default folder still allows a managed account. */
export function pinnedClaudeConfigDir(raw: string | null | undefined, home: string, cwd?: string): string | null {
	const dir = explicitClaudeConfigDir(raw, home, cwd);
	return dir === join(home, ".claude") ? null : dir;
}

/**
 * The env a launched agent ends up with for config-dir purposes: the launch's own
 * env wins, the server's inherited env fills in, exactly as the launch script
 * exports over the inherited environment.
 */
export function launchClaudeConfigLocation(
	launchEnv: Record<string, string | undefined> | undefined,
	processEnv: Record<string, string | undefined>,
	home: string,
	cwd?: string,
): ClaudeConfigLocation {
	// The account switcher's "unset" sentinel means the launch clears the variable.
	if (launchEnv?.CLAUDE_CONFIG_DIR === ENV_UNSET) return claudeConfigLocation({}, home);
	const fromLaunch = launchEnv?.CLAUDE_CONFIG_DIR?.trim();
	return claudeConfigLocation({ CLAUDE_CONFIG_DIR: fromLaunch || processEnv.CLAUDE_CONFIG_DIR }, home, cwd);
}

/**
 * The dev3-managed Claude account a config dir belongs to, or null. Every managed
 * launch points `CLAUDE_CONFIG_DIR` at `<dev3Home>/agent-accounts/claude/<id>`, and
 * Claude Code forwards it to its teammates, so the dir names whose login is used.
 */
export function managedClaudeAccountIdForConfigDir(dir: string, dev3Home: string): string | null {
	const forward = (p: string) => p.replaceAll("\\", "/").replace(/\/+$/, "");
	const prefix = `${forward(dev3Home)}/agent-accounts/claude/`;
	const normalized = forward(dir);
	if (!normalized.startsWith(prefix)) return null;
	const id = normalized.slice(prefix.length);
	return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id) ? id : null;
}

export const CLAUDE_PIN_DUMPS = "claude-config-dirs";

// Separate files keep managed accounts, project pins and the system login from overwriting one another.
export function claudeDumpFilePath(
	accountId: string | null,
	baseDir: string,
	configDir: string | null = null,
): string {
	if (accountId) return join(baseDir, "claude", `${accountId}.json`);
	if (configDir) return join(baseDir, CLAUDE_PIN_DUMPS, `${configDirDumpName(configDir)}.json`);
	return join(baseDir, "claude.json");
}

/** A filesystem-safe, stable name for a config dir's dump. The dir itself is
 *  stored inside the dump, so the hash never has to be reversed. */
export function configDirDumpName(configDir: string): string {
	return createHash("sha256").update(configDir).digest("hex").slice(0, 16);
}
