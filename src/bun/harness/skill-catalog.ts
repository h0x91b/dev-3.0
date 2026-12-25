/**
 * The one skill catalog of a dev3 Agent: the worker's turn, `/skill:` expansion and the composer's list all read it, so
 * what the user is offered is what the model has. dev3's own skills come first, then the task worktree's
 * (`.agents/skills`, `.claude/skills`), then `~/.agents/skills` and the user's Claude folder's `skills`. See
 * `decisions/2026/12/22/harness-project-skills.md` and `decisions/2026/12/21/harness-loads-claude-code-files.md`.
 * pi's scan rules (`loadSkillsFromDir`) are kept, and the `project-skills` contract scenario compares the two.
 */
import { type Dirent, readdirSync, realpathSync, type Stats, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, sep } from "node:path";
import ignore, { type Ignore } from "ignore";
import { parse as parseYaml } from "yaml";
import { ARTIFACT_SKILL_NAMES, isArtifactsOffEnv } from "../../shared/artifacts-switch";
import { DEV3_SKILL_NAMES, HARNESS_SKILL_NAMES } from "../../shared/dev3-skill-names";
import type { HarnessSkillInfo, HarnessSkillSource } from "../../shared/types";
import { isCheckoutDir, isInsideDir, readInstructionFile } from "./instruction-files";

/** Where dev3 installs the skills only its own harness reads (`dev3-ui-blocks`, `dev3-charts`); terminal agents never see it. */
export const harnessSkillsDir = (dev3Home: string): string => join(dev3Home, "harness-skills");

/** Their protocol would contradict the harness body: no panes, and turns own the status. */
export const TERMINAL_ONLY_SKILLS: ReadonlySet<string> = new Set(["dev3", "dev3-tmux"]);

/**
 * Skills the Claude app syncs into its folder that only drive tools dev3 Agent does not have. Only the synced copies are
 * left out. Why each one: `decisions/2026/12/24/claude-app-skills-left-out-of-dev3-agent.md`.
 */
export const CLAUDE_APP_ONLY_SKILLS: ReadonlySet<string> = new Set(["computer-use", "built-in-browser", "chrome-browser", "docs", "google-workspace", "import-memory", "morning"]);

/** In a worktree, first root first: a name both have is the `.agents` one, and a link between them loads once. */
export const PROJECT_SKILL_DIRS = [join(".agents", "skills"), join(".claude", "skills")] as const;

const HARNESS_ONLY_NAMES: ReadonlySet<string> = new Set(HARNESS_SKILL_NAMES);
/** `project:` and `global:` say where a skill comes from, so no file may claim them in its own name. */
const CLAIMED_SOURCE = /^\s*(?:dev3|project|global)\s*:/i;
const IGNORE_FILES = [".gitignore", ".ignore", ".fdignore"] as const;
/** Failures that pass: a list read through one is short for no lasting reason. */
const PASSING_ERRORS = new Set(["EMFILE", "ENFILE", "EIO", "EAGAIN", "ENOMEM", "EBUSY", "EINTR", "ETIMEDOUT"]);
const ABSENT_ERRORS = new Set(["ENOENT", "ENOTDIR"]);

export interface HarnessSkill {
	/** The name `/skill:` takes, unique in the catalog: `global:<name>` for a shadowed one. */
	name: string;
	/** The name in the file itself. */
	declaredName: string;
	source: HarnessSkillSource;
	/** A global skill the project's own replaces: neither listed nor suggested, reached only as `global:<name>`. */
	shadowed: boolean;
	description: string;
	filePath: string;
	baseDir: string;
	disableModelInvocation: boolean;
}

export interface HarnessSkillCatalog {
	skills: HarnessSkill[];
	/** Paths a passing failure hid; empty when the list is complete. */
	unreadable: { path: string; code: string }[];
	/** SKILL.md files whose frontmatter is not valid YAML (often a bare `: ` in a description): pi cannot load them. */
	invalid: string[];
	/** Synced copies of {@link CLAUDE_APP_ONLY_SKILLS}, one per name: two Claude accounts sync the same ones. */
	claudeAppOnly: { name: string; path: string }[];
}

export interface HarnessSkillPolicy {
	/** HOME as pi reads it. */
	home?: string;
	/** dev3's own harness-only skill dirs. */
	dev3Dirs?: readonly string[];
	/** The task's folder; null before it has one. */
	worktree: string | null;
	/** Someone else's code: none of the worktree's skills load, however a path leads there. */
	foreignCode: boolean;
	/** Claude Code's user folder for this task (`harnessClaudeDir`): its `skills` are the user's own, after `~/.agents/skills`. */
	claudeDir?: string;
}

interface FoundSkill extends Omit<HarnessSkill, "name" | "source" | "shadowed"> {
	realPath: string;
}

interface Scan {
	/** Only files and folders whose real path is inside load; null for the user's own folders, which may link anywhere. */
	within: string | null;
	unreadable: HarnessSkillCatalog["unreadable"];
	invalid: string[];
	visited: Set<string>;
}

const errorCode = (error: unknown): string => (error as NodeJS.ErrnoException)?.code ?? String(error);
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** `native` gives the case on disk, so a differently cased link cannot pass for another folder. */
const realPathOf = (path: string): string => realpathSync.native(path);

/** A folder's real path; null when it is not there. Bun's realpath opens the folder, so one it cannot read fails here. */
function realRootOf(path: string, note: (code: string) => void): string | null {
	try {
		return realPathOf(path);
	} catch (error) {
		note(errorCode(error));
		return null;
	}
}

function noteFailure(scan: Scan, path: string, code: string, root = false): void {
	if (PASSING_ERRORS.has(code) || (root && !ABSENT_ERRORS.has(code))) scan.unreadable.push({ path, code });
}

function frontmatterOf(content: string): Record<string, unknown> | null {
	const text = content.replace(/\r\n?/g, "\n");
	const end = text.startsWith("---") ? text.indexOf("\n---", 3) : -1;
	if (end === -1) return {};
	try {
		const parsed: unknown = parseYaml(text.slice(4, end));
		return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
	} catch {
		return null;
	}
}

/** What a skill file's frontmatter says, by real path, while its stamp stays: a worker's chats mostly share their skills. */
const parsedFiles = new Map<string, { stamp: string; frontmatter: Record<string, unknown> | null }>();
const MAX_PARSED_FILES = 5_000;
const PARSED_FIELDS = ["name", "description", "disable-model-invocation"] as const;

/** `stat` is from before the read, so a file replaced in between is read again the next time. */
function parsedFile(realPath: string, stat: Stats): { ok: true; frontmatter: Record<string, unknown> | null } | { ok: false; reason: string } {
	const stamp = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
	const known = parsedFiles.get(realPath);
	if (known?.stamp === stamp) return { ok: true, frontmatter: known.frontmatter };
	const file = readInstructionFile(realPath);
	if (!file.ok) return file;
	const parsed = frontmatterOf(file.content);
	const frontmatter = parsed && Object.fromEntries(PARSED_FIELDS.map((field) => [field, parsed[field]]));
	parsedFiles.delete(realPath);
	parsedFiles.set(realPath, { stamp, frontmatter });
	if (parsedFiles.size > MAX_PARSED_FILES) parsedFiles.delete(parsedFiles.keys().next().value as string);
	return { ok: true, frontmatter };
}

function readSkill(filePath: string, realPath: string, stat: Stats, scan: Scan): FoundSkill | null {
	const file = parsedFile(realPath, stat);
	if (!file.ok) {
		noteFailure(scan, filePath, file.reason);
		return null;
	}
	const { frontmatter } = file;
	if (!frontmatter && basename(filePath) === "SKILL.md") scan.invalid.push(filePath);
	const description = frontmatter?.description;
	// pi skips a skill with no description: listing one would offer a command that expands to nothing (review 2669 S2).
	if (!frontmatter || typeof description !== "string" || description.trim() === "") return null;
	const baseDir = dirname(filePath);
	const declaredName = typeof frontmatter.name === "string" && frontmatter.name ? frontmatter.name : basename(baseDir);
	return { declaredName, description, filePath, baseDir, realPath, disableModelInvocation: frontmatter["disable-model-invocation"] === true };
}

function addIgnoreRules(rules: Ignore, dir: string, root: string, present: ReadonlyMap<string, unknown>): void {
	const inner = relative(root, dir).split(sep).join("/");
	const prefix = inner ? `${inner}/` : "";
	for (const name of IGNORE_FILES) {
		if (!present.has(name)) continue;
		const file = readInstructionFile(join(dir, name));
		if (!file.ok) continue;
		for (const line of file.content.split(/\r?\n/)) {
			if (!line.trim() || (line.trim().startsWith("#") && !line.trim().startsWith("\\#"))) continue;
			const negated = line.startsWith("!");
			const pattern = (negated ? line.slice(1) : line.replace(/^\\!/, "!")).replace(/^\//, "");
			rules.add(`${negated ? "!" : ""}${prefix}${pattern}`);
		}
	}
}

/** pi's rules: a folder with a SKILL.md is one skill; else its subfolders are searched, and a root's own `.md` files count. */
function scanDir(dir: string, root: string, scan: Scan, rules: Ignore = ignore(), known?: string): FoundSkill[] {
	const realDir = known ?? realRootOf(dir, (code) => noteFailure(scan, dir, code, dir === root));
	if (!realDir || scan.visited.has(realDir) || (scan.within && !isInsideDir(realDir, scan.within))) return [];
	scan.visited.add(realDir);
	let entries: Map<string, Dirent>;
	try {
		entries = new Map(readdirSync(dir, { withFileTypes: true }).map((entry) => [entry.name, entry]));
	} catch (error) {
		noteFailure(scan, dir, errorCode(error), dir === root);
		return [];
	}
	const names = [...entries.keys()].sort(byText);
	addIgnoreRules(rules, dir, root, entries);
	const kindOf = (name: string): { path: string; real: string; stat: Stats; kind: "file" | "dir" } | null => {
		const path = join(dir, name);
		try {
			const stat = statSync(path);
			const kind = stat.isFile() ? "file" : stat.isDirectory() ? "dir" : null;
			const entry = entries.get(name);
			// No link: its real path is its name in the folder's, and asking the system opens every file.
			const real = entry?.isFile() || entry?.isDirectory() ? join(realDir, name) : realPathOf(path);
			if (!kind || (scan.within && !isInsideDir(real, scan.within))) return null;
			const inner = relative(root, path).split(sep).join("/");
			return rules.ignores(kind === "dir" ? `${inner}/` : inner) ? null : { path, real, stat, kind };
		} catch (error) {
			noteFailure(scan, path, errorCode(error));
			return null;
		}
	};
	if (names.includes("SKILL.md")) {
		const own = kindOf("SKILL.md");
		if (own?.kind === "file") return [readSkill(own.path, own.real, own.stat, scan)].filter((skill) => skill !== null);
	}
	const found: FoundSkill[] = [];
	for (const name of names) {
		if (name.startsWith(".") || name === "node_modules" || name === "SKILL.md") continue;
		const entry = kindOf(name);
		if (entry?.kind === "dir") found.push(...scanDir(entry.path, root, scan, rules, entry.real));
		else if (entry && dir === root && name.endsWith(".md")) found.push(...[readSkill(entry.path, entry.real, entry.stat, scan)].filter((skill) => skill !== null));
	}
	return found;
}

/**
 * Every skill a turn of this task may load. The worktree's are read only for the user's own code: its folder and every
 * file must really be inside the worktree, so a link cannot pull in a host file, and on someone else's code a link from
 * the user's folder into the worktree is refused too. Folders and links are looked at on each call; only what an unchanged
 * file says is kept.
 */
export function harnessSkillCatalog(policy: HarnessSkillPolicy): HarnessSkillCatalog {
	const home = policy.home ?? (process.env.HOME || homedir());
	const unreadable: HarnessSkillCatalog["unreadable"] = [];
	const invalid: string[] = [];
	const rootOf = (path: string) => realRootOf(path, (code) => {
		if (!ABSENT_ERRORS.has(code)) unreadable.push({ path, code });
	});
	const checkout = policy.worktree ? rootOf(policy.worktree) : null;
	const claudeAppOnly = new Map<string, string>();
	// `~/.claude` too when another folder is pinned: `~/.agents/skills` may link into it.
	const syncedDirs = [...new Set([join(home, ".claude"), ...(policy.claudeDir ? [policy.claudeDir] : [])])]
		.map((dir) => join(dir, "skills", "synced"))
		.flatMap((dir) => [dir, realRootOf(dir, () => {}) ?? dir]);
	const isClaudeAppOnly = (skill: FoundSkill) =>
		CLAUDE_APP_ONLY_SKILLS.has(skill.declaredName.toLowerCase()) && syncedDirs.some((dir) => isInsideDir(skill.filePath, dir) || isInsideDir(skill.realPath, dir));
	const loaded = new Set<string>();
	const collect = (roots: readonly string[], within: string | null, taken: (name: string) => boolean): Map<string, FoundSkill> => {
		const byName = new Map<string, FoundSkill>();
		for (const root of roots) {
			const scan: Scan = { within, unreadable, invalid, visited: new Set() };
			for (const skill of scanDir(root, root, scan)) {
				if (isClaudeAppOnly(skill)) {
					if (!claudeAppOnly.has(skill.declaredName)) claudeAppOnly.set(skill.declaredName, skill.filePath);
					continue;
				}
				if (CLAIMED_SOURCE.test(skill.declaredName) || taken(skill.declaredName.toLowerCase()) || byName.has(skill.declaredName)) continue;
				if (policy.foreignCode && checkout && isInsideDir(skill.realPath, checkout)) continue;
				if (loaded.has(skill.realPath)) continue;
				loaded.add(skill.realPath);
				byName.set(skill.declaredName, skill);
			}
		}
		return byName;
	};
	const dev3 = collect(policy.dev3Dirs ?? [], null, () => false);
	// A task that works in HOME itself: these folders are the user's own there, not a project's.
	const projectRoots = policy.foreignCode || !checkout || checkout === rootOf(home) ? [] : PROJECT_SKILL_DIRS.map((dir) => join(policy.worktree as string, dir));
	const project = collect(projectRoots, checkout, (name) => DEV3_SKILL_NAMES.has(name));
	const claudeDir = policy.foreignCode && policy.worktree && policy.claudeDir && isCheckoutDir(policy.claudeDir, policy.worktree) ? undefined : policy.claudeDir;
	const globalRoots = [join(home, ".agents", "skills"), ...(claudeDir ? [join(claudeDir, "skills")] : [])];
	const global = collect(globalRoots, null, (name) => TERMINAL_ONLY_SKILLS.has(name) || (HARNESS_ONLY_NAMES.has(name) && dev3.has(name)));
	const entries = (found: Map<string, FoundSkill>, source: HarnessSkillSource, shadowed: (name: string) => boolean = () => false): HarnessSkill[] =>
		[...found.values()]
			.sort((a, b) => byText(a.declaredName, b.declaredName))
			.map(({ realPath: _realPath, ...skill }) => {
				const hidden = shadowed(skill.declaredName);
				return { ...skill, name: hidden ? `${source}:${skill.declaredName}` : skill.declaredName, source, shadowed: hidden };
			});
	const skills = [
		...entries(dev3, "dev3"),
		...entries(project, "project"),
		...entries(global, "global", (name) => project.has(name)),
	];
	return { skills, unreadable, invalid, claudeAppOnly: [...claudeAppOnly].map(([name, path]) => ({ name, path })) };
}

/** A skill as pi's loader holds it. */
export type LoaderSkill = Pick<HarnessSkill, "name" | "description" | "filePath" | "baseDir" | "disableModelInvocation"> &
	Partial<Pick<HarnessSkill, "declaredName" | "source">> & {
		/** Hidden from the model by dev3, not by its file: whoever names the source may still use it. */
		explicit?: true;
		/** This entry is only the `project:`/`global:` form of that skill. */
		aliasOf?: string;
	};

/**
 * The catalog as pi's loader takes it. `project:<name>` and `global:<name>` always work after `/skill:`; they are entries
 * pi expands but, being `disableModelInvocation`, never lists to the model.
 */
export function loaderSkills(skills: readonly HarnessSkill[]): LoaderSkill[] {
	const listed = skills.map(({ shadowed, ...skill }): LoaderSkill => (shadowed ? { ...skill, disableModelInvocation: true, explicit: true } : skill));
	const names = new Set(listed.map((skill) => skill.name));
	const aliases = skills.flatMap(({ shadowed: _shadowed, ...skill }): LoaderSkill[] => {
		const name = `${skill.source}:${skill.declaredName}`;
		return skill.source === "dev3" || names.has(name) ? [] : [{ ...skill, name, disableModelInvocation: true, explicit: true, aliasOf: skill.name }];
	});
	return [...listed, ...aliases];
}

/** The skill `name` names, by its listed name or an explicit `project:`/`global:` form; undefined when there is none. */
export function resolveSkill<T extends { name: string; aliasOf?: string }>(skills: readonly T[], name: string): T | undefined {
	const found = skills.find((skill) => skill.name === name);
	return found?.aliasOf ? skills.find((skill) => skill.name === found.aliasOf) : found;
}

/** The composer's rows, in the catalog's order. */
export function harnessSkillRows(skills: readonly HarnessSkill[]): HarnessSkillInfo[] {
	return skills.map(({ declaredName, description, source, shadowed }) => ({ name: declaredName, description, source, ...(shadowed ? { shadowed: true as const } : {}) }));
}

/** Names whose skills a composer holds: another task's folder, or the same one under other trust, is another scope. */
export function skillScope(policy: Pick<HarnessSkillPolicy, "worktree" | "foreignCode" | "claudeDir">): string {
	return `${policy.foreignCode ? "foreign" : "own"}:${policy.worktree ?? ""}${policy.claudeDir ? `:${policy.claudeDir}` : ""}`;
}

/**
 * What a turn's loader holds, read afresh on every call, so a reload of the loader sees the files and the trust of that
 * moment. `extra` is what an extension added; it never replaces a catalog skill. The host sets `foreignCode` from the
 * task it just read, and this is the last hop before pi.
 */
export function turnSkills<T extends { name: string; disableModelInvocation?: boolean }>(
	request: { cwd: string; foreignCode: boolean; skillPaths?: string[]; contextChoices?: { hiddenSkills: readonly string[] }; taskEnv?: Record<string, string> },
	extra: readonly T[] = [],
	home?: string,
	claudeDir?: string,
	onLeftOut?: (skills: HarnessSkillCatalog["claudeAppOnly"]) => void,
): (LoaderSkill | T)[] {
	const catalog = harnessSkillCatalog({ home, dev3Dirs: request.skillPaths, worktree: request.cwd, foreignCode: request.foreignCode, claudeDir });
	onLeftOut?.(catalog.claudeAppOnly);
	const own = loaderSkills(catalog.skills);
	const names = new Set([...own.map((skill) => skill.name), ...TERMINAL_ONLY_SKILLS]);
	const hidden = new Set(request.contextChoices?.hiddenSkills ?? []);
	// Artifacts turned off: their skills become the user's alone, so `/skill:dev3-artifact` still works.
	const userOnly: ReadonlySet<string> = new Set(isArtifactsOffEnv(request.taskEnv) ? ARTIFACT_SKILL_NAMES : []);
	return [...own, ...extra.filter((skill) => !names.has(skill.name) && !CLAIMED_SOURCE.test(skill.name))].map((skill) => {
		// One its own file or its source keeps from the agent already stays as it is.
		if (skill.disableModelInvocation) return skill;
		if (hidden.has(skill.name)) return { ...skill, disableModelInvocation: true, explicit: true as const, hiddenHere: true as const };
		return userOnly.has(skill.name) ? { ...skill, disableModelInvocation: true } : skill;
	});
}
