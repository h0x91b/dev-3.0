/**
 * `grep` and `find` for a machine without `rg` and `fd`: pi runs its own only through them and downloads them when
 * missing, which `PI_OFFLINE` rightly stops. A read-only subagent has no shell, so without these it cannot search at all.
 * Text is searched by git, a process that can be stopped, so no pattern ever holds the thread of every chat.
 * decisions/2026/12/30/subagent-search-without-rg-and-fd.md
 */
import { open as openFile, readdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import ignore, { type Ignore } from "ignore";
import { ENV_UNSET } from "../../shared/agent-accounts";
import { createLogger } from "../logger";
import { spawn } from "../spawn";

const log = createLogger("harness-file-search");

type PiModule = typeof import("./pi-entry");
type GrepTool = ReturnType<PiModule["createGrepToolDefinition"]>;
type FindTool = ReturnType<PiModule["createFindToolDefinition"]>;

const DEFAULT_MATCHES = 100;
const SKIPPED_DIR = ".git";
const MAX_BRACE_CHOICES = 1_000;
/** As far as git itself looks for a zero byte. */
const BINARY_PROBE_BYTES = 8_000;
const MAX_ERROR_CHARS = 400;
const posix = (path: string) => path.split(sep).join("/");

/** Git's answer must not depend on the caller's repository variables, and `\w` or ignoring case need a UTF-8 locale. */
const GIT_ENV = {
	...Object.fromEntries(["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_LITERAL_PATHSPECS", "GIT_GLOB_PATHSPECS", "GIT_NOGLOB_PATHSPECS", "GIT_ICASE_PATHSPECS"].map((name) => [name, ENV_UNSET])),
	LC_ALL: process.platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8",
};

function startGit(args: string[], cwd: string, signal?: AbortSignal) {
	// A repository's own config may name a program for git to run (fsmonitor): never for a search.
	return spawn(["git", "-c", "core.fsmonitor=false", "-c", "grep.fullName=false", "--no-pager", ...args], { cwd, env: GIT_ENV, stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true, signal });
}

async function askGit(args: string[], cwd: string, signal?: AbortSignal): Promise<{ code: number; out: string }> {
	const child = startGit(args, cwd, signal);
	const [out, , code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
	return { code, out };
}

/** A folder the repository ignores is searched whole when asked for by name, as `rg` and `fd` do. */
const isIgnoredItself = async (dir: string, signal?: AbortSignal) => (await askGit(["check-ignore", "-q", "--no-index", "."], dir, signal)).code === 0;

/** Every pattern a glob with braces stands for. `{ts}` is `ts`, as for `rg` and `fd`; what they refuse is an error here too. */
function braceChoices(pi: Pick<PiModule, "Minimatch">, glob: string): string[] {
	const bare = glob.replace(/\\./gs, "");
	if (bare.split("{").length !== bare.split("}").length) throw new Error(`Invalid glob ${JSON.stringify(glob)}: a brace is not closed`);
	const choices = new pi.Minimatch(glob.replace(/(?<!\\)\{([^{},]*)\}/g, (all, only: string) => (only.includes("..") ? all : only)), { braceExpandMax: MAX_BRACE_CHOICES + 1 }).braceExpand();
	if (choices.length > MAX_BRACE_CHOICES) throw new Error(`Invalid glob: its braces stand for more than ${MAX_BRACE_CHOICES} patterns`);
	return choices;
}

const cleanGlob = (glob: string) => (process.platform === "win32" ? glob.replaceAll("\\", "/") : glob).replace(/^(?:\.\/)+/, "");

/** `rg`'s `--glob` as git pathspecs, which know no braces: without a slash a name at any depth, `!` leaves files and folders out. */
function globPathspecs(pi: Pick<PiModule, "Minimatch">, glob: string): string[] {
	const without = glob.startsWith("!");
	return braceChoices(pi, cleanGlob(without ? glob.slice(1) : glob)).flatMap((each) => {
		const name = each.replace(/\/$/, "");
		const path = name.includes("/") ? name.replace(/^\//, "") : `**/${name}`;
		if (without) return [...(name === each ? [`:(exclude,glob)${path}`] : []), `:(exclude,glob)${path}/**`];
		return [`:(glob)${path}${name === each ? "" : "/**"}`];
	});
}

/**
 * `rg`'s pattern for git: `\<`, `\>`, `\A` and `\z` differ there. What `rg` refuses is refused here too, since git answers it
 * with "no match": a line break, and look-around, which sees the next line.
 */
function perlPattern(pattern: string, literal: boolean): string {
	const refuse = (what: string) => { throw new Error(`The search goes line by line: a pattern cannot contain ${what}`); };
	if (/[\r\n]/.test(pattern)) refuse("a line break");
	if (literal) return pattern;
	return pattern.replace(/\[\^?\]?(?:\\.|[^\]\\])*\]|\(\?<?[=!]|\\(.)/g, (all, escaped?: string) => {
		if (escaped === "n" || (/^\[[^^]/.test(all) && /(?<!\\)(?:\\\\)*\\n/.test(all))) refuse("a line break");
		if (all.startsWith("(?")) refuse("look-around");
		return escaped === "<" ? "\\b(?=\\w)" : escaped === ">" ? "\\b(?<=\\w)" : escaped === "A" ? "^" : escaped === "z" ? "$" : all;
	});
}

async function isBinary(file: string): Promise<boolean> {
	const handle = await openFile(file);
	try {
		const { buffer, bytesRead } = await handle.read(Buffer.alloc(BINARY_PROBE_BYTES), 0, BINARY_PROBE_BYTES, 0);
		return buffer.subarray(0, bytesRead).includes(0);
	} finally {
		await handle.close();
	}
}

/** Each full line of a stream; a line is joined once, however many chunks it spans. */
async function* linesOf(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
	const decoder = new TextDecoder();
	let open = "";
	for await (const chunk of stream) {
		const [first, ...rest] = decoder.decode(chunk, { stream: true }).split("\n");
		open += first;
		for (const next of rest) {
			yield open;
			open = next;
		}
	}
	if (open) yield open;
}

function gitGrep(pi: PiModule, cwd: string): GrepTool {
	return {
		...pi.createGrepToolDefinition(cwd),
		async execute(_id, params, signal, _onUpdate, ctx) {
			signal?.throwIfAborted();
			const target = pi.resolveToCwd(params.path || ".", ctx?.cwd || cwd);
			const isDir = await stat(target).then((found) => found.isDirectory(), () => { throw new Error(`Path not found: ${target}`); });
			// Git does not follow links, so a file asked for by name is searched where it really is.
			const file = isDir ? target : await realpath(target);
			const dir = isDir ? target : dirname(file);
			const pattern = perlPattern(params.pattern, !!params.literal);
			const limit = Math.max(1, Math.floor(params.limit ?? DEFAULT_MATCHES));
			const context = params.context && params.context > 0 ? Math.min(Math.floor(params.context), 10_000) : 0;
			const whole = !isDir || (await isIgnoredItself(dir, signal));
			const child = startGit([
				"grep", "--no-index", "--no-recurse-submodules", "--no-color", whole ? "--no-exclude-standard" : "--exclude-standard",
				// `--column` prints a third field for a match and none for a context line: with `-z` nothing else tells them apart.
				// `-a`: git's attributes call many text files binary (lockfiles, snapshots). Real ones are left out below.
				"-a", "-n", "-z", "--column", params.literal ? "-F" : "-P",
				...(params.ignoreCase ? ["-i"] : []),
				...(context ? [`-C${context}`] : []),
				"-e", pattern, "--",
				...(!isDir ? [`:(literal)${basename(file)}`] : params.glob ? globPathspecs(pi, params.glob) : ["."]),
			], dir, signal);
			const errors = new Response(child.stderr).text();

			const lines: string[] = [];
			let bytes = 0;
			let matches = 0;
			let more = false;
			let cut = false;
			let last = { path: "", until: 0 };
			let at = { path: "", binary: false };
			for await (const raw of linesOf(child.stdout)) {
				const found = /^([^\0]+)\0(\d+)\0(?:(\d+)\0)?/.exec(raw);
				if (!found) continue;
				const [head, name, number, column] = found;
				// As `rg`: a binary file is left out of a folder, never of a search that names it.
				if (isDir && at.path !== name) at = { path: name, binary: await isBinary(join(dir, name)).catch(() => false) };
				if (at.binary) continue;
				const path = isDir ? name : basename(target);
				const full = matches >= limit;
				const besideLast = path === last.path && Number(number) <= last.until;
				if (full && column) more = true;
				if (full && !besideLast) {
					// Only another match proves that the limit left something out.
					if (more) break;
					continue;
				}
				const { text, wasTruncated } = pi.truncateLine(raw.slice(head.length).replace(/\r$/, "").replaceAll("\0", "\uFFFD"));
				cut ||= wasTruncated;
				const isMatch = !!column && !full;
				const line = isMatch ? `${path}:${number}: ${text}` : `${path}-${number}- ${text}`;
				lines.push(line);
				bytes += Buffer.byteLength(line) + 1;
				if (isMatch && ++matches === limit) last = { path, until: Number(number) + context };
				if (bytes - 1 > pi.DEFAULT_MAX_BYTES) break;
			}
			const stoppedHere = more || bytes - 1 > pi.DEFAULT_MAX_BYTES;
			if (stoppedHere) child.kill();
			const code = await child.exited;
			signal?.throwIfAborted();
			if (!stoppedHere && code !== 0 && code !== 1) throw new Error((await errors).trim() || `git grep exited with code ${code}`);
			// Git tells of a file it could not read only here, and still ends as if nothing matched.
			const problem = stoppedHere ? "" : (await errors).trim().replace(/\s*\n\s*/g, "; ").slice(0, MAX_ERROR_CHARS);
			if (matches === 0) return { content: [{ type: "text", text: problem ? `No matches found in what could be searched\n\n[${problem}]` : "No matches found" }], details: undefined };

			const truncation = pi.truncateHead(lines.join("\n"), { maxLines: Number.MAX_SAFE_INTEGER });
			const notices = [
				...(more ? [`${limit} matches limit reached. Use limit=${limit * 2} for more, or refine pattern`] : []),
				...(truncation.truncated ? [`${pi.formatSize(pi.DEFAULT_MAX_BYTES)} limit reached`] : []),
				...(cut ? ["Some lines truncated. Use read tool to see full lines"] : []),
				...(problem ? [`Not everything could be searched: ${problem}`] : []),
			];
			return {
				content: [{ type: "text", text: notices.length ? `${truncation.content}\n\n[${notices.join(". ")}]` : truncation.content }],
				details: more || cut || truncation.truncated ? { ...(more ? { matchLimitReached: limit } : {}), ...(truncation.truncated ? { truncation } : {}), ...(cut ? { linesTruncated: true } : {}) } : undefined,
			};
		},
	};
}

interface Rules {
	dir: string;
	rules: Ignore;
}

async function rulesIn(dir: string, file = join(dir, ".gitignore")): Promise<Rules[]> {
	const text = await readFile(file, "utf8").catch(() => null);
	return text === null ? [] : [{ dir, rules: ignore({ ignorecase: false }).add(text) }];
}

/** The ignore files above `dir` in its repository, outermost first; none for a folder that is ignored itself. */
async function rulesAbove(dir: string, signal?: AbortSignal): Promise<Rules[]> {
	const { code, out } = await askGit(["rev-parse", "--show-cdup", "--git-path", "info/exclude"], dir, signal).catch((error: unknown) => {
		log.warn("git did not start: a file search goes without the ignore rules above its folder", { error: String(error) });
		return { code: -1, out: "" };
	});
	if (code !== 0 || (await isIgnoredItself(dir, signal))) return [];
	const [up, exclude] = out.split(/\r?\n/);
	const root = resolve(dir, up);
	// `core.worktree` may point anywhere: then nothing above this folder has a say.
	if (relative(root, dir).split(sep)[0] === ".." || isAbsolute(relative(root, dir))) return [];
	const found = await rulesIn(root, resolve(dir, exclude));
	for (let at = root; at !== dir; at = join(at, relative(at, dir).split(sep)[0])) found.push(...(await rulesIn(at)));
	return found;
}

/** The innermost file with a say decides, as in git. */
function isIgnored(path: string, isDir: boolean, rules: Rules[]): boolean {
	for (const { dir, rules: own } of [...rules].reverse()) {
		const { ignored, unignored } = own.test(`${posix(relative(dir, path))}${isDir ? "/" : ""}`);
		if (ignored || unignored) return ignored;
	}
	return false;
}

/** `fd`'s matching, as pi's own Windows branch does it: a pattern with a slash is held against the path, any other against the name. */
function globMatcher(pi: Pick<PiModule, "Minimatch">, glob: string): (path: string, searched: string) => boolean {
	const pattern = cleanGlob(glob);
	const matchers = braceChoices(pi, pattern).map((each) => new pi.Minimatch(each.replace(/\/\*\*$/, "/**/*"), { dot: true, noext: true, nonegate: true, nocomment: true, nobrace: true, nocase: pattern === pattern.toLowerCase() }));
	const matches = (path: string) => matchers.some((matcher) => matcher.match(path));
	if (!pattern.includes("/")) return (path) => matches(basename(path));
	return isAbsolute(pattern) ? (path, searched) => matches(posix(join(searched, path))) : (path) => matches(posix(path));
}

async function walk(pi: PiModule, glob: string, searched: string, limit: number, signal?: AbortSignal): Promise<string[]> {
	const root = await realpath(searched);
	if (!(await stat(root)).isDirectory()) throw new Error(`Not a directory: ${searched}`);
	const matches = globMatcher(pi, glob);
	const found: string[] = [];
	let closed: unknown;
	const open = [{ dir: root, above: await rulesAbove(root, signal) }];
	for (let next = open.pop(); next && found.length < limit; next = open.pop()) {
		signal?.throwIfAborted();
		const { dir, above } = next;
		const entries = await readdir(dir, { withFileTypes: true }).catch((error: unknown) => {
			// One closed folder inside does not end the search.
			if (dir === root) throw error;
			closed ??= error;
			return [];
		});
		const rules = entries.some(({ name }) => name === ".gitignore") ? [...above, ...(await rulesIn(dir))] : above;
		const inside: typeof open = [];
		for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
			const path = join(dir, entry.name);
			const isDir = entry.isDirectory();
			if (entry.name === SKIPPED_DIR || isIgnored(path, isDir, rules)) continue;
			if (found.length < limit && matches(relative(root, path), searched)) found.push(`${posix(relative(root, path))}${isDir ? "/" : ""}`);
			if (isDir) inside.push({ dir: path, above: rules });
		}
		open.push(...inside.reverse());
	}
	if (closed && found.length === 0) throw closed;
	if (closed) log.warn("a file search left out a folder it could not read", { error: String(closed) });
	return found;
}

function walkingFind(pi: PiModule, cwd: string): FindTool {
	return {
		...pi.createFindToolDefinition(cwd),
		execute: (id, params, signal, onUpdate, ctx) =>
			pi.createFindToolDefinition(cwd, {
				operations: {
					exists: (path) => stat(path).then(() => true, () => false),
					glob: (pattern, path, { limit }) => walk(pi, pattern, path, limit, signal),
				},
			}).execute(id, params, signal, onUpdate, ctx),
	};
}

/** The search tools pi cannot run here. `replaced`: names an extension already answers to, which stay its own. */
export function missingSearchTools(pi: PiModule, cwd: string, replaced: ReadonlySet<string>) {
	return [
		...(replaced.has("grep") || pi.getToolPath("rg") ? [] : [gitGrep(pi, cwd)]),
		...(replaced.has("find") || pi.getToolPath("fd") ? [] : [walkingFind(pi, cwd)]),
	];
}
