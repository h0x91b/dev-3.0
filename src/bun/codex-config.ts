import { copyFileSync, existsSync, lstatSync, readFileSync, readlinkSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { isInProjectTaskPath } from "../shared/project-storage";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { load } from "js-toml";
import { buildCodexHooks, AGENT_STATUS_HOOK_EVENTS, mentionsDev3Cli } from "../shared/agent-hooks";
import { type CliVersion, isCliVersionAtLeast, parseCliVersion } from "../shared/agent-model-cli-requirements";
import type { HookCliDialect } from "../shared/dev3-cli-path";
import { syncCodexDev3Rules } from "./codex-rules";
import { createLogger } from "./logger";
import { spawn } from "./spawn";
import { agentBinaryPathOverride, enforcedCustomBinaryPaths } from "./executable";
import { resolveBinaryPath } from "./rpc-handlers/shared-pure";
import { loadSettings } from "./settings";
import { DEV3_CODEX_DARK_PROFILE, DEV3_CODEX_LIGHT_PROFILE } from "./theme-state";

const log = createLogger("codex-config");

/**
 * The name of the dev3 permission profile and config profile in Codex config.
 * Used as [permissions.dev3] and [profiles.dev3].
 */
export const DEV3_CODEX_PROFILE = "dev3";
export const WORKSPACE_CODEX_PROFILE = "workspace";
/**
 * Read grant of the fallback `workspace` profile. `:root` matches Codex's own
 * default; `:minimal` used to be written here and silently narrowed the
 * filesystem sandbox of every Codex run outside dev3.
 */
const WORKSPACE_FALLBACK_READ_KEY = '":root"';
const WORKSPACE_FALLBACK_READ_LINE = `${WORKSPACE_FALLBACK_READ_KEY} = "read"`;

interface CodexPermissionsProfile {
	filesystem?: Record<string, unknown>;
	network?: {
		enabled?: boolean;
		/** Legacy form (codex < 0.119): array of allowed socket paths. */
		allow_unix_sockets?: string[];
		/**
		 * Current form (codex >= 0.119, PR openai/codex#15120): a sub-table mapping
		 * each socket path to "allow" | "deny" under
		 * `[permissions.<profile>.network.unix_sockets]`. The legacy array key is
		 * silently ignored by codex >= 0.119 (serde drops the unknown field), so on
		 * those versions the socket must be written as this map or it is never
		 * allowlisted. See decision record 081.
		 */
		unix_sockets?: Record<string, "allow" | "deny">;
	};
}

interface CodexConfig {
	default_permissions?: string;
	hooks?: Record<string, unknown>;
	features?: Record<string, unknown>;
	projects?: Record<string, { trust_level?: string; sandbox_mode?: string }>;
	profiles?: Record<string, Record<string, unknown>>;
	permissions?: Record<string, CodexPermissionsProfile | undefined>;
	tui?: Record<string, unknown>;
}

interface CodexConfigOptions {
	codexVersion?: string | null;
	/**
	 * How the hook command is spelled. Same reason `joinLike` exists: reading the
	 * host's dialect makes an assertion about the other platform's output
	 * impossible to write, and the tests then only ever cover the runner they are
	 * on. Production leaves it unset and gets the host's dialect.
	 */
	dialect?: HookCliDialect;
	/**
	 * Read roots of the Codex installation (see `codexInstallReadRoots`). When
	 * set, dev3-managed `# dev3: codex install` lines in the dev3 filesystem
	 * profile are reconciled to exactly this set. Unset leaves them untouched.
	 */
	codexInstallRoots?: string[];
}

type CodexVersion = CliVersion;

interface CodexSyntax {
	filesystemRootKey: ":project_roots" | ":workspace_roots";
	hooksFeatureKey: "codex_hooks" | "hooks";
	/**
	 * profile-v2: per-profile settings live in `~/.codex/<name>.config.toml`,
	 * and Codex rejects `[profiles.<name>]` blocks or top-level `profile = "<name>"`
	 * in the main config when `--profile <name>` is used. See codex PR #22647.
	 * Stays true for codex ≥0.134 — the file-based semantics did not go away when
	 * the `--profile-v2` *launch flag* was later removed (see issue #611).
	 */
	profileV2: boolean;
	/**
	 * unix-sockets-map: codex >= 0.119 reads the socket allowlist from a
	 * `[permissions.<profile>.network.unix_sockets]` map (path -> "allow"|"deny")
	 * instead of the legacy `allow_unix_sockets = [...]` array. The old array key
	 * is silently ignored on those versions. See codex PR #15120 and decision 081.
	 */
	unixSocketsAsMap: boolean;
}

const LEGACY_CODEX_SYNTAX: CodexSyntax = {
	filesystemRootKey: ":project_roots",
	hooksFeatureKey: "codex_hooks",
	profileV2: false,
	unixSocketsAsMap: false,
};

const CODEX_HOOKS_RENAME_VERSION: CodexVersion = { major: 0, minor: 129, patch: 0 };
const CODEX_WORKSPACE_ROOTS_RENAME_VERSION: CodexVersion = { major: 0, minor: 131, patch: 0 };
const CODEX_PROFILE_V2_VERSION: CodexVersion = { major: 0, minor: 134, patch: 0 };
const CODEX_UNIX_SOCKETS_MAP_VERSION: CodexVersion = { major: 0, minor: 119, patch: 0 };

const MANAGED_DEV3_PROFILES = [
	DEV3_CODEX_PROFILE,
	DEV3_CODEX_LIGHT_PROFILE,
	DEV3_CODEX_DARK_PROFILE,
] as const;

const DEV3_PROFILE_SETTINGS: Record<string, string> = {
	web_search: '"live"',
};

/**
 * Quote a value as a TOML basic string. A raw Windows path pasted into `"..."`
 * makes `C:\Users` the escape sequence `\U`, and TOML then demands eight hex
 * digits — which is why an unescaped path killed the whole config at parse time
 * (issue: `codex` refused to start on Windows). Escaping is a no-op for POSIX
 * paths, so macOS/Linux output stays byte-identical.
 */
export function tomlBasicString(value: string): string {
	let out = "";
	for (const char of value) {
		switch (char) {
			case "\\":
				out += "\\\\";
				break;
			case '"':
				out += '\\"';
				break;
			case "\n":
				out += "\\n";
				break;
			case "\r":
				out += "\\r";
				break;
			case "\t":
				out += "\\t";
				break;
			default:
				out +=
					char < "\u0020" || char === "\u007f"
						? `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`
						: char;
		}
	}
	return `"${out}"`;
}

/**
 * Join path segments in the SAME dialect as `base`, not the host's. These values
 * are written into a config file, so they must match the paths already in it:
 * node's `join` answers in the HOST's dialect, which turned a POSIX fixture into
 * `\Users\x\.codex` on the windows-latest runner and made this file red there
 * while macOS stayed green.
 */
export function joinLike(base: string, ...segments: string[]): string {
	const separator = /^[A-Za-z]:\\|\\/.test(base) ? "\\" : "/";
	const trimmed = base.endsWith(separator) ? base.slice(0, -separator.length) : base;
	return [trimmed, ...segments].join(separator);
}

/**
 * The filesystem grants dev3 writes into a permission profile. Paths are joined
 * with the platform separator (a native Windows path, not a `C:\Users\x/...`
 * hybrid) and quoted as TOML basic strings.
 */
function dev3FilesystemLines(userHome: string, dev3Home: string): string[] {
	return [
		`${tomlBasicString(joinLike(userHome, ".codex", "skills"))} = "read"`,
		`${tomlBasicString(joinLike(userHome, ".agents", "skills"))} = "read"`,
		`${tomlBasicString(dev3Home)} = "write"`,
	];
}

const CODEX_INSTALL_MARKER = "# dev3: codex install";

function codexInstallLine(root: string): string {
	return `${tomlBasicString(root)} = "read" ${CODEX_INSTALL_MARKER}`;
}

/**
 * Directories the dev3 profile must read so Codex's sandbox helper can exec its
 * own launcher: the dir of every link in the chain, plus the install root.
 */
export function codexInstallReadRoots(launcherPath: string): string[] {
	try {
		const links = [launcherPath];
		let current = launcherPath;
		for (let i = 0; i < 16 && lstatSync(current).isSymbolicLink(); i++) {
			current = resolve(dirname(current), readlinkSync(current));
			links.push(current);
		}
		const target = realpathSync(launcherPath);
		const linkDirs = links.slice(0, -1).map((link) => dirname(link));
		if (links.length === 1) return guardInstallRoots([dirname(launcherPath), dirname(target)]);
		return guardInstallRoots([...linkDirs, installRootOf(links[links.length - 1], target)]);
	} catch {
		return [];
	}
}

/**
 * Only the last link and the real file decide the root, so an intermediate link
 * (`~/.local/bin` -> Homebrew `bin`) cannot widen it to a common ancestor.
 */
function installRootOf(lastLink: string, target: string): string {
	const [a, b] = [lastLink, target].map((path) => {
		const dir = dirname(path);
		return (basename(dir) === "bin" ? dirname(dir) : dir).split("/");
	});
	const common: string[] = [];
	for (let i = 0; i < a.length && i < b.length && a[i] === b[i]; i++) common.push(a[i]);
	return common.join("/");
}

/** Drops roots that would expose far more than the install: `/`, top-level dirs, home and its ancestors, `~/.codex`. */
function guardInstallRoots(roots: string[]): string[] {
	const homes = new Set([homedir()]);
	try { homes.add(realpathSync(homedir())); } catch { /* No home dir to compare. */ }
	const tooWide = (root: string) =>
		root.split("/").filter(Boolean).length < 2 ||
		[...homes].some((home) => home === root || home.startsWith(`${root}/`) || root === join(home, ".codex"));
	return [...new Set(roots)].filter((root) => !tooWide(root));
}

/** Drop managed install lines that are no longer wanted, add the missing ones. */
function reconcileCodexInstallRoots(config: string, roots: string[]): string {
	const header = `[permissions.${DEV3_CODEX_PROFILE}.filesystem]`;
	const lines = config.split("\n");
	const start = lines.findIndex((line) => line.trim() === header);
	if (start === -1) return config;
	let end = lines.findIndex((line, i) => i > start && line.trimStart().startsWith("["));
	if (end === -1) end = lines.length;
	const wanted = new Set(roots.map(codexInstallLine));
	const isStale = (line: string) => line.trimEnd().endsWith(`= "read" ${CODEX_INSTALL_MARKER}`) && !wanted.has(line.trimEnd());
	const kept = lines.slice(start + 1, end).filter((line) => !isStale(line));
	let result = [...lines.slice(0, start + 1), ...kept, ...lines.slice(end)].join("\n");

	let existing: Set<string>;
	try {
		existing = new Set(Object.keys((load(result) as CodexConfig).permissions?.[DEV3_CODEX_PROFILE]?.filesystem ?? {}));
	} catch {
		return config;
	}
	for (const root of roots) {
		// An unmarked entry for the same path is the user's own; it stays as is.
		if (!existing.has(root)) result = insertAfterSectionHeader(result, header, codexInstallLine(root));
	}
	return result;
}

/** A quoted TOML string whose content still looks like a native Windows path. */
const WINDOWS_PATH_IN_BASIC_STRING = /"([A-Za-z]:\\[^"\n]*)"/g;

/**
 * Lines dev3 itself emits with a path in them. The repair below only touches
 * these shapes, so hand-written user content is never rewritten.
 */
const DEV3_PATH_LINE_SHAPES = [
	/^\s*\[projects\."/,
	/^\s*\[permissions\.[^\]]*\]\s*$/,
	/^\s*"[A-Za-z]:\\[^"\n]*"\s*=\s*"(read|write|allow|deny)"\s*$/,
	/^\s*allow_unix_sockets\s*=\s*\[/,
];

/**
 * Repair a config.toml that earlier dev3 versions made unparsable on Windows by
 * writing raw backslash paths into TOML basic strings. Every backslash inside a
 * dev3-shaped path string is escaped; `\t`/`\n`-looking segments (`C:\temp`)
 * are included because they parse into a control character instead of a path.
 * Returns null when nothing matched, so callers can tell "repaired" from
 * "still broken".
 */
export function repairWindowsPathEscapes(content: string): string | null {
	let changed = false;
	const repaired = content
		.split("\n")
		.map((line) => {
			if (!DEV3_PATH_LINE_SHAPES.some((shape) => shape.test(line))) return line;
			return line.replace(WINDOWS_PATH_IN_BASIC_STRING, (match, path: string) => {
				if (!path.includes("\\")) return match;
				changed = true;
				return tomlBasicString(path);
			});
		})
		.join("\n");

	return changed ? repaired : null;
}

/**
 * Repair only when the result actually parses. A file broken by something other
 * than our escaping bug is left exactly as the user wrote it.
 */
export function repairIfParsable(content: string): string | null {
	const repaired = repairWindowsPathEscapes(content);
	if (repaired == null) return null;
	try {
		load(repaired);
	} catch {
		return null;
	}
	return repaired;
}

/**
 * Copy an unparsable config.toml aside once before we rewrite it. The file
 * belongs to Codex and to the user, so the repair keeps an untouched original
 * next to it; a second run never overwrites the first backup.
 */
export function backupUnparsableCodexConfig(configPath: string, content: string): void {
	try {
		load(content);
		return; // parses fine — nothing to back up
	} catch {
		// fall through: the file is broken, keep a copy before repairing it
	}
	const backupPath = `${configPath}.dev3-backup`;
	if (existsSync(backupPath)) return;
	try {
		copyFileSync(configPath, backupPath);
		log.info("Backed up unparsable Codex config.toml before repair", { path: backupPath });
	} catch (err) {
		log.warn("Could not back up Codex config.toml (non-fatal)", { error: String(err) });
	}
}

// ---- [projects."<path>"] trust-entry pruning ----

/**
 * Decode one TOML key segment — bare, basic `"..."`, or literal `'...'` — and
 * report where it ended. Returns null for anything unexpected so the caller can
 * leave the block alone instead of guessing at a path.
 */
function readKeySegment(text: string, start: number): { value: string; next: number } | null {
	if (text[start] === "'") {
		const end = text.indexOf("'", start + 1);
		if (end === -1) return null;
		return { value: text.slice(start + 1, end), next: end + 1 };
	}
	if (text[start] === '"') {
		let value = "";
		let i = start + 1;
		while (i < text.length) {
			const char = text[i];
			if (char === '"') return { value, next: i + 1 };
			if (char !== "\\") {
				value += char;
				i++;
				continue;
			}
			const escape = text[i + 1];
			switch (escape) {
				case "\\":
				case '"':
					value += escape;
					i += 2;
					break;
				case "n":
					value += "\n";
					i += 2;
					break;
				case "r":
					value += "\r";
					i += 2;
					break;
				case "t":
					value += "\t";
					i += 2;
					break;
				case "b":
					value += "\b";
					i += 2;
					break;
				case "f":
					value += "\f";
					i += 2;
					break;
				case "u":
				case "U": {
					const width = escape === "u" ? 4 : 8;
					const digits = text.slice(i + 2, i + 2 + width);
					if (!new RegExp(`^[0-9a-fA-F]{${width}}$`).test(digits)) return null;
					value += String.fromCodePoint(Number.parseInt(digits, 16));
					i += 2 + width;
					break;
				}
				default:
					return null;
			}
		}
		return null;
	}
	const bare = /^[A-Za-z0-9_-]+/.exec(text.slice(start));
	if (bare == null) return null;
	return { value: bare[0], next: start + bare[0].length };
}

/** Split a dotted TOML key path into its decoded segments, or null if unparsable. */
function splitTomlKeyPath(text: string): string[] | null {
	const segments: string[] = [];
	let index = 0;
	while (index < text.length) {
		while (text[index] === " " || text[index] === "\t") index++;
		const segment = readKeySegment(text, index);
		if (segment == null) return null;
		segments.push(segment.value);
		index = segment.next;
		while (text[index] === " " || text[index] === "\t") index++;
		if (index >= text.length) break;
		if (text[index] !== ".") return null;
		index++;
	}
	return segments.length > 0 ? segments : null;
}

/** The project path a `[projects."…"]` header (or a sub-table of one) names. */
function projectPathFromHeader(line: string): string | null {
	const trimmed = line.trim();
	if (!trimmed.startsWith("[") || !trimmed.endsWith("]") || trimmed.startsWith("[[")) return null;
	const segments = splitTomlKeyPath(trimmed.slice(1, -1));
	if (segments == null || segments.length < 2 || segments[0] !== "projects") return null;
	return segments[1];
}

/** Deterministic serialization, so a before/after comparison ignores key order. */
function stableStringify(value: unknown): string {
	// js-toml decodes an integer past 2^53 as a BigInt, which JSON.stringify throws
	// on — one such key anywhere in the file would abort the whole prune.
	if (typeof value === "bigint") return `${value}n`;
	if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
	if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
	const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
	return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
}

/**
 * Drop the `[projects."<path>"]` blocks (and their sub-tables) for the given paths.
 *
 * A run of blank/comment lines at the end of a removed block is held back rather
 * than deleted: a comment sitting right above the next header belongs to that
 * header, and eating it would silently destroy the user's own text — the very
 * thing raw-text editing exists to avoid.
 */
function removeProjectBlocks(content: string, targets: Set<string>): string {
	return removeTableBlocks(content, (line) => {
		const projectPath = projectPathFromHeader(line);
		return projectPath != null && targets.has(projectPath);
	});
}

/**
 * Drop every table whose header the predicate selects, along with its
 * sub-tables' lines. Shared by the `[projects."…"]` and `[mcp_servers.…]`
 * pruners; see `removeProjectBlocks` for why trailing comments are held back.
 */
function removeTableBlocks(content: string, isTarget: (headerLine: string) => boolean): string {
	const out: string[] = [];
	let removing = false;
	let trailingBlanks = 0;
	let pending: string[] = [];

	const emit = (line: string): void => {
		if (line.trim() === "") trailingBlanks++;
		else trailingBlanks = 0;
		out.push(line);
	};

	for (const line of content.split("\n")) {
		const trimmed = line.trim();
		const isHeader = trimmed.startsWith("[") && trimmed.endsWith("]");
		if (isHeader) {
			if (isTarget(line)) {
				if (removing) {
					pending = []; // between two removed blocks — nothing to re-attach to
				} else {
					while (trailingBlanks > 0) {
						out.pop();
						trailingBlanks--;
					}
				}
				removing = true;
				continue;
			}
			if (removing) {
				for (const held of pending) emit(held);
				pending = [];
			}
			removing = false;
		}

		if (removing) {
			// A real key line proves the held run was inside the block, not before the next one.
			if (trimmed === "" || trimmed.startsWith("#")) pending.push(line);
			else pending = [];
			continue;
		}
		emit(line);
	}

	// At EOF there is no next header to re-attach to; keep the run only if it
	// carries a comment, so a removed trailing block does not leave blank lines.
	if (pending.some((held) => held.trim() !== "")) for (const held of pending) emit(held);

	return out.join("\n").replace(/\n{3,}/g, "\n\n");
}

/**
 * Remove `[projects."<path>"]` trust blocks the predicate selects, editing the
 * raw text so the user's comments, formatting and key order survive (js-toml
 * parses but cannot serialize, and a re-stringify would flatten the file).
 *
 * Fails closed: if the file does not parse, if the result does not parse, or if
 * the result differs from the input by anything other than exactly the selected
 * project keys, the original content is returned untouched. A broken
 * `config.toml` stops Codex from starting at all, so an unpruned entry is always
 * the cheaper outcome.
 */
export function pruneCodexProjectEntries(
	content: string,
	shouldRemove: (projectPath: string) => boolean,
	preParsed?: CodexConfig,
): string {
	let parsed: CodexConfig;
	if (preParsed != null) {
		parsed = preParsed;
	} else {
		try {
			parsed = load(content) as CodexConfig;
		} catch {
			log.warn("Could not parse Codex config.toml, leaving trust entries alone");
			return content;
		}
	}

	const targets = new Set(Object.keys(parsed.projects ?? {}).filter(shouldRemove));
	if (targets.size === 0) return content;

	const stripped = removeProjectBlocks(content, targets);

	let after: CodexConfig;
	try {
		after = load(stripped) as CodexConfig;
	} catch {
		log.warn("Pruning Codex trust entries would break config.toml, leaving it alone", {
			entries: targets.size,
		});
		return content;
	}

	const expected = { ...parsed, projects: { ...(parsed.projects ?? {}) } };
	for (const target of targets) delete expected.projects[target];
	if (Object.keys(expected.projects).length === 0) delete (expected as CodexConfig).projects;

	if (stableStringify(after) !== stableStringify(expected)) {
		log.warn("Pruning Codex trust entries changed unrelated config, leaving it alone", {
			entries: targets.size,
		});
		return content;
	}

	log.info("Pruned dev3 trust entries from Codex config.toml", { entries: targets.size });
	return stripped;
}

/**
 * Keys that describe how to reach an MCP server. Codex accepts a stdio server
 * (`command`) or a streamable-HTTP one (`url`); everything else in the body —
 * `tools`, `enabled` — is metadata and does NOT satisfy its transport check.
 * Anything unrecognized counts as a transport so an unknown-but-valid server
 * definition is never deleted.
 */
const MCP_NON_TRANSPORT_KEYS = new Set(["tools", "enabled"]);

interface CodexMcpConfig {
	mcp_servers?: Record<string, Record<string, unknown> | undefined>;
}

/** Server names whose body in this TOML text declares a transport. */
export function codexServersWithTransport(content: string | null): Set<string> {
	const names = new Set<string>();
	if (content == null) return names;
	let parsed: CodexMcpConfig;
	try {
		parsed = load(content) as CodexMcpConfig;
	} catch {
		return names;
	}
	for (const [name, body] of Object.entries(parsed.mcp_servers ?? {})) {
		if (body != null && Object.keys(body).some((key) => !MCP_NON_TRANSPORT_KEYS.has(key))) {
			names.add(name);
		}
	}
	return names;
}

/** The server name an `[mcp_servers.…]` header (or a sub-table of one) names. */
function mcpServerNameFromHeader(line: string): string | null {
	const trimmed = line.trim();
	if (!trimmed.startsWith("[") || !trimmed.endsWith("]") || trimmed.startsWith("[[")) return null;
	const segments = splitTomlKeyPath(trimmed.slice(1, -1));
	if (segments == null || segments.length < 2 || segments[0] !== "mcp_servers") return null;
	return segments[1];
}

/**
 * Drop `[mcp_servers.<name>.…]` tables that carry no transport anywhere in the
 * effective config. Codex persists per-tool approvals into the ACTIVE profile
 * file as `[mcp_servers.<name>.tools.<tool>]`; when the server's body later
 * disappears, that leftover table has no `command`/`url` and Codex refuses to
 * load the file at all ("invalid transport"), so the task dies at launch —
 * theme-dependent, because only the profile the user ran accumulated it
 * (issue #1640). `definedElsewhere` carries the servers the main `config.toml`
 * defines: those bodies rescue the tools table, so it stays.
 *
 * Fails closed exactly like `pruneCodexProjectEntries`: unparsable input, an
 * unparsable result, or any collateral change returns the original text.
 */
export function pruneOrphanedMcpServers(
	content: string,
	definedElsewhere: ReadonlySet<string> = new Set(),
): string {
	let parsed: CodexMcpConfig;
	try {
		parsed = load(content) as CodexMcpConfig;
	} catch {
		return content;
	}

	const withTransport = codexServersWithTransport(content);
	const targets = new Set(
		Object.keys(parsed.mcp_servers ?? {}).filter(
			(name) => !withTransport.has(name) && !definedElsewhere.has(name),
		),
	);
	if (targets.size === 0) return content;

	const stripped = removeTableBlocks(content, (line) => {
		const name = mcpServerNameFromHeader(line);
		return name != null && targets.has(name);
	});

	let after: CodexMcpConfig;
	try {
		after = load(stripped) as CodexMcpConfig;
	} catch {
		log.warn("Pruning orphaned Codex MCP entries would break the file, leaving it alone");
		return content;
	}

	const expected = { ...parsed, mcp_servers: { ...(parsed.mcp_servers ?? {}) } };
	for (const target of targets) delete expected.mcp_servers[target];
	if (Object.keys(expected.mcp_servers).length === 0) delete (expected as CodexMcpConfig).mcp_servers;

	if (stableStringify(after) !== stableStringify(expected)) {
		log.warn("Pruning orphaned Codex MCP entries changed unrelated config, leaving it alone");
		return content;
	}

	log.info("Pruned orphaned Codex MCP server entries", { servers: [...targets].join(", ") });
	return stripped;
}

/**
 * Whether a trusted path lives inside a dev3-owned root (`worktrees`, `harness-worktrees` or `ops`).
 * Separators are normalized because dev3 writes both dialects on Windows: trust
 * entries come from `realpath` (backslashes) while `DEV3_HOME` is built with
 * forward slashes. The roots themselves are NOT dev3 trust paths — dev3 trusts
 * the worktrees root deliberately and permanently.
 */
export function isDev3TrustPath(projectPath: string, dev3Home: string): boolean {
	const normalize = (value: string) => value.replaceAll("\\", "/").replace(/\/+$/, "");
	const root = normalize(dev3Home);
	const target = normalize(projectPath);
	return [`${root}/worktrees/`, `${root}/harness-worktrees/`, `${root}/ops/`].some((prefix) => target.startsWith(prefix)) || isInProjectTaskPath(target);
}

/**
 * Remove the `[projects."<path>"]` trust blocks the predicate selects from
 * `<homePath>/.codex/config.toml`, and report how many went. Best-effort: a
 * missing, unreadable or unparsable config leaves the file exactly as it is.
 *
 * The caller owns the policy (see `worktree-trust.ts`); this owns the file.
 */
export function pruneCodexTrustEntries(
	homePath: string,
	shouldRemove: (projectPath: string) => boolean,
): number {
	const configPath = joinLike(homePath, ".codex", "config.toml");
	let content: string;
	try {
		content = readFileSync(configPath, "utf-8");
	} catch {
		return 0; // no config, nothing to prune
	}

	let removed = 0;
	const updated = pruneCodexProjectEntries(content, (projectPath) => {
		if (!shouldRemove(projectPath)) return false;
		removed++;
		return true;
	});
	if (updated === content) return 0;

	writeFileSync(configPath, updated, "utf-8");
	return removed;
}

export function getCodexSyntaxForVersion(versionText: string | null | undefined): CodexSyntax {
	const version = versionText != null ? parseCliVersion(versionText) : null;
	return {
		filesystemRootKey: isCliVersionAtLeast(version, CODEX_WORKSPACE_ROOTS_RENAME_VERSION)
			? ":workspace_roots"
			: LEGACY_CODEX_SYNTAX.filesystemRootKey,
		hooksFeatureKey: isCliVersionAtLeast(version, CODEX_HOOKS_RENAME_VERSION)
			? "hooks"
			: LEGACY_CODEX_SYNTAX.hooksFeatureKey,
		profileV2: isCliVersionAtLeast(version, CODEX_PROFILE_V2_VERSION),
		unixSocketsAsMap: isCliVersionAtLeast(version, CODEX_UNIX_SOCKETS_MAP_VERSION),
	};
}

export type CodexProfileLaunchFlag = "--profile" | "--profile-v2";

/**
 * Decide which profile-selection flag a Codex binary accepts, from its `--help`
 * text. `--profile-v2` existed only in a short transition window: it was added
 * 2026-05-14 (#17141) and renamed to `--profile`/`-p` on 2026-05-21 (#23883),
 * keeping the same file-based semantics. Newer codex rejects `--profile-v2`
 * outright (exit 2).
 *
 * Order matters: transition-window binaries list BOTH `--profile` (legacy v1)
 * and `--profile-v2` (new file-based), so `--profile-v2` must be preferred when
 * present. Version numbers do not map reliably to the rename, so we feature-
 * detect from help text instead. See issue #611.
 */
export function pickCodexProfileLaunchFlag(helpText: string): CodexProfileLaunchFlag {
	if (/--profile-v2(?![\w-])/.test(helpText)) return "--profile-v2";
	return "--profile";
}

/**
 * Probe the installed Codex's `--help` to pick the profile launch flag.
 * Falls back to `--profile` (the modern, post-rename flag) when help can't be
 * read — it is the safe default since `--profile-v2` is the flag that crashes.
 */
export async function detectCodexProfileLaunchFlag(): Promise<CodexProfileLaunchFlag> {
	return pickCodexProfileLaunchFlag(await detectCodexHelp() ?? "");
}

/** The flag that runs enabled hooks without persisted per-hook trust. */
export const CODEX_HOOK_TRUST_BYPASS_FLAG = "--dangerously-bypass-hook-trust";

/**
 * Whether the installed Codex accepts the hook-trust bypass, read from its
 * `--help`. dev3 declares its own hooks in the user's config.toml, where Codex
 * reports them as `trustStatus: "untrusted"` and then silently never runs them;
 * the alternative to this flag is writing per-hook `trusted_hash` values, which
 * costs an app-server round trip before every launch. Feature-detected rather
 * than version-gated for the same reason as the profile flag: a codex that does
 * not know the flag exits 2 and the session never starts.
 */
export function supportsCodexHookTrustBypass(helpText: string): boolean {
	return new RegExp(`${CODEX_HOOK_TRUST_BYPASS_FLAG}(?![\\w-])`).test(helpText);
}

/** Probe the installed Codex's `--help`. Unreadable help means "assume not". */
export async function detectCodexHookTrustBypass(): Promise<boolean> {
	return supportsCodexHookTrustBypass(await detectCodexHelp() ?? "");
}

let codexHelpProbe: Promise<string | null> | undefined;

function detectCodexHelp(): Promise<string | null> {
	return codexHelpProbe ??= probeCodex("--help");
}

export function resetCodexHelpProbe(): void {
	codexHelpProbe = undefined;
}

const codexVersionProbes = new Map<string, { fingerprint: string; probe: Promise<string | null> }>();

export function resetCodexVersionProbe(): void {
	codexVersionProbes.clear();
}

/** What the name resolves to on disk right now. An upgrade keeps the path but
 *  changes this: Homebrew re-points its symlink into a new versioned dir, npm
 *  rewrites the file in place (new inode, size or mtime). */
function binaryFingerprint(binary: string): string {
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

/** `<binary> --version`, probed once per binary on disk: the launch gate and the
 *  model picker must read the same answer for the binary a launch actually runs.
 *  `fresh` re-runs the probe even when the binary looks unchanged. */
export function detectCodexVersion(binary = "codex", opts: { fresh?: boolean } = {}): Promise<string | null> {
	const fingerprint = binaryFingerprint(binary);
	const hit = codexVersionProbes.get(binary);
	if (!opts.fresh && hit?.fingerprint === fingerprint) return hit.probe;
	const probe = probeCodex("--version", binary);
	codexVersionProbes.set(binary, { fingerprint, probe });
	return probe;
}

async function probeCodex(flag: "--version" | "--help", binary = "codex"): Promise<string | null> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let proc: ReturnType<typeof spawn> | undefined;
	const readers: ReadableStreamDefaultReader<Uint8Array>[] = [];
	try {
		proc = spawn([binary, flag], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
		const read = async (stream: ReadableStream<Uint8Array> | undefined): Promise<string> => {
			if (!stream) return "";
			const reader = stream.getReader();
			readers.push(reader);
			const decoder = new TextDecoder();
			let output = "";
			for (;;) {
				const { done, value } = await reader.read();
				if (done) return output + decoder.decode();
				output += decoder.decode(value, { stream: true });
				if (output.length > 65_536) throw new Error("Codex probe output exceeded limit");
			}
		};
		const result = await Promise.race([
			Promise.all([proc.exited, read(proc.stdout), read(proc.stderr)]),
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new Error("Codex probe timed out after 2000ms")), 2_000);
			}),
		]);
		const [exitCode, stdout, stderr] = result;
		if (exitCode !== 0) return null;
		return flag === "--help" ? `${stdout}\n${stderr}`.trim() || null : stdout.trim() || stderr.trim() || null;
	} catch (err) {
		try { proc?.kill(9); } catch { /* The child may already have exited. */ }
		log.warn("Codex probe failed", { flag, error: String(err) });
		return null;
	} finally {
		if (timer) clearTimeout(timer);
		for (const reader of readers) void reader.cancel().catch(() => {});
	}
}

/**
 * Codex install roots to grant; undefined (leave grants alone) off macOS or when
 * no launcher resolves. An empty list still prunes the stale managed lines.
 */
export async function resolveCodexInstallRoots(platform: NodeJS.Platform = process.platform): Promise<string[] | undefined> {
	if (platform !== "darwin") return undefined;
	const settings = await loadSettings();
	const override = agentBinaryPathOverride("builtin-codex", "codex", settings.agentBinaryPaths, enforcedCustomBinaryPaths(settings));
	const launcher = resolveBinaryPath("codex", override).resolvedPath;
	if (!launcher) return undefined;
	return codexInstallReadRoots(launcher);
}

/**
 * Ensure the Codex config.toml has:
 * 1. The dev3 worktree project trusted
 * 2. A generic [permissions.workspace] fallback profile + default_permissions
 * 3. A dedicated [permissions.dev3] permission profile with filesystem + network access
 * 4. Dedicated [profiles.dev3*] config profiles for dev3 launches
 *
 * Preserves the user's `default_permissions` when already set. If missing,
 * creates a generic `workspace` permission profile and sets it as the default
 * so Codex accepts configs that define [permissions.*] profiles.
 *
 * That fallback governs every Codex run outside dev3, so its filesystem grant
 * mirrors Codex's own built-in default (`:root` read) instead of tightening it.
 *
 * Uses js-toml to parse and inspect the config, but writes via text
 * manipulation to preserve comments and user formatting.
 */
/**
 * Whether the config still carries the narrow fallback profile an older dev3
 * wrote: `default_permissions = "workspace"` whose only filesystem grant is
 * `":minimal" = "read"`.
 *
 * That profile governs every Codex run outside dev3, is narrower than Codex's
 * own default, and is how standalone Codex broke on Homebrew installs. dev3
 * wrote it, so dev3 takes it back out — the fingerprint is deliberately exact,
 * and a profile carrying anything else is somebody's own and stays untouched.
 */
export function hasNarrowedWorkspaceProfile(parsed: CodexConfig): boolean {
	if (parsed.default_permissions !== WORKSPACE_CODEX_PROFILE) return false;
	const filesystem = (parsed.permissions?.[WORKSPACE_CODEX_PROFILE] as CodexPermissionsProfile | undefined)?.filesystem;
	// Root-key subtables (`:project_roots`) parse as nested objects, not grants.
	const grants = Object.entries(filesystem ?? {}).filter(([, mode]) => typeof mode === "string");
	return grants.length === 1 && grants[0][0] === ":minimal" && grants[0][1] === "read";
}

export function ensureCodexConfig(
	content: string | null,
	worktreesPath: string,
	socketsPath: string,
	trustedPaths: string[] = [],
	options: CodexConfigOptions = {},
): string {
	let config = content ?? "";
	let parsed: CodexConfig = {};
	const syntax = getCodexSyntaxForVersion(options.codexVersion);
	// Derive absolute paths from worktreesPath (e.g. /Users/x/.dev3.0/worktrees)
	const dev3Home = dirname(worktreesPath); // /Users/x/.dev3.0
	const userHome = dirname(dev3Home); // /Users/x

	if (config.trim().length > 0) {
		try {
			parsed = load(config) as CodexConfig;
		} catch {
			const repaired = repairIfParsable(config);
			if (repaired == null) {
				log.warn("Could not parse existing Codex config.toml, skipping patching");
				return config;
			}
			config = repaired;
			parsed = load(config) as CodexConfig;
			log.info("Repaired unescaped Windows paths in Codex config.toml");
		}
	}

	// --- 0. Clean up legacy sections ---
	config = cleanupLegacySections(config);
	if (syntax.profileV2) {
		// Codex ≥0.134 rejects `[profiles.<name>]` blocks and top-level
		// `profile = "<name>"` selectors when `--profile <name>` is used. Per-profile
		// settings now live in `~/.codex/<name>.config.toml` (written by
		// ensureCodexConfigFile). Strip the legacy entries from the main config.
		config = removeManagedDev3ProfileSections(config);
		config = removeManagedTopLevelProfileSelector(config);
	} else {
		config = commentOutManagedProfileThemeLines(config);
	}
	config = migrateManagedCodexSyntax(config, syntax);
	// Re-parse after cleanup
	if (config.trim().length > 0) {
		try {
			parsed = load(config) as CodexConfig;
		} catch {
			return config;
		}
	}

	// --- 1. Ensure trusted [projects."<path>"] entries ---
	for (const trustedPath of new Set([worktreesPath, ...trustedPaths])) {
		if (!trustedPath) continue;
		if (parsed.projects?.[trustedPath] != null) continue;
		const block = `\n[projects.${tomlBasicString(trustedPath)}]\ntrust_level = "trusted"\n`;
		config = appendBlock(config, block);
	}

	// --- 2. Ensure [permissions.dev3] permission profile ---
	const dev3Perm = parsed.permissions?.[DEV3_CODEX_PROFILE] as CodexPermissionsProfile | undefined;

	if (dev3Perm == null) {
		// Add entire permissions.dev3 block
		const block = [
			"",
			`[permissions.${DEV3_CODEX_PROFILE}.filesystem]`,
			'":minimal" = "read"',
			...dev3FilesystemLines(userHome, dev3Home),
			...[...new Set(options.codexInstallRoots)].map(codexInstallLine),
			"",
			filesystemRootsHeader(DEV3_CODEX_PROFILE, syntax.filesystemRootKey),
			'"." = "write"',
			"",
			`[permissions.${DEV3_CODEX_PROFILE}.network]`,
			"enabled = true",
			...dev3NetworkSocketLines(socketsPath, syntax),
			"",
		].join("\n");
		config = appendBlock(config, block);
	} else {
		// Permission profile exists — ensure network section has our socket
		const dev3Net = dev3Perm.network;
		const netHeader = `[permissions.${DEV3_CODEX_PROFILE}.network]`;

		if (dev3Net == null) {
			const block = `\n${netHeader}\nenabled = true\n${dev3NetworkSocketLines(socketsPath, syntax).join("\n")}\n`;
			config = appendBlock(config, block);
		} else {
			if (dev3Net.enabled !== true) {
				config = insertAfterSectionHeader(config, netHeader, "enabled = true");
			}
			config = syntax.unixSocketsAsMap
				? ensureDev3UnixSocketsMap(config, dev3Net, socketsPath)
				: ensureDev3UnixSocketsArray(config, dev3Net, socketsPath);
		}

		// Ensure skill directories are readable and dev3 data dir is writable
		const fsHeader = `[permissions.${DEV3_CODEX_PROFILE}.filesystem]`;
		const requiredFsPaths = [
			...dev3FilesystemLines(userHome, dev3Home),
		];
		for (const fsLine of requiredFsPaths) {
			if (!config.includes(fsLine)) {
				config = insertAfterSectionHeader(config, fsHeader, fsLine);
			}
		}
		if (options.codexInstallRoots) {
			config = reconcileCodexInstallRoots(config, [...new Set(options.codexInstallRoots)]);
		}
		config = ensureFilesystemRootAccess(config, DEV3_CODEX_PROFILE, syntax.filesystemRootKey);
	}

	// --- 3. Ensure default_permissions points to a valid generic workspace profile ---
	if (parsed.default_permissions == null) {
		const workspacePerm = parsed.permissions?.[WORKSPACE_CODEX_PROFILE] as CodexPermissionsProfile | undefined;
		const workspaceFsHeader = `[permissions.${WORKSPACE_CODEX_PROFILE}.filesystem]`;
		const workspaceProjectRootsHeader = filesystemRootsHeader(WORKSPACE_CODEX_PROFILE, syntax.filesystemRootKey);
		const workspaceNetworkHeader = `[permissions.${WORKSPACE_CODEX_PROFILE}.network]`;

		if (workspacePerm == null) {
			const block = [
				"",
				`[permissions.${WORKSPACE_CODEX_PROFILE}.filesystem]`,
				WORKSPACE_FALLBACK_READ_LINE,
				"",
				workspaceProjectRootsHeader,
				'"." = "write"',
				"",
				workspaceNetworkHeader,
				"enabled = true",
				"",
			].join("\n");
			config = appendBlock(config, block);
		} else {
			if (workspacePerm.filesystem == null) {
				const block = `\n${workspaceFsHeader}\n${WORKSPACE_FALLBACK_READ_LINE}\n`;
				config = appendBlock(config, block);
			} else {
				config = upsertSectionLine(config, workspaceFsHeader, WORKSPACE_FALLBACK_READ_KEY, '"read"');
			}

			if (!config.includes(workspaceProjectRootsHeader)) {
				const block = `\n${workspaceProjectRootsHeader}\n"." = "write"\n`;
				config = appendBlock(config, block);
			} else {
				config = upsertSectionLine(config, workspaceProjectRootsHeader, '"."', '"write"');
			}

			if (workspacePerm.network == null) {
				const block = `\n${workspaceNetworkHeader}\nenabled = true\n`;
				config = appendBlock(config, block);
			} else if (workspacePerm.network.enabled !== true) {
				config = upsertSectionLine(config, workspaceNetworkHeader, "enabled", "true");
			}
		}

		config = upsertRootLine(config, "default_permissions", '"workspace"');
	}
	else if (hasNarrowedWorkspaceProfile(parsed)) {
		// dev3 wrote this profile, and it is narrower than Codex's own default —
		// which is what stops standalone Codex from starting on a Homebrew install.
		// So dev3 widens it back on the next launch, at the same moment it patches
		// everything else in this file. The fingerprint above is exact, so a
		// profile carrying any other grant is the user's and is left alone.
		config = upsertSectionLine(
			config,
			`[permissions.${WORKSPACE_CODEX_PROFILE}.filesystem]`,
			WORKSPACE_FALLBACK_READ_KEY,
			'"read"',
		);
	}

	// --- 4. Ensure [profiles.dev3*] config profiles ---
	// On Codex ≥0.134 these profiles live in separate per-profile files (handled
	// by ensureCodexConfigFile via ensureCodexProfileFile). For older Codex we
	// keep the legacy in-main-config form.
	if (!syntax.profileV2) {
		for (const name of MANAGED_DEV3_PROFILES) {
			config = ensureProfileSettings(config, name, DEV3_PROFILE_SETTINGS);
		}
	}

	// --- 5. Ensure [features] hooks/codex_hooks = true ---
	const codexHooksEnabled = parsed.features?.[syntax.hooksFeatureKey] === true;
	if (!codexHooksEnabled) {
		const featuresHeader = "[features]";
		if (!config.includes(featuresHeader)) {
			config = appendBlock(config, `\n${featuresHeader}\n${syntax.hooksFeatureKey} = true\n`);
		} else {
			config = upsertSectionLine(config, featuresHeader, syntax.hooksFeatureKey, "true");
		}
	}

	// --- 6. Seed [tui] whimsy = false once ---
	// Codex's "Astra composer stars" repaint the area behind the input every
	// 150ms for as long as the composer is on screen (its own
	// tui/src/bottom_pane/chat_composer/sparkle.rs). Measured on codex-cli
	// 0.154.0: an idle pane emits ~187 KB in 20 seconds and nothing else. In a
	// dev3 pane that is pure cost — the animation is decorative, it inflates
	// every terminal it runs in, and the effect only exists at all because the
	// model happens to be named `*astra*`.
	//
	// Written ONLY when the key is absent, never forced: a user who sets it back
	// to `true` keeps it across restarts. Codex's own default is `true`, so
	// nobody spells it out and in practice every install gets the quiet default.
	if (parsed.tui?.whimsy === undefined) {
		config = upsertSectionLine(config, "[tui]", "whimsy", "false");
	}

	// --- 7. Ensure dev3's status hooks are declared in the file ---
	config = ensureDev3HooksBlock(config, options.dialect);

	return config;
}

const DEV3_HOOKS_BEGIN = "# >>> dev3 status hooks (generated — do not edit) >>>";
const DEV3_HOOKS_END = "# <<< dev3 status hooks <<<";
const DEV3_HOOKS_BLOCK = new RegExp(
	`\\n*${DEV3_HOOKS_BEGIN.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[\\s\\S]*?${
		DEV3_HOOKS_END.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
	}\\n?`,
	"g",
);

/**
 * Serialize dev3's Codex status hooks as TOML array-of-tables.
 *
 * Codex reads hooks from the file `$CODEX_HOME/config.toml` (`source: "user"`),
 * from a project checkout, or from `-c` session flags — and it does NOT see a
 * linked worktree's own `.codex/hooks.json`, which is why dev3 used to pass them
 * as one `-c hooks={...}` argument. That argument never survived the Windows
 * command line, so the definitions live here instead: a file, no argv, no
 * quoting. Commands go through `tomlBasicString`, so a Windows CLI path cannot
 * turn `C:\Users` into a broken escape.
 */
export function buildDev3CodexHooksBlock(options?: { dialect?: HookCliDialect }): string {
	const lines: string[] = [DEV3_HOOKS_BEGIN];
	for (const [event, groups] of Object.entries(buildCodexHooks(options))) {
		for (const group of groups) {
			lines.push("", `[[hooks.${event}]]`);
			if (group.matcher) lines.push(`matcher = ${tomlBasicString(group.matcher)}`);
			for (const hook of group.hooks) {
				lines.push("", `[[hooks.${event}.hooks]]`);
				lines.push(`type = ${tomlBasicString(hook.type)}`);
				lines.push(`command = ${tomlBasicString(hook.command)}`);
				if (typeof hook.timeout === "number") lines.push(`timeout = ${hook.timeout}`);
			}
		}
	}
	lines.push("", DEV3_HOOKS_END, "");
	return lines.join("\n");
}

/**
 * Replace the managed hooks block, or append it when absent. Delimited by marker
 * comments so the user's own `[[hooks.*]]` entries — which are legal beside ours,
 * TOML arrays of tables simply accumulate — are never touched.
 *
 * The markers alone are not enough to stay idempotent: a block whose opening
 * marker is gone (this file is also edited by hand and by other tools) stops
 * matching, and every launch would append one more copy — six live hooks become
 * twelve, and a stranger's Codex session pays for all of them. So anything left
 * that is unmistakably ours is collected by content too.
 */
function ensureDev3HooksBlock(config: string, dialect?: HookCliDialect): string {
	const stripped = stripOrphanedDev3HookTables(config.replace(DEV3_HOOKS_BLOCK, "\n"));
	return appendBlock(stripped, `\n${buildDev3CodexHooksBlock({ dialect })}`);
}

/** `[[hooks.<Event>]]`, the head of one array-of-tables group. */
const HOOKS_GROUP_HEADER = /^\[\[hooks\.([A-Za-z_][A-Za-z0-9_]*)\]\]$/;

/** An event dev3 declares itself. A group on any other event is never ours. */
function isDev3StatusEvent(event: string): boolean {
	return (AGENT_STATUS_HOOK_EVENTS as readonly string[]).includes(event);
}

/**
 * Our own status handler, in every spelling that can be left behind: guarded or
 * bare, POSIX tilde or a quoted Windows path. Mentioning the CLI is NOT enough —
 * a hook the user wrote themselves may call `dev3` for their own reasons (a
 * `task move` on their own event), and collecting that would delete their work.
 */
function isDev3CodexHookCommand(command: string): boolean {
	if (!mentionsDev3Cli(command)) return false;
	return /(^|[\s'"])hook\s+codex(['"\s]|$)/.test(command);
}

/**
 * Drop `[[hooks.*]]` groups whose every handler is a dev3 command — the copies a
 * lost marker orphaned. A group holding anything else is left completely alone:
 * the user may legally put their own handler next to ours.
 *
 * Same proof as `pruneCodexProjectEntries`: the edit is re-parsed and compared
 * against the shape we intended, and anything unexpected means the file keeps
 * its original text.
 */
function stripOrphanedDev3HookTables(config: string): string {
	if (!config.includes("[[hooks.")) return config;

	let parsed: CodexConfig;
	try {
		parsed = load(config) as CodexConfig;
	} catch {
		return config;
	}
	if (parsed.hooks == null) return config;

	const lines = config.split("\n");
	const keep: string[] = [];
	const removedPerEvent = new Map<string, number>();
	let index = 0;

	while (index < lines.length) {
		const match = lines[index].trim().match(HOOKS_GROUP_HEADER);
		if (match == null) {
			keep.push(lines[index]);
			index += 1;
			continue;
		}

		const event = match[1];
		const subHeader = `[[hooks.${event}.hooks]]`;
		let end = index + 1;
		while (end < lines.length) {
			const trimmed = lines[end].trim();
			if (trimmed.startsWith("[") && trimmed !== subHeader) break;
			end += 1;
		}

		const body = lines.slice(index, end);
		const commands = body
			.map((line) => line.trim().match(/^command\s*=\s*"(.*)"$/))
			.filter((m): m is RegExpMatchArray => m != null)
			.map((m) => m[1]);
		if (
			isDev3StatusEvent(event) && commands.length > 0
			&& commands.every((command) => isDev3CodexHookCommand(unescapeTomlBasic(command)))
		) {
			removedPerEvent.set(event, (removedPerEvent.get(event) ?? 0) + 1);
			// Trailing blanks and our own leftover marker comments belong to the block.
			while (keep.length > 0 && isDroppableLead(keep[keep.length - 1])) keep.pop();
			index = end;
			continue;
		}

		keep.push(...body);
		index = end;
	}

	if (removedPerEvent.size === 0) return config;

	const stripped = keep.join("\n").replace(/\n{3,}/g, "\n\n");
	const expected = expectedAfterHookRemoval(parsed, removedPerEvent);
	let after: CodexConfig;
	try {
		after = load(stripped) as CodexConfig;
	} catch {
		log.warn("Collecting orphaned dev3 hook entries would break config.toml, leaving it alone");
		return config;
	}
	if (expected == null || stableStringify(after) !== stableStringify(expected)) {
		log.warn("Collecting orphaned dev3 hook entries changed unrelated config, leaving it alone");
		return config;
	}

	log.info("Collected orphaned dev3 hook entries from Codex config.toml", {
		groups: [...removedPerEvent.values()].reduce((sum, count) => sum + count, 0),
	});
	return stripped;
}

function isDroppableLead(line: string): boolean {
	const trimmed = line.trim();
	return trimmed === "" || trimmed === DEV3_HOOKS_BEGIN || trimmed === DEV3_HOOKS_END;
}

/** Undo the escaping `tomlBasicString` applies, so Windows commands still match. */
function unescapeTomlBasic(value: string): string {
	return value.replaceAll("\\\\", "\\").replaceAll('\\"', '"');
}

/**
 * The config we expect after the removal: the parsed original with every
 * all-dev3 group filtered out of the named events. Returns null when the text
 * edit and the parsed view disagree on how many groups that is — the signal to
 * leave the file untouched.
 */
function expectedAfterHookRemoval(
	parsed: CodexConfig,
	removedPerEvent: Map<string, number>,
): CodexConfig | null {
	const hooks: Record<string, unknown> = { ...(parsed.hooks ?? {}) };
	for (const [event, count] of removedPerEvent) {
		const groups = hooks[event];
		if (!Array.isArray(groups)) return null;
		const remaining = groups.filter((group) => !isAllDev3Group(group));
		if (groups.length - remaining.length !== count) return null;
		if (remaining.length === 0) delete hooks[event];
		else hooks[event] = remaining;
	}
	const expected: CodexConfig = { ...parsed, hooks };
	if (Object.keys(hooks).length === 0) delete expected.hooks;
	return expected;
}

/** A parsed `[[hooks.<Event>]]` group whose every handler command is dev3's. */
function isAllDev3Group(group: unknown): boolean {
	if (group == null || typeof group !== "object") return false;
	const handlers = (group as { hooks?: unknown }).hooks;
	if (!Array.isArray(handlers) || handlers.length === 0) return false;
	return handlers.every((handler) => {
		const command = (handler as { command?: unknown } | null)?.command;
		return typeof command === "string" && isDev3CodexHookCommand(command);
	});
}

/**
 * Remove legacy [permissions.network] section injected by early dev3 versions
 * (old flat syntax, pre-0.114). Only removes if it contains `.dev3.0/sockets`.
 *
 * Does NOT touch [permissions.workspace.*] — those may be the user's own config.
 */
function cleanupLegacySections(content: string): string {
	if (content.includes(".dev3.0/sockets")) {
		content = removeSectionByHeader(content, "[permissions.network]");
	}
	return content;
}

/**
 * Remove the complete managed dev3 profile namespace, including nested tables
 * such as `[profiles.dev3-dark.tui]`. Removing only the exact parent header
 * leaves a legacy profile table behind because TOML treats nested headers as
 * independent sections.
 */
function removeManagedDev3ProfileSections(content: string): string {
	const lines = content.split("\n");
	const out: string[] = [];
	let removing = false;
	let trailingBlanks = 0;

	for (const line of lines) {
		const trimmed = line.trim();
		if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
			const header = trimmed.slice(1, -1);
			const isManaged = MANAGED_DEV3_PROFILES.some(
				(name) => header === `profiles.${name}` || header.startsWith(`profiles.${name}.`),
			);
			if (isManaged) {
				if (!removing) {
					while (trailingBlanks > 0) {
						out.pop();
						trailingBlanks--;
					}
				}
				removing = true;
				continue;
			}
			removing = false;
		}

		if (removing) continue;
		if (trimmed === "") {
			trailingBlanks++;
		} else {
			trailingBlanks = 0;
		}
		out.push(line);
	}

	return out.join("\n").replace(/\n{3,}/g, "\n\n");
}

/**
 * Drop a top-level `profile = "dev3"|"dev3-light"|"dev3-dark"` selector. Codex
 * ≥0.134 rejects it alongside `--profile <name>`, and we never write it from
 * dev-3.0 — but earlier dev-3.0 versions, Codex itself, or user edits may
 * have introduced it.
 */
function removeManagedTopLevelProfileSelector(content: string): string {
	const profilePattern = new RegExp(
		`^[ \\t]*profile[ \\t]*=[ \\t]*"(${MANAGED_DEV3_PROFILES.join("|")})"[ \\t]*\\r?\\n?`,
		"m",
	);
	return content.replace(profilePattern, "");
}

function commentOutManagedProfileThemeLines(content: string): string {
	const managedHeaders = new Set([
		`[profiles.${DEV3_CODEX_LIGHT_PROFILE}]`,
		`[profiles.${DEV3_CODEX_DARK_PROFILE}]`,
	]);
	const lines = content.split("\n");
	let inManagedProfile = false;

	return lines.map((line) => {
		const trimmed = line.trim();
		if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
			inManagedProfile = managedHeaders.has(trimmed);
		}
		if (inManagedProfile && trimmed.startsWith("tui.theme")) {
			return `${line.slice(0, line.indexOf("tui.theme"))}# ${trimmed}`;
		}
		return line;
	}).join("\n");
}

function filesystemRootsHeader(profileName: string, key: CodexSyntax["filesystemRootKey"]): string {
	return `[permissions.${profileName}.filesystem."${key}"]`;
}

function migrateManagedCodexSyntax(content: string, syntax: CodexSyntax): string {
	content = migrateFilesystemRootSyntax(content, DEV3_CODEX_PROFILE, syntax.filesystemRootKey);
	content = migrateFilesystemRootSyntax(content, WORKSPACE_CODEX_PROFILE, syntax.filesystemRootKey);
	content = migrateHooksFeatureSyntax(content, syntax.hooksFeatureKey);
	return content;
}

function migrateFilesystemRootSyntax(
	content: string,
	profileName: string,
	desiredKey: CodexSyntax["filesystemRootKey"],
): string {
	const obsoleteKey = desiredKey === ":workspace_roots" ? ":project_roots" : ":workspace_roots";
	const desiredHeader = filesystemRootsHeader(profileName, desiredKey);
	const obsoleteHeader = filesystemRootsHeader(profileName, obsoleteKey);

	if (!content.includes(obsoleteHeader)) return content;
	if (content.includes(desiredHeader)) return removeSectionByHeader(content, obsoleteHeader);
	return content.replaceAll(obsoleteHeader, desiredHeader);
}

function migrateHooksFeatureSyntax(
	content: string,
	desiredKey: CodexSyntax["hooksFeatureKey"],
): string {
	const obsoleteKey = desiredKey === "hooks" ? "codex_hooks" : "hooks";
	const sectionPattern = /(\[features\]\n)([\s\S]*?)(?=\n\[|$)/;

	if (!sectionPattern.test(content)) return content;

	return content.replace(sectionPattern, (_match, header: string, body: string) => {
		const desiredPattern = new RegExp(`^[ \\t]*${desiredKey}[ \\t]*=`, "m");
		const obsoleteLinePattern = new RegExp(`^[ \\t]*${obsoleteKey}[ \\t]*=[^\\n]*\\n?`, "m");

		if (!obsoleteLinePattern.test(body)) return `${header}${body}`;
		if (desiredPattern.test(body)) {
			return `${header}${body.replace(obsoleteLinePattern, "").replace(/\n{3,}/g, "\n\n")}`;
		}
		return `${header}${body.replace(obsoleteLinePattern, (line) => line.replace(obsoleteKey, desiredKey))}`;
	});
}

function ensureFilesystemRootAccess(
	config: string,
	profileName: string,
	key: CodexSyntax["filesystemRootKey"],
): string {
	const header = filesystemRootsHeader(profileName, key);
	if (!config.includes(header)) {
		return appendBlock(config, `\n${header}\n"." = "write"\n`);
	}
	return upsertSectionLine(config, header, '"."', '"write"');
}

/**
 * Build the socket-allowlist line(s) placed under [permissions.dev3.network] in
 * a fresh dev3 network block. codex >= 0.119 (syntax.unixSocketsAsMap) uses a
 * `[...network.unix_sockets]` sub-table (path -> "allow"); older codex uses the
 * legacy `allow_unix_sockets = [...]` array. The sub-table form is returned with
 * a leading blank line + its own header so it sits *after* the parent table's
 * inline keys (`enabled = true`), as TOML requires.
 */
function dev3NetworkSocketLines(socketsPath: string, syntax: CodexSyntax): string[] {
	if (syntax.unixSocketsAsMap) {
		return [
			"",
			`[permissions.${DEV3_CODEX_PROFILE}.network.unix_sockets]`,
			`${tomlBasicString(socketsPath)} = "allow"`,
		];
	}
	return [`allow_unix_sockets = [${tomlBasicString(socketsPath)}]`];
}

/** Legacy (codex < 0.119): ensure the socket is in the allow_unix_sockets array. */
function ensureDev3UnixSocketsArray(
	config: string,
	dev3Net: NonNullable<CodexPermissionsProfile["network"]>,
	socketsPath: string,
): string {
	const netHeader = `[permissions.${DEV3_CODEX_PROFILE}.network]`;
	const existingSockets = dev3Net.allow_unix_sockets ?? [];
	if (existingSockets.includes(socketsPath)) return config;

	if (existingSockets.length === 0 && !config.includes("allow_unix_sockets")) {
		return insertAfterSectionHeader(config, netHeader, `allow_unix_sockets = [${tomlBasicString(socketsPath)}]`);
	}
	// Append to the existing array under dev3.network specifically.
	const pattern = new RegExp(
		`(\\[permissions\\.${DEV3_CODEX_PROFILE}\\.network\\][^\\[]*?)allow_unix_sockets\\s*=\\s*\\[([^\\]]*)\\]`,
		"s",
	);
	return config.replace(pattern, (_match, prefix, inner) => {
		const trimmed = inner.trim();
		const newValue = trimmed ? `${trimmed}, ${tomlBasicString(socketsPath)}` : tomlBasicString(socketsPath);
		return `${prefix}allow_unix_sockets = [${newValue}]`;
	});
}

/**
 * Current (codex >= 0.119): ensure the socket is allow-listed in the
 * `[permissions.dev3.network.unix_sockets]` map. Migrates any stale legacy
 * `allow_unix_sockets = [...]` line away (codex >= 0.119 silently ignores it),
 * preserving its entries as "allow" map entries. Idempotent.
 */
function ensureDev3UnixSocketsMap(
	config: string,
	dev3Net: NonNullable<CodexPermissionsProfile["network"]>,
	socketsPath: string,
): string {
	const mapHeader = `[permissions.${DEV3_CODEX_PROFILE}.network.unix_sockets]`;

	// Desired allow paths: our socket + any legacy-array entries + existing map
	// "allow" entries. Existing "deny" entries are left untouched in the file.
	const desired = new Set<string>([socketsPath]);
	for (const p of dev3Net.allow_unix_sockets ?? []) desired.add(p);
	for (const [p, perm] of Object.entries(dev3Net.unix_sockets ?? {})) {
		if (perm === "allow") desired.add(p);
	}

	// Drop the legacy array line — codex >= 0.119 no longer reads it.
	config = stripDev3LegacyAllowUnixSockets(config);

	// Upsert each desired path into the map sub-table (creates the table if absent).
	for (const p of desired) {
		config = upsertSectionLine(config, mapHeader, tomlBasicString(p), '"allow"');
	}
	return config;
}

/** Remove an `allow_unix_sockets = [...]` line from inside [permissions.dev3.network]. */
function stripDev3LegacyAllowUnixSockets(config: string): string {
	const netHeader = `[permissions.${DEV3_CODEX_PROFILE}.network]`;
	const escapedHeader = netHeader.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const sectionPattern = new RegExp(`(${escapedHeader}\\n)([\\s\\S]*?)(?=\\n\\[|$)`);
	return config.replace(sectionPattern, (_m, header: string, body: string) => {
		const cleaned = body.replace(/^[ \t]*allow_unix_sockets[ \t]*=[ \t]*\[[^\]]*\][ \t]*\r?\n?/m, "");
		return `${header}${cleaned}`;
	});
}

/**
 * Remove a TOML section by its header. Removes the header line and all
 * key=value/blank/comment lines until the next section header.
 */
function removeSectionByHeader(content: string, header: string): string {
	const lines = content.split("\n");
	const out: string[] = [];
	let inSection = false;
	let trailingBlanks = 0;

	for (const line of lines) {
		if (!inSection) {
			if (line.trim() === header) {
				inSection = true;
				while (trailingBlanks > 0) {
					out.pop();
					trailingBlanks--;
				}
				continue;
			}
			if (line.trim() === "") {
				trailingBlanks++;
			} else {
				trailingBlanks = 0;
			}
			out.push(line);
		} else {
			if (line.startsWith("[")) {
				inSection = false;
				trailingBlanks = 0;
				out.push(line);
			}
		}
	}

	return out.join("\n").replace(/\n{3,}/g, "\n\n");
}

function upsertRootLine(config: string, key: string, value: string): string {
	const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const keyPattern = new RegExp(`^${escapedKey}\\s*=\\s*.*$`, "m");

	if (keyPattern.test(config)) {
		return config.replace(keyPattern, `${key} = ${value}`);
	}

	const lines = config.split("\n");
	let insertIndex = 0;

	while (insertIndex < lines.length) {
		const line = lines[insertIndex];
		if (line.trim() === "" || line.trim().startsWith("#")) {
			insertIndex++;
			continue;
		}
		break;
	}

	lines.splice(insertIndex, 0, `${key} = ${value}`);
	return lines.join("\n");
}

/**
 * Append a block to config, ensuring proper newline separation.
 */
function appendBlock(config: string, block: string): string {
	if (config.length === 0 || config.trim().length === 0) {
		return block.trimStart();
	}
	if (!config.endsWith("\n")) {
		config += "\n";
	}
	return config + block;
}

/**
 * Insert a key-value line right after a section header.
 */
function insertAfterSectionHeader(
	config: string,
	sectionHeader: string,
	line: string,
): string {
	const idx = config.indexOf(sectionHeader);
	if (idx === -1) return config;

	const insertPos = idx + sectionHeader.length;
	const nextNewline = config.indexOf("\n", insertPos);
	if (nextNewline === -1) {
		return config + "\n" + line + "\n";
	}

	return (
		config.slice(0, nextNewline + 1) +
		line +
		"\n" +
		config.slice(nextNewline + 1)
	);
}

function upsertSectionLine(
	config: string,
	sectionHeader: string,
	key: string,
	value: string,
): string {
	const escapedHeader = sectionHeader.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const sectionPattern = new RegExp(`(${escapedHeader}\\n)([\\s\\S]*?)(?=\\n\\[|$)`);
	const existingKeyPattern = new RegExp(`^${escapedKey}\\s*=\\s*.*$`, "m");

	if (!sectionPattern.test(config)) {
		return appendBlock(config, `\n${sectionHeader}\n${key} = ${value}\n`);
	}

	return config.replace(sectionPattern, (_match, header, body) => {
		if (existingKeyPattern.test(body)) {
			return `${header}${body.replace(existingKeyPattern, `${key} = ${value}`)}`;
		}
		return `${header}${key} = ${value}\n${body}`;
	});
}

function ensureProfileSettings(
	config: string,
	profileName: string,
	settings: Record<string, string>,
): string {
	const sectionHeader = `[profiles.${profileName}]`;
	if (!config.includes(sectionHeader)) {
		const lines = Object.entries(settings).map(([key, value]) => `${key} = ${value}`);
		return appendBlock(config, `\n${sectionHeader}\n${lines.join("\n")}\n`);
	}

	for (const [key, value] of Object.entries(settings)) {
		config = upsertSectionLine(config, sectionHeader, key, value);
	}

	return config;
}

/**
 * Patch a per-profile Codex config file (profile-v2 style: one file per
 * profile under `~/.codex/<name>.config.toml`). Upserts root-level key/value
 * pairs while preserving any other content the user may have added, and drops
 * the orphaned `[mcp_servers.*.tools]` tables Codex leaves behind (issue #1640).
 */
export function ensureCodexProfileFile(
	content: string | null,
	settings: Record<string, string>,
	definedElsewhere: ReadonlySet<string> = new Set(),
): string {
	let result = content ?? "";
	if (result !== "") result = pruneOrphanedMcpServers(result, definedElsewhere);
	for (const [key, value] of Object.entries(settings)) {
		result = upsertRootLine(result, key, value);
	}
	if (!result.endsWith("\n")) result += "\n";
	return result;
}

/**
 * Read, patch, and write the Codex config.toml.
 * Ensures a dedicated dev3 permission profile and config profile.
 * Called after the app resolves the user's shell PATH during startup, and by
 * installAgentSkills() when the skills installer is invoked directly.
 */
export async function ensureCodexConfigFile(homePath: string): Promise<void> {
	const configPath = join(homePath, ".codex", "config.toml");
	const worktreesPath = joinLike(homePath, ".dev3.0", "worktrees");
	const socketsPath = joinLike(homePath, ".dev3.0", "sockets");
	const codexHome = join(homePath, ".codex");
	const codexHomeExists = existsSync(codexHome);
	if (codexHomeExists) syncCodexDev3Rules(codexHome, homePath);
	const codexVersion = await detectCodexVersion();
	if (codexVersion === null) return;
	if (!codexHomeExists) syncCodexDev3Rules(codexHome, homePath);
	const syntax = getCodexSyntaxForVersion(codexVersion);

	try {
		let content: string | null = null;
		try {
			content = readFileSync(configPath, "utf-8");
		} catch {
			// File doesn't exist — will create with defaults
		}

		if (content != null) backupUnparsableCodexConfig(configPath, content);

		const updated = ensureCodexConfig(content, worktreesPath, socketsPath, [], {
			codexVersion,
			codexInstallRoots: await resolveCodexInstallRoots(),
		});

		if (updated !== content) {
			writeFileSync(configPath, updated, "utf-8");
			log.info("Codex config.toml patched with dev3 profiles", { path: configPath });
		}
	} catch (err) {
		log.warn("Failed to patch Codex config.toml (non-fatal)", {
			error: String(err),
		});
	}

	if (!syntax.profileV2) return;
	ensureCodexProfileFiles(homePath);
}

/** The Codex config this user's standalone Codex reads. */
export function codexConfigPath(homePath: string): string {
	return join(homePath, ".codex", "config.toml");
}

/**
 * Write the dev3 settings into every managed per-profile file and repair the
 * orphaned MCP tables Codex accumulates there. Runs at startup and again before
 * every Codex spawn (`ensureCodexTrust`): the orphan appears DURING a session,
 * when the user approves a tool and the server later leaves the config, so a
 * startup-only repair would still let the next launch die (issue #1640).
 */
export function ensureCodexProfileFiles(homePath: string): void {
	let mainConfigServers: ReadonlySet<string> = new Set();
	try {
		mainConfigServers = codexServersWithTransport(
			readFileSync(join(homePath, ".codex", "config.toml"), "utf-8"),
		);
	} catch {
		// No main config (or unreadable) — nothing defines a server elsewhere.
	}

	for (const profileName of MANAGED_DEV3_PROFILES) {
		const profilePath = join(homePath, ".codex", `${profileName}.config.toml`);
		try {
			let existing: string | null = null;
			try {
				existing = readFileSync(profilePath, "utf-8");
			} catch {
				// Per-profile file doesn't exist yet — will create.
			}

			const updated = ensureCodexProfileFile(existing, DEV3_PROFILE_SETTINGS, mainConfigServers);
			if (updated !== existing) {
				writeFileSync(profilePath, updated, "utf-8");
				log.info("Codex per-profile config patched", { path: profilePath });
			}
		} catch (err) {
			log.warn("Failed to patch Codex per-profile config (non-fatal)", {
				path: profilePath,
				error: String(err),
			});
		}
	}
}
