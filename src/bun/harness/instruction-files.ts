/**
 * Instruction files in a harness turn's system prompt besides dev3's protocol: the user's `~/.agents/AGENTS.md`, which
 * pi never reads (its global file is the account dir's), and pi's project files made safe. See the decision record
 * `decisions/2026/12/21/harness-user-global-agents-md.md`.
 */
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";

/** One file's worth of instructions is never this big; a larger one is skipped, not truncated. */
export const MAX_INSTRUCTION_FILE_BYTES = 512 * 1024;
const AGENTS_PROMPT_BYTES = 64 * 1024;
export const AGENTS_OMITTED = "[64 KiB excerpt. All omitted instructions remain in force. Before acting, read the rest of the file at the path in the opening tag.]";

function agentsPrompt(content: string): string {
	if (Buffer.byteLength(content) <= AGENTS_PROMPT_BYTES) return content;
	const notice = `\n${AGENTS_OMITTED}`;
	const prefix = Buffer.alloc(AGENTS_PROMPT_BYTES - Buffer.byteLength(notice));
	// Buffer.write never splits a UTF-8 character.
	const end = prefix.write(content);
	const lastLine = prefix.lastIndexOf(10, end - 1);
	return prefix.toString("utf8", 0, lastLine > end - 1024 ? lastLine : end) + notice;
}
export const USER_GLOBAL_INSTRUCTIONS_TAG = "user_global_instructions";
/** pi's per-directory candidates, in its order (`loadContextFileFromDir`). */
export const CONTEXT_FILE_CANDIDATES = ["AGENTS.override.md", "AGENTS.md", "AGENTS.MD", "CLAUDE.md", "CLAUDE.MD"] as const;

export type InstructionFile = { path: string; realPath: string; content: string };
export type InstructionRead = ({ ok: true; cutDev3Block?: true } & InstructionFile) | { ok: false; path: string; reason: string };

/** Why the loader left a file out on purpose; the Context tab lists it with that reason. */
export type InstructionSkip = "foreign-code" | "duplicate" | "outside-checkout" | "user-global-link";

function errorCode(error: unknown): string {
	return (error as NodeJS.ErrnoException)?.code ?? String(error);
}

/**
 * A regular file's text through any chain of symlinks, relative or absolute. A missing or broken link, a cycle
 * (ELOOP), an unreadable file, a directory, a FIFO or a device come back as a reason: opened non-blocking and checked
 * on the open descriptor, so a file swapped for a FIFO after the check cannot hang the turn.
 */
export function readInstructionFile(path: string, maxBytes = MAX_INSTRUCTION_FILE_BYTES): InstructionRead {
	let realPath: string;
	try {
		realPath = realpathSync(path);
	} catch (error) {
		return { ok: false, path, reason: errorCode(error) };
	}
	let fd: number;
	try {
		fd = openSync(realPath, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
	} catch (error) {
		return { ok: false, path, reason: errorCode(error) };
	}
	try {
		const stat = fstatSync(fd);
		if (!stat.isFile()) return { ok: false, path, reason: "not a regular file" };
		if (stat.size > maxBytes) return { ok: false, path, reason: `larger than ${maxBytes} bytes` };
		const buffer = Buffer.alloc(stat.size);
		let filled = 0;
		while (filled < stat.size) {
			const read = readSync(fd, buffer, filled, stat.size - filled, filled);
			if (read === 0) break;
			filled += read;
		}
		return { ok: true, path, realPath, content: buffer.toString("utf8", 0, filled).replace(/^\uFEFF/, "") };
	} catch (error) {
		return { ok: false, path, reason: errorCode(error) };
	} finally {
		closeSync(fd);
	}
}

export function userGlobalInstructionsPath(home: string): string {
	return join(home, ".agents", "AGENTS.md");
}

/** The markers `installAgentsMd` (`src/bun/agent-skills.ts`) writes around its block for terminal agents. */
export const DEV3_AGENTS_MD_BLOCK = /<!-- dev3:start -->[\s\S]*?<!-- dev3:end -->\n?/g;

/**
 * The user's `~/.agents/AGENTS.md`, or why there is none. dev3's own block in it sends terminal agents to the terminal
 * skill, which contradicts the protocol a harness turn carries, so it is cut; a file with nothing else is
 * `dev3-block-only`, and `cutDev3Block` marks a file the cut shortened.
 */
export function readUserGlobalInstructions(home: string): InstructionRead {
	const read = readInstructionFile(userGlobalInstructionsPath(home));
	if (!read.ok) return read;
	const content = read.content.replace(DEV3_AGENTS_MD_BLOCK, "");
	const cut = content !== read.content;
	if (!content.trim()) return { ok: false, path: read.path, reason: cut ? "dev3-block-only" : "empty" };
	return { ...read, content: agentsPrompt(content), ...(cut ? { cutDev3Block: true as const } : {}) };
}

/**
 * One block for all of the user's own files, after dev3's protocol and before pi's project context, so the model can
 * tell whose rules these are. A rule scoped by `paths:` says which files it covers. Null when there are none.
 */
export function renderUserGlobalInstructions(files: (InstructionFile & { appliesTo?: string[] | null })[]): string | null {
	if (files.length === 0) return null;
	const element = (file: (typeof files)[number]) => {
		const scope = file.appliesTo ? ` applies_to="${file.appliesTo.join(", ")}"` : "";
		return `<${USER_GLOBAL_INSTRUCTIONS_TAG} path="${file.path}"${scope}>\n${file.content.trim()}\n</${USER_GLOBAL_INSTRUCTIONS_TAG}>`;
	};
	return [
		"The user's own global instructions, which apply in every project. The project's instructions come after them. One with applies_to applies only when working on files matching it.",
		...files.map(element),
	].join("\n\n");
}

/** Whether `path` is `root` or inside it. */
export function isInsideDir(path: string, root: string): boolean {
	const rel = relative(root, path);
	return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** Where `path` leads when the file itself is a link; undefined for a plain file. */
function linkTargetOf(path: string): string | undefined {
	const real = realOrSelf(path);
	return real === join(realOrSelf(dirname(path)), basename(path)) ? undefined : real;
}

export function realOrSelf(path: string): string {
	try {
		return realpathSync(path);
	} catch {
		return path;
	}
}

/** Whether `dir` is the checkout's own folder, by its path or by where it leads: a branch can make its folder a link out. */
export function isCheckoutDir(dir: string, cwd: string): boolean {
	return isInsideDir(dir, cwd) || isInsideDir(realOrSelf(dir), realOrSelf(cwd));
}

export interface ContextFilePolicy {
	/** The checkout: files in it come from the branch. */
	cwd: string;
	foreignCode: boolean;
	home: string;
	/** Real paths of the user's other files that arrive in the turn's own blocks (`~/.claude/CLAUDE.md`, its rules). */
	userFiles?: string[];
	/** Reads a fallback candidate; a test passes its own. */
	read?: (path: string) => InstructionRead;
	/** Told about each file left out, so the Context tab can list it; `linkTarget` is where a linked path leads. */
	onSkip?: (path: string, reason: InstructionSkip, linkTarget?: string) => void;
}

/**
 * pi's context files, made safe for a harness turn:
 * - a foreign-code turn drops every file inside the checkout (someone else's branch writes no instructions);
 * - a checkout file whose real path leaves the checkout is dropped, however many links lead there, so a branch cannot
 *   point `AGENTS.md` at a host file; that directory's next candidate is tried under the same rule;
 * - the user's global files only ever arrive as the turn's own blocks: any path resolving to one is dropped, and a checkout
 *   link to it ends that directory's search, as the file pi stopped at;
 * - two paths to one file load once. Files outside the checkout (the account dir's, ancestors') stay as pi found them.
 * Each drop is reported to `onSkip`.
 */
export function harnessContextFiles<T extends { path: string; content: string }>(files: T[], policy: ContextFilePolicy): T[] {
	const { cwd, foreignCode, home } = policy;
	const skip = policy.onSkip ?? (() => {});
	const read = policy.read ?? ((path: string) => readInstructionFile(path));
	const checkout = realOrSelf(cwd);
	const userFiles = new Set([realOrSelf(userGlobalInstructionsPath(home)), ...(policy.userFiles ?? [])]);
	const verdict = (realPath: string) => (userFiles.has(realPath) ? "global" : isInsideDir(realPath, checkout) ? "own" : "outside");
	const seen = new Set<string>(userFiles);
	const kept: T[] = [];
	for (const file of files) {
		const fromCheckout = isInsideDir(file.path, cwd);
		if (fromCheckout && foreignCode) {
			skip(file.path, "foreign-code", linkTargetOf(file.path));
			continue;
		}
		let chosen: T | undefined = file;
		let realPath = realOrSelf(file.path);
		if (fromCheckout && verdict(realPath) === "outside") {
			skip(file.path, "outside-checkout", realPath);
			chosen = undefined;
			const dir = dirname(file.path);
			const after = CONTEXT_FILE_CANDIDATES.indexOf(basename(file.path) as (typeof CONTEXT_FILE_CANDIDATES)[number]);
			for (const name of CONTEXT_FILE_CANDIDATES.slice(after + 1)) {
				const next = read(join(dir, name));
				if (!next.ok || verdict(next.realPath) === "outside") continue;
				if (verdict(next.realPath) === "own") {
					chosen = { ...file, path: next.path, content: next.content };
					realPath = next.realPath;
				} else skip(next.path, "user-global-link", next.realPath);
				break;
			}
		}
		if (!chosen) continue;
		if (seen.has(realPath)) {
			if (userFiles.has(realPath)) skip(chosen.path, "user-global-link", realPath === chosen.path ? undefined : realPath);
			else if (!kept.some(({ path }) => path === chosen.path)) skip(chosen.path, "duplicate", linkTargetOf(chosen.path));
			continue;
		}
		seen.add(realPath);
		const content = /^AGENTS(?:\.override)?\.md$/i.test(basename(chosen.path)) ? agentsPrompt(chosen.content) : chosen.content;
		kept.push(content === chosen.content ? chosen : { ...chosen, content });
	}
	return kept;
}
