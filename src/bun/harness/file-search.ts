/**
 * `grep` and `find` for a read-only subagent, which has no shell, on a machine without the `rg` and `fd` pi runs them with.
 * One walk decides what may be read; git searches the text, as a process that can be stopped. decisions/2026/12/30/subagent-search-without-rg-and-fd.md
 */
import { createHash } from "node:crypto";
import type { Dirent } from "node:fs";
import { lstat, mkdir, mkdtemp, open as openFile, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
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
/** In any letter case: the file system says whether `.GIT` is `.git`, as on a Mac. */
const RULE_NAMES = /^\.(?:git|(?:git|rg|fd)?ignore)$/i;
const MAX_BRACE_CHOICES = 1_000;
/** As far as git itself looks for a zero byte. */
const BINARY_PROBE_BYTES = 8_000;
const MAX_ERROR_CHARS = 400;
/** What is kept of one line of git's output: any path and more text than a result shows. The rest is read and dropped. */
const MAX_LINE_BYTES = 8_192;
const MAX_RULE_FILE_BYTES = 1_000_000;
/** Entries or lines gone through before other work on the thread, a Stop included, gets its turn. */
const ENTRIES_PER_TURN = 1_000;
/** The same by time: a long ignore file makes a single entry slow. */
const MS_PER_TURN = 10;
/** Git reads its settings in a few milliseconds, unless one of them is a pipe nobody writes to. */
const GIT_SETTINGS_TIMEOUT_MS = 10_000;
/** Entries gone through before what they left behind is collected: a walk makes garbage faster than Bun looks for it. */
const ENTRIES_PER_COLLECTION = 20_000;
/** Files one git process is handed. */
const FILES_PER_GIT = 5_000;
/** Bun lists a folder only as a whole (its `opendir` too), so one this large is not entered: a million entries on a Mac. */
const MAX_FOLDER_BYTES = 32_000_000;
/** More are not kept: only the start of what they say is shown. */
const MAX_PROBLEMS = 20;
const posix = (path: string) => path.split(sep).join("/");

/** Git's answer must not depend on the caller's repository variables. */
const GIT_ENV = Object.fromEntries(["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_CONFIG"].map((name) => [name, ENV_UNSET]));

/** Git without the user's and the computer's settings, which may be broken. */
const PLAIN_GIT = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };

/** A search needs no settings at all. `\w` and ignoring case need a UTF-8 locale. */
const SEARCH_ENV = { ...GIT_ENV, ...PLAIN_GIT, LC_ALL: process.platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8" };

function startGit(args: string[], cwd: string, signal: AbortSignal | undefined, env: Record<string, string>, timeout?: number) {
	// A repository's own config may name a program for git to run (fsmonitor): never for a search.
	return spawn(["git", "-c", "core.fsmonitor=false", "-c", "core.longpaths=true", "--no-pager", ...args], { cwd, env, stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true, signal, timeout });
}

const NEEDS_GIT = "Git is needed to read which ignore file its settings name";

/** What git answers, none for "not set". `missing`: there is no git that runs; otherwise `said` tells why it could not answer. */
async function askGit(args: string[], signal?: AbortSignal, env: Record<string, string> = {}): Promise<{ fields?: string[]; said: string; missing?: true }> {
	let child: ReturnType<typeof startGit>;
	try {
		// Away from the searched folder: git is told which repository it is, and never looks for one itself.
		child = startGit(args, parse(process.cwd()).root, signal, { ...GIT_ENV, ...env }, GIT_SETTINGS_TIMEOUT_MS);
	} catch (error) {
		signal?.throwIfAborted();
		log.warn("git did not start: a file search reads git's settings itself", { error: String(error) });
		return { said: NEEDS_GIT, missing: true };
	}
	const [out, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
	signal?.throwIfAborted();
	if (child.signalCode) throw new Error("Git did not finish reading its settings");
	const said = stderr.trim();
	// 1 is "not set", but also what Apple's git ends with when its developer tools are gone.
	if (code === 0 || (code === 1 && !said)) return { fields: out.split("\0").slice(0, -1), said };
	return code === 1 ? { said: NEEDS_GIT, missing: true } : { said: said || "git could not read its settings" };
}

/** Every pattern a glob with braces stands for. `{ts}` is `ts`, as for `rg` and `fd`; braces they refuse are an error here too. */
function braceChoices(pi: Pick<PiModule, "Minimatch">, glob: string): string[] {
	const bare = glob.replace(/\\./gs, "");
	if (bare.split("{").length !== bare.split("}").length) throw new Error(`Invalid glob ${JSON.stringify(glob)}: a brace is not closed`);
	const choices = new pi.Minimatch(glob.replace(/(?<!\\)\{([^{},]*)\}/g, (all, only: string) => (only.includes("..") ? all : only)), { braceExpandMax: MAX_BRACE_CHOICES + 1, nonegate: true, nocomment: true }).braceExpand();
	if (choices.length > MAX_BRACE_CHOICES) throw new Error(`Invalid glob: its braces stand for more than ${MAX_BRACE_CHOICES} patterns`);
	return choices;
}

const cleanGlob = (glob: string) => (process.platform === "win32" ? glob.replaceAll("\\", "/") : glob).replace(/^(?:\.\/)+/, "");

/** `rg` takes such a glob for none. */
const NAMES_NOTHING = /^!*(?:\.?\/)*\s*$/;

/** `rg`'s `--glob`: which files it keeps. Its patterns read like ignore rules, plus braces; `!` leaves files and folders out. */
function globFilter(pi: Pick<PiModule, "Minimatch">, glob: string): (path: string, isDir: boolean) => boolean {
	const without = glob.startsWith("!");
	const choices = braceChoices(pi, cleanGlob(without ? glob.slice(1) : glob)).map((each) => each.replace(/^[#!]/, "\\$&"));
	// A folder that is named hides all it holds, but finds only itself: `src/*` is no deeper file. `src/` means what is inside.
	const inside = (each: string) => (each.endsWith("/") ? `${each.slice(0, -1).includes("/") ? "" : "**/"}${each}**` : each);
	const [named] = rulesOf("", without ? choices.join("\n") : [...choices.map(inside), "!*/"].join("\n"));
	return (path, isDir) => (without ? !verdict(named, path, isDir).ignored : isDir || verdict(named, path, false).ignored);
}

/**
 * `rg`'s pattern for git: `\<`, `\>`, `\A` and `\z` differ there. What `rg` refuses is refused here too, since git answers it
 * with "no match": a line break, and look-around, which sees the next line.
 */
function perlPattern(pattern: string, literal: boolean): string {
	const refuse = (what: string) => { throw new Error(`The search goes line by line: a pattern cannot contain ${what}`); };
	if (/[\r\n]/.test(pattern)) refuse("a line break");
	if (literal) return pattern;
	const plain = pattern.replace(/\\(?:x0[aA]|x\{0*[aA]\}|o\{0*12\}|012|12(?!\d)|cJ|R|(.))/g, (all, other?: string) => (other ? all : "\\n"));
	return plain.replace(/\[\^?\]?(?:\\.|[^\]\\])*\]|\(\?<?[=!]|\\(.)/g, (all, escaped?: string) => {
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

/** Each line of a stream, cut at `MAX_LINE_BYTES`: a binary file can be one line of any length. */
async function* linesOf(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
	let open: Buffer[] = [];
	let kept = 0;
	const keep = (part: Uint8Array) => {
		if (kept >= MAX_LINE_BYTES || part.length === 0) return;
		// A copy: a view would hold on to the whole chunk.
		open.push(Buffer.from(part.subarray(0, MAX_LINE_BYTES - kept)));
		kept += open[open.length - 1].length;
	};
	const close = () => {
		const line = Buffer.concat(open).toString("utf8");
		open = [];
		kept = 0;
		return line;
	};
	for await (const chunk of stream) {
		let from = 0;
		for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10, from)) {
			keep(chunk.subarray(from, end));
			yield close();
			from = end + 1;
		}
		keep(chunk.subarray(from));
	}
	if (kept) yield close();
}

/** The files below a folder that may be searched, in groups for one git process each. */
async function* fileGroups(pi: PiModule, dir: string, glob: string | undefined, report: Report, signal?: AbortSignal): AsyncGenerator<string[]> {
	let files: string[] = [];
	for await (const { path, isFile } of walk(pi, dir, ".rgignore", report, signal, glob && !NAMES_NOTHING.test(glob) ? globFilter(pi, glob) : undefined)) {
		if (!isFile) continue;
		// A line break would split git's answer, and the last piece may read like another file's.
		if (/[\uFFFD\n]/.test(path)) report(`${JSON.stringify(path)}: git cannot be asked for this name`);
		else if (files.push(path) === FILES_PER_GIT) {
			yield files;
			files = [];
		}
	}
	if (files.length) yield files;
}

/** An index (git's documented version 2) that names these files and nothing else: git opens what it lists, and never looks at a folder itself. */
function indexOf(files: string[]): Buffer {
	const head = Buffer.alloc(12);
	head.write("DIRC");
	head.writeUInt32BE(2, 4);
	head.writeUInt32BE(files.length, 8);
	const entries = files.map((file) => Buffer.from(file)).sort(Buffer.compare).map((name) => {
		const entry = Buffer.alloc((62 + name.length + 8) & ~7);
		entry.writeUInt32BE(0o100644, 24);
		entry.writeUInt16BE(Math.min(name.length, 0xfff), 60);
		name.copy(entry, 62);
		return entry;
	});
	const body = Buffer.concat([head, ...entries]);
	return Buffer.concat([body, createHash("sha1").update(body).digest()]);
}

/** What `git grep` answers for each group of files, line by line. A reader that stops early ends git too. */
async function* gitLines(dir: string, args: string[], groups: AsyncIterable<string[]> | string[][], isDone: () => boolean, report: Report, signal?: AbortSignal): AsyncGenerator<string> {
	// An empty repository outside the searched tree, for the index alone.
	const gitDir = await mkdtemp(join(tmpdir(), "dev3-search-"));
	try {
		await Promise.all([mkdir(join(gitDir, "objects")), mkdir(join(gitDir, "refs")), writeFile(join(gitDir, "HEAD"), "ref: refs/heads/none\n")]);
		for await (const files of groups) {
			await writeFile(join(gitDir, "index"), indexOf(files));
			const child = startGit(["grep", "--no-recurse-submodules", "--no-color", ...args], dir, signal, { ...SEARCH_ENV, GIT_DIR: gitDir, GIT_WORK_TREE: dir });
			const errors = new Response(child.stderr).text();
			let read = false;
			try {
				yield* linesOf(child.stdout);
				read = true;
			} finally {
				if (!read) child.kill();
				await child.exited;
			}
			signal?.throwIfAborted();
			if (isDone()) return;
			const code = await child.exited;
			const said = (await errors).trim();
			if (code !== 0 && code !== 1) throw new Error(said || `git grep exited with code ${code}`);
			// Git tells of a file it could not read only here, and still ends as if nothing matched.
			if (said) report(said.replace(/\s*\n\s*/g, "; "));
		}
	} finally {
		await rm(gitDir, { recursive: true, force: true, maxRetries: 3 }).catch((error: unknown) => log.warn("a file search left its temporary folder behind", { error: String(error) }));
	}
}

/** Hears of what a search could not read: a `folder` when all of it had to be left out. */
type Report = (error: unknown, folder?: string) => void;

/** What a search could not read, for the subagent: every folder left out comes before the reasons, which may be cut. */
function problemList(): { report: Report; shown: () => string } {
	const folders: string[] = [];
	const reasons: string[] = [];
	let count = 0;
	return {
		report(error, folder) {
			if (folder && ++count <= MAX_PROBLEMS) folders.push(JSON.stringify(folder));
			if (reasons.length < MAX_PROBLEMS) reasons.push(error instanceof Error ? error.message : String(error));
		},
		shown() {
			const why = reasons.join("; ").slice(0, MAX_ERROR_CHARS);
			return count ? `left out ${folders.join(", ")}${count > folders.length ? ` and ${count - folders.length} more` : ""}. ${why}` : why;
		},
	};
}

function gitGrep(pi: PiModule, cwd: string): GrepTool {
	return {
		...pi.createGrepToolDefinition(cwd),
		async execute(_id, params, signal, _onUpdate, ctx) {
			signal?.throwIfAborted();
			const target = pi.resolveToCwd(params.path || ".", ctx?.cwd || cwd);
			const found = await stat(target).catch(() => { throw new Error(`Path not found: ${target}`); });
			const isDir = found.isDirectory();
			if (!isDir && !found.isFile()) throw new Error(`Not a file or folder: ${target}`);
			// Git does not follow links, so what is asked for by name is searched where it really is.
			const file = await realpath(target);
			const dir = isDir ? file : dirname(file);
			const pattern = perlPattern(params.pattern, !!params.literal);
			const limit = Math.max(1, Math.floor(params.limit ?? DEFAULT_MATCHES));
			const context = params.context && params.context > 0 ? Math.min(Math.floor(params.context), 10_000) : 0;
			const lines: string[] = [];
			let bytes = 0;
			let matches = 0;
			let more = false;
			let cut = false;
			let last = { path: "", until: 0 };
			let at = { path: "", binary: false };
			let read = 0;
			const { report, shown } = problemList();
			const isFull = () => more || bytes - 1 > pi.DEFAULT_MAX_BYTES;
			const args = [
				// `--column` prints a third field for a match and none for a context line: with `-z` nothing else tells them apart.
				// `-a`: git's attributes call many text files binary (lockfiles, snapshots). Real ones are left out below.
				"-a", "-n", "-z", "--column", params.literal ? "-F" : "-P",
				...(params.ignoreCase ? ["-i"] : []),
				...(context ? [`-C${context}`] : []),
				"-e", pattern,
			];
			for await (const raw of gitLines(dir, args, isDir ? fileGroups(pi, dir, params.glob, report, signal) : [[basename(file)]], isFull, report, signal)) {
				if (++read % ENTRIES_PER_TURN === 0) await nextTurn();
				const found = /^([^\0]+)\0(\d+)\0(?:(\d+)\0)?/.exec(raw);
				if (!found) continue;
				const [head, name, number, column] = found;
				// As `rg`: a binary file is left out of a folder, never of a search that names it.
				if (isDir && at.path !== name) at = { path: name, binary: await isBinary(join(dir, name)).catch((error: unknown) => (report(error), true)) };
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
				// The context of the last match is still shown after the match that proves there are more.
				if (bytes - 1 > pi.DEFAULT_MAX_BYTES || (more && Number(number) >= last.until)) break;
			}
			const problem = shown();
			if (matches === 0) return { content: [{ type: "text", text: problem ? `No matches found in what could be searched\n\n[Not everything could be searched: ${problem}]` : "No matches found" }], details: undefined };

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

/** One file of ignore rules, seen from a folder: `below` is the way there from `dir`, where its patterns start. */
interface Rules {
	dir: string;
	below: string;
	/** Shared by every folder, so that what the package remembers is counted once. */
	file: { rules: Ignore; tested: number };
}

/** The rules in force in a folder, outermost first. `rg` and `fd` ask their own file, then `.ignore`, and only then git's. */
interface Scope {
	/** What the user hides, outside the tree. Each file hides by itself: nothing in the tree, and no other of them, undoes it. */
	users: Rules[];
	own: Rules[];
	search: Rules[];
	git: Rules[];
	inRepository: boolean;
	/** The git folders of the repositories around: a submodule keeps its own inside one of them. */
	gitDirs: string[];
}

/** The user's own rules for what is in `top`, the folder of `repository` if it is one. */
type UserRules = (top: string, repository?: Repository) => Promise<Rules[]>;

type OwnRuleFile = ".rgignore" | ".fdignore";

const rulesOf = (dir: string, text: string): Rules[] => (text.trim() ? [{ dir, below: "", file: { rules: ignore({ ignorecase: false }).add(text), tested: 0 } }] : []);

/** `.ignore` and its like belong to `rg` and `fd`, which know braces. A line whose braces make no sense stays as it is. */
function withBraces(pi: Pick<PiModule, "Minimatch">, text: string): string {
	return text.replace(/^\uFEFF/, "").split(/\r?\n/).flatMap((line) => {
		if (!line.includes("{") || line.startsWith("#")) return [line];
		const not = line.startsWith("!") ? "!" : "";
		try {
			return braceChoices(pi, line.slice(not.length)).map((each) => not + each.replace(/^[#!]/, "\\$&"));
		} catch (error) {
			log.warn("an ignore rule with braces is read as plain text", { error: String(error) });
			return [line];
		}
	}).join("\n");
}

/** What one file says of a path in the folder it is seen from. */
function verdict({ below, file }: Rules, path: string, isDir: boolean) {
	// The package remembers every path it was asked about: a copy of the rules starts empty.
	if (++file.tested > ENTRIES_PER_TURN) Object.assign(file, { rules: ignore({ ignorecase: false }).add(file.rules), tested: 0 });
	return file.rules.test(`${below}${path}${isDir ? "/" : ""}`);
}

/** Only "there is none" is null: anything else may hide a rule. */
function orNull(error: NodeJS.ErrnoException): null {
	if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
	throw error;
}

/** Null when there is no such file. One that is there but cannot be read is an error: its folder may hold what it hides. */
async function readRules(file: string, look: typeof stat = lstat): Promise<string | null> {
	const found = await look(file).catch(orNull);
	// As git: a link may lead out of the tree, and a pipe would never end.
	if (!found?.isFile()) return null;
	if (found.size > MAX_RULE_FILE_BYTES) throw new Error(`Ignore rules too large to read: ${file}`);
	return readFile(file, "utf8");
}

const isInside = (path: string, folder: string) => path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep);
const realOrNull = (path: string) => realpath(path).catch(orNull);

/** The git folders of the repository in `dir`: `own` is a worktree's own, `common` the one all worktrees share; the same for any other. */
interface Repository {
	dir: string;
	own: string;
	common: string;
}

/**
 * The repository whose `.git` is in `dir`. A `.git` file or link in the tree may name any folder, or none, so one that is not
 * provably this repository's is an error: its rules are not read, and what they may hide is not shown.
 * A worktree's folder names the worktree back, and a submodule's lies in the git folder of a repository around it.
 */
async function repositoryIn(dir: string, around: string[]): Promise<Repository> {
	const entry = join(dir, SKIPPED_DIR);
	const link = /^gitdir: (.+?)[\r\n]*$/.exec((await readRules(entry)) ?? "")?.[1];
	const own = await realOrNull(link ? resolve(dir, link) : entry);
	const unproven = new Error(`The git folder of ${dir} cannot be shown to be its own, so it is not searched (after moving a worktree, run git worktree repair)`);
	if (!own || !(await lstat(own)).isDirectory()) throw unproven;
	// Git takes a repository's settings and rules from where this file leads: only a worktree has one, and it leads two folders up.
	const shared = join(own, "commondir");
	if (await lstat(shared).catch(orNull)) {
		const main = dirname(dirname(own));
		const [common, back] = [(await readRules(shared))?.trim(), (await readRules(join(own, "gitdir")))?.trim()];
		if (common && back && basename(dirname(own)) === "worktrees" && (await realOrNull(resolve(own, common))) === main && (await realOrNull(resolve(own, back))) === entry) return { dir, own, common: main };
		throw unproven;
	}
	if ([dir, ...around].some((folder) => isInside(own, folder))) return { dir, own, common: own };
	throw unproven;
}

/** `info/exclude` of a repository. A link is not followed, and what it hides must not be shown either. */
async function excludeRules(gitDir: string): Promise<string> {
	const file = join(gitDir, "info", "exclude");
	const real = await realOrNull(file);
	if (real && real !== file) throw new Error(`${file} is a link, which is not followed. Name its target in git's core.excludesFile instead`);
	return (await readRules(file)) ?? "";
}

const settingsDir = () => process.env.XDG_CONFIG_HOME || join(homedir(), ".config");

/** The same from these files, without git. Only a plain line is taken: a wrong guess would show what they hide. */
async function readExcludesFile(files: string[], said: string): Promise<string | undefined> {
	let named: string | undefined;
	for (const file of files) {
		const text = (await readRules(file, stat)) ?? "";
		// Not text as git reads it, UTF-16 for one.
		if (text.includes("\0")) throw new Error(said);
		let section = "";
		for (const line of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
			const [, header, setting] = /^\s*(\[(?:"[^"]*"|[^\]"])*\]?)?\s*(.*)$/.exec(line) as RegExpExecArray;
			// A value that goes on in the next line, or a second header in this one: what follows may not be what it looks like.
			if (line.endsWith("\\") || setting.startsWith("[")) throw new Error(said);
			if (header) section = header.toLowerCase().replace(/\s/g, "");
			if (section.startsWith("[include")) throw new Error(said);
			// A header that is not closed may stand for any section.
			if (!/^excludesfile/i.test(setting) || (section !== "[core]" && section.endsWith("]"))) continue;
			const plain = /^excludesfile\s*=\s*(?!"?(?:~[^/]|[%:]))(?:"([^"\\]*)"|([^\s"\\#;]+))\s*$/i.exec(setting);
			if (!plain) throw new Error(said);
			named = plain[1] ?? plain[2];
		}
	}
	return named?.replace(/^~(?=\/)/, homedir());
}

/**
 * `core.excludesFile` as the user's settings name it, and as the repository's own do. Git reads both, so that settings per worktree
 * and conditions (`includeIf`) count exactly where they do for git. What it cannot tell for sure is an error.
 */
async function excludesFiles(repository?: Repository, signal?: AbortSignal): Promise<{ users?: string; here?: string }> {
	const { GIT_CONFIG_GLOBAL, GIT_CONFIG_SYSTEM, GIT_CONFIG_COUNT, GIT_CONFIG_PARAMETERS } = process.env;
	const own = GIT_CONFIG_GLOBAL ? [GIT_CONFIG_GLOBAL] : [join(settingsDir(), "git", "config"), join(homedir(), ".gitconfig")];
	const files = [GIT_CONFIG_SYSTEM || "/etc/gitconfig", ...own];
	// Git passes over one it may not open without a word; here that is an error.
	for (const file of files) await readRules(file, stat);
	const context: Record<string, string> = repository ? { GIT_DIR: repository.own, GIT_WORK_TREE: repository.dir } : {};
	const theirs = repository ? await settingsOf(repository) : [];
	const ask = (env: Record<string, string>) => askGit(["config", "-z", "--type=path", "--show-scope", "--get-all", "core.excludesFile"], signal, { ...context, ...env });
	const split = (fields: string[]) => {
		const last = (isHere: boolean) => fields.filter((_, at) => at % 2 === 1 && /^(local|worktree)$/.test(fields[at - 1]) === isHere).pop();
		return { users: last(false), here: last(true) };
	};
	// `git config` answers "not set" for a repository it does not take for one, so another command has to open it.
	const [opened, answer] = await Promise.all([repository && askGit(["rev-parse", "--git-dir"], signal, { ...PLAIN_GIT, ...context }), ask({})]);
	if (opened && !opened.fields && !opened.missing) throw new Error(`The repository in ${repository?.dir} is not searched: ${opened.said}`);
	if (answer.fields) return split(answer.fields);
	if (GIT_CONFIG_COUNT || GIT_CONFIG_PARAMETERS) throw new Error(answer.said);
	if (answer.missing) {
		// Only git can tell whether settings per worktree are on.
		if (theirs.length > 1) throw new Error(answer.said);
		return { users: await readExcludesFile(files, answer.said), here: await readExcludesFile(theirs, answer.said) };
	}
	// It is the user's own file then, which git can leave out: it knows best where the computer's is.
	const without = await ask({ GIT_CONFIG_GLOBAL: "/dev/null" });
	if (!without.fields) throw new Error(answer.said);
	const { users, here } = split(without.fields);
	return { users: (await readExcludesFile(own, answer.said)) ?? users, here };
}

/** The settings files of a repository, with the one of its worktree where settings per worktree may be on. */
async function settingsOf({ common, own }: Repository): Promise<string[]> {
	const files: string[] = [];
	const add = async (file: string) => {
		const found = await lstat(file).catch(orNull);
		if (found && !found.isFile()) throw new Error(`${file} is not a regular file, and is not read`);
		if (found) files.push(file);
	};
	const shared = join(common, "config");
	await add(shared);
	if (/worktreeconfig(?!\s*=\s*(?:false|no|off|0)\s*$)/im.test((await readRules(shared)) ?? "")) await add(join(own, "config.worktree"));
	return files;
}

/** The ignore files the user keeps outside the tree: git's, those of this repository, and for `find` the one of `fd`. Pi runs `rg` without its settings, so that has none. */
async function userRules(pi: PiModule, ownFile: OwnRuleFile, signal: AbortSignal | undefined, top: string, repository?: Repository): Promise<Rules[]> {
	const { users, here } = await excludesFiles(repository, signal);
	// These may be links: no repository put them there.
	const usersFile = users === undefined ? join(settingsDir(), "git", "ignore") : resolve(top, users);
	const fdFile = join(process.platform === "win32" ? (process.env.APPDATA ?? settingsDir()) : settingsDir(), "fd", "ignore");
	const texts = [(await readRules(usersFile, stat)) ?? "", ownFile === ".fdignore" ? withBraces(pi, (await readRules(fdFile, stat)) ?? "") : ""];
	if (repository) {
		const { common } = repository;
		texts.push(await excludeRules(common));
		// What the repository's own settings name comes with the repository, so it has to be a file of its own, in this worktree or the main one.
		const file = here && (await realOrNull(resolve(top, here)));
		const own = [top, common, ...(basename(common) === SKIPPED_DIR ? [dirname(common)] : [])];
		if (file && file !== (await realOrNull(usersFile)) && !own.some((folder) => isInside(file, folder))) throw new Error("core.excludesFile in this repository's settings leads outside it. Set it with git config --global instead");
		if (file) texts.push((await readRules(file)) ?? "");
	}
	return texts.flatMap((text) => rulesOf(top, text));
}

/** What the user hides stays hidden. In the tree the first say wins, from the innermost file out, as in `rg` and `fd`. */
function isIgnored(name: string, isDir: boolean, { users, own, search, git }: Scope): boolean {
	if (users.some((rules) => verdict(rules, name, isDir).ignored)) return true;
	for (const level of [own, search, git]) {
		for (let at = level.length - 1; at >= 0; at--) {
			const { ignored, unignored } = verdict(level[at], name, isDir);
			if (ignored || unignored) return ignored;
		}
	}
	return false;
}

/** The scope inside `dir`. `names` are the rule files the folder holds; a folder above the search goes without. */
async function enter(pi: PiModule, dir: string, above: Scope, ownFile: OwnRuleFile, usersIn: UserRules, isRepository: boolean, names?: ReadonlySet<string>): Promise<Scope> {
	// We are inside, so a rule that hides the folder itself has been overruled. What it says of single files still counts.
	const readmit = (from: Rules): Rules => {
		const path = posix(relative(from.dir, dir));
		if (!path) return from;
		const { file } = from;
		const hidden = verdict({ ...from, below: "" }, path, true).ignored;
		return { ...from, below: `${path}/`, file: hidden ? { rules: ignore({ ignorecase: false }).add(file.rules).add(`!/${path.replace(/[\\*?[\] ]/g, "\\$&")}/`), tested: 0 } : file };
	};
	const read = async (name: string) => (!names || names.has(name) ? ((await readRules(join(dir, name))) ?? "") : "");
	const inRepository = above.inRepository || isRepository;
	const repository = isRepository ? await repositoryIn(dir, above.gitDirs) : undefined;
	return {
		// A repository starts afresh, with none of the outer one's rules: git's settings may name other files for it.
		users: repository ? await usersIn(dir, repository) : above.users.map(readmit),
		own: [...above.own.map(readmit), ...rulesOf(dir, withBraces(pi, await read(ownFile)))],
		search: [...above.search.map(readmit), ...rulesOf(dir, withBraces(pi, await read(".ignore")))],
		git: [...(repository ? [] : above.git.map(readmit)), ...(inRepository || names ? rulesOf(dir, await read(".gitignore")) : [])],
		inRepository,
		gitDirs: repository ? [...above.gitDirs, repository.common] : above.gitDirs,
	};
}

/** The folder of the repository `dir` lies in, itself included, and the git folders of those around that one. A fault in these has no say here. */
async function repositoryAround(dir: string): Promise<{ repository?: string; around: string[] }> {
	const repositories: string[] = [];
	for (const at of [...foldersAbove(dir), dir]) if (await lstat(join(at, SKIPPED_DIR)).catch(orNull)) repositories.push(at);
	const repository = repositories.pop();
	const around: string[] = [];
	for (const at of repositories) {
		const outer = await repositoryIn(at, around).catch(() => null);
		if (outer) around.push(outer.common);
	}
	return { repository, around };
}

function foldersAbove(dir: string): string[] {
	const above: string[] = [];
	for (let at = dir; at !== dirname(at); at = dirname(at)) above.unshift(dirname(at));
	return above;
}

async function listFolder(dir: string): Promise<Dirent[]> {
	if ((await lstat(dir)).size > MAX_FOLDER_BYTES) throw new Error(`Too many entries to go through: ${dir}`);
	return readdir(dir, { withFileTypes: true });
}

/** Everything below `root` that no rule hides, folder by folder. `report` hears of a folder that had to be left out. */
async function* walk(pi: PiModule, root: string, ownFile: OwnRuleFile, report: Report, signal?: AbortSignal, keeps: (path: string, isDir: boolean) => boolean = () => true): AsyncGenerator<{ path: string; isDir: boolean; isFile: boolean }> {
	const { repository, around } = await repositoryAround(root);
	const usersIn: UserRules = (top, its) => userRules(pi, ownFile, signal, top, its);
	let scope: Scope = { users: [], own: [], search: [], git: [], inRepository: false, gitDirs: around };
	for (const dir of foldersAbove(root)) scope = await enter(pi, dir, scope, ownFile, usersIn, dir === repository);
	if (!repository) scope.users = await usersIn(root);

	let checked = 0;
	let turnAt = performance.now();
	// Names only, a folder's whole path is built when its turn comes.
	const open = [{ parent: root, names: [""], above: scope }];
	for (let at = open[0]; at; at = open[open.length - 1]) {
		const name = at.names.pop();
		if (name === undefined) {
			open.pop();
			continue;
		}
		signal?.throwIfAborted();
		const dir = join(at.parent, name);
		const below = dir === root ? "" : `${posix(relative(root, dir))}/`;
		const inside: string[] = [];
		let entries: Dirent[];
		let rules: Scope;
		let isRepository: boolean;
		try {
			entries = await listFolder(dir);
			const names = new Set(entries.filter((entry) => RULE_NAMES.test(entry.name)).map((entry) => entry.name.toLowerCase()));
			isRepository = names.has(SKIPPED_DIR) && !!(await lstat(join(dir, SKIPPED_DIR)).catch(orNull));
			rules = await enter(pi, dir, at.above, ownFile, usersIn, isRepository, names);
		} catch (error) {
			signal?.throwIfAborted();
			// One closed folder inside does not end the search.
			if (dir === root) throw error;
			report(error, posix(relative(root, dir)));
			continue;
		}
		// Taken off the list, so that a large folder is let go of while it is gone through.
		for (let entry = entries.pop(); entry; entry = entries.pop()) {
			if (++checked % ENTRIES_PER_TURN === 0 || performance.now() - turnAt > MS_PER_TURN) {
				await nextTurn();
				turnAt = performance.now();
				if (checked % ENTRIES_PER_COLLECTION === 0) globalThis.Bun?.gc(false);
				signal?.throwIfAborted();
			}
			const isDir = entry.isDirectory();
			const path = `${below}${entry.name}`;
			if ((isRepository && entry.name.toLowerCase() === SKIPPED_DIR) || !keeps(path, isDir) || isIgnored(entry.name, isDir, rules)) continue;
			yield { path, isDir, isFile: entry.isFile() };
			if (isDir) inside.push(entry.name);
		}
		if (inside.length) open.push({ parent: dir, names: inside, above: rules });
	}
}

/** `fd`'s matching, as pi's own Windows branch does it: a pattern with a slash is held against the path, any other against the name. */
function globMatcher(pi: Pick<PiModule, "Minimatch">, glob: string): (path: string, searched: string) => boolean {
	const pattern = cleanGlob(glob);
	const matchers = braceChoices(pi, pattern).map((each) => new pi.Minimatch(each.replace(/\/\*\*$/, "/**/*"), { dot: true, noext: true, nonegate: true, nocomment: true, nobrace: true, nocase: pattern === pattern.toLowerCase() }));
	const matches = (path: string) => matchers.some((matcher) => matcher.match(path));
	if (!pattern.includes("/")) return (path) => matches(basename(path));
	return isAbsolute(pattern) ? (path, searched) => matches(posix(join(searched, path))) : (path) => matches(posix(path));
}

async function findNames(pi: PiModule, glob: string, searched: string, limit: number, report: Report, signal?: AbortSignal): Promise<string[]> {
	const root = await realpath(searched);
	if (!(await stat(root)).isDirectory()) throw new Error(`Not a directory: ${searched}`);
	const matches = globMatcher(pi, glob);
	const found: string[] = [];
	let bytes = 0;
	for await (const { path, isDir } of walk(pi, root, ".fdignore", report, signal)) {
		if (!matches(path, searched)) continue;
		// As pi with `fd`: past what a result can show, names are only counted.
		found.push(bytes > pi.DEFAULT_MAX_BYTES ? "" : `${path}${isDir ? "/" : ""}`);
		bytes += Buffer.byteLength(path) + 1;
		if (found.length >= limit) break;
	}
	return found;
}

function walkingFind(pi: PiModule, cwd: string): FindTool {
	return {
		...pi.createFindToolDefinition(cwd),
		async execute(id, params, signal, onUpdate, ctx) {
			const { report, shown } = problemList();
			const result = await pi.createFindToolDefinition(cwd, {
				operations: {
					exists: (path) => stat(path).then(() => true, () => false),
					glob: (pattern, path, { limit }) => findNames(pi, pattern, path, limit, report, signal),
				},
			}).execute(id, params, signal, onUpdate, ctx);
			const problem = shown();
			if (problem) result.content.push({ type: "text", text: `\n\n[Not everything could be searched: ${problem}]` });
			return result;
		},
	};
}

/** The search tools pi cannot run here. `replaced`: names an extension already answers to, which stay its own. */
export function missingSearchTools(pi: PiModule, cwd: string, replaced: ReadonlySet<string>) {
	return [
		...(replaced.has("grep") || pi.getToolPath("rg") ? [] : [gitGrep(pi, cwd)]),
		...(replaced.has("find") || pi.getToolPath("fd") ? [] : [walkingFind(pi, cwd)]),
	];
}
