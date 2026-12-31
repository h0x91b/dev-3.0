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

/** Fields of a `git config` answer, none for "not set". `missing`: there is no git that runs; otherwise `said` tells why it could not answer. */
async function askSettings(args: string[], signal?: AbortSignal, env: Record<string, string> = {}): Promise<{ fields?: string[]; said: string; missing?: true }> {
	let child: ReturnType<typeof startGit>;
	try {
		// Away from the searched folder: git is told which repository it is, and never looks for one itself.
		child = startGit(["config", "-z", "--type=path", ...args], parse(process.cwd()).root, signal, { ...GIT_ENV, ...env }, GIT_SETTINGS_TIMEOUT_MS);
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
async function* fileGroups(pi: PiModule, dir: string, glob: string | undefined, report: (error: unknown) => void, signal?: AbortSignal): AsyncGenerator<string[]> {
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
async function* gitLines(dir: string, args: string[], groups: AsyncIterable<string[]> | string[][], isDone: () => boolean, report: (error: unknown) => void, signal?: AbortSignal): AsyncGenerator<string> {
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
			const problems: string[] = [];
			const report = (error: unknown) => {
				if (problems.length < MAX_PROBLEMS) problems.push(error instanceof Error ? error.message : String(error));
			};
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
			const problem = isFull() ? "" : problems.join("; ").slice(0, MAX_ERROR_CHARS);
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

/** One file of ignore rules, seen from a folder: `below` is the way there from `dir`, where its patterns start. */
interface Rules {
	dir: string;
	below: string;
	/** Shared by every folder, so that what the package remembers is counted once. */
	file: { rules: Ignore; tested: number };
}

/** The rules in force in a folder, outermost first. `rg` and `fd` ask their own file, then `.ignore`, and only then git's. */
interface Scope {
	own: Rules[];
	search: Rules[];
	git: Rules[];
	inRepository: boolean;
	/** The git folders of the repositories around: a submodule keeps its own inside one of them. */
	gitDirs: string[];
}

/** The user's own rules, for every repository, read from its folder. */
type Everywhere = (repository: string) => Rules[];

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

/** `own` is a worktree's own folder, `common` the one all worktrees share; the same for any other repository. */
interface GitDir {
	own: string;
	common: string;
}

/**
 * The git folder of the repository in `dir`, null when there is none. A `.git` file or link in the tree may name any folder, so
 * one that is not provably this repository's is an error: its rules are not read, and what they may hide is not shown.
 * A worktree's folder names the worktree back, and a submodule's lies in the git folder of a repository around it.
 */
async function ownGitDir(dir: string, around: string[]): Promise<GitDir | null> {
	const entry = join(dir, SKIPPED_DIR);
	const link = /^gitdir: (.+?)[\r\n]*$/.exec((await readRules(entry)) ?? "")?.[1];
	const own = await realOrNull(link ? resolve(dir, link) : entry);
	// A `.git` file that names nothing, or a folder that is gone.
	if (!own || own === entry && !(await lstat(own)).isDirectory()) return null;
	const unproven = new Error(`The git folder of ${dir} cannot be shown to be its own, so it is not searched (after moving a worktree, run git worktree repair)`);
	if (!(await lstat(own)).isDirectory()) throw unproven;
	// Git takes a repository's settings and rules from where this file leads: only a worktree has one, and it leads two folders up.
	const shared = join(own, "commondir");
	if (await lstat(shared).catch(orNull)) {
		const main = dirname(dirname(own));
		const [common, back] = [(await readRules(shared))?.trim(), (await readRules(join(own, "gitdir")))?.trim()];
		if (common && back && basename(dirname(own)) === "worktrees" && (await realOrNull(resolve(own, common))) === main && (await realOrNull(resolve(own, back))) === entry) return { own, common: main };
		throw unproven;
	}
	if ([dir, ...around].some((folder) => isInside(own, folder))) return { own, common: own };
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
		let section = "";
		for (const line of ((await readRules(file, stat)) ?? "").replace(/^\uFEFF/, "").split(/\r?\n/)) {
			const [, header, setting] = /^\s*(\[(?:"[^"]*"|[^\]"])*\]?)?\s*(.*)$/.exec(line) as RegExpExecArray;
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

/** `core.excludesFile` in the settings of the user and the computer. */
async function userExcludesFile(repository: string | undefined, gitDir: GitDir | null, signal?: AbortSignal): Promise<string | undefined> {
	const { GIT_CONFIG_GLOBAL, GIT_CONFIG_SYSTEM, GIT_CONFIG_COUNT, GIT_CONFIG_PARAMETERS } = process.env;
	const own = GIT_CONFIG_GLOBAL ? [GIT_CONFIG_GLOBAL] : [join(settingsDir(), "git", "config"), join(homedir(), ".gitconfig")];
	const files = [GIT_CONFIG_SYSTEM || "/etc/gitconfig", ...own];
	// Git passes over one it may not open without a word; here that is an error.
	for (const file of files) await readRules(file, stat);
	const ask = (env: Record<string, string>) => askSettings(["--show-scope", "--get-all", "core.excludesFile"], signal, env);
	// Settings may depend on the repository (`includeIf`).
	const answer = await ask(gitDir ? { GIT_DIR: gitDir.own, GIT_WORK_TREE: repository ?? "" } : {});
	const last = (fields: string[]) => fields.filter((_, at) => at % 2 === 1 && fields[at - 1] !== "local" && fields[at - 1] !== "worktree").pop();
	if (answer.fields) return last(answer.fields);
	if (GIT_CONFIG_COUNT || GIT_CONFIG_PARAMETERS) throw new Error(answer.said);
	if (answer.missing) return readExcludesFile(files, answer.said);
	// It is the user's own file then, which git can leave out: it knows best where the computer's is.
	const system = await ask({ GIT_CONFIG_GLOBAL: "/dev/null" });
	if (!system.fields) throw new Error(answer.said);
	return (await readExcludesFile(own, answer.said)) ?? last(system.fields);
}

/** The same in a repository's own settings, read by themselves, so that broken ones elsewhere do not hide them. */
async function repositoryExcludesFile(gitDir: GitDir, signal?: AbortSignal): Promise<string | undefined> {
	let named: string | undefined;
	for (const file of new Set([join(gitDir.common, "config"), join(gitDir.own, "config.worktree")])) {
		const found = await lstat(file).catch(orNull);
		if (!found) continue;
		if (!found.isFile()) throw new Error(`${file} is not a regular file, and is not read`);
		const answer = await askSettings(["--file", file, "--includes", "--get-all", "core.excludesFile"], signal, { ...PLAIN_GIT, GIT_DIR: gitDir.own });
		if (!answer.fields && !answer.missing) throw new Error(answer.said);
		named = (answer.fields ? answer.fields[answer.fields.length - 1] : await readExcludesFile([file], answer.said)) ?? named;
	}
	return named;
}

/** The ignore files the user keeps outside the tree: git's, and for `find` the one of `fd`. Pi runs `rg` without its settings, so that has none. */
async function userRules(pi: PiModule, root: string, repository: string | undefined, gitDir: GitDir | null, ownFile: OwnRuleFile, signal?: AbortSignal): Promise<Everywhere> {
	const theirs = gitDir ? await repositoryExcludesFile(gitDir, signal) : undefined;
	const users = await userExcludesFile(repository, gitDir, signal);
	const top = repository ?? root;
	// These may be links: no repository put them there.
	const usersFile = users === undefined ? join(settingsDir(), "git", "ignore") : resolve(top, users);
	const git = (await readRules(usersFile, stat)) ?? "";
	const fd = ownFile === ".fdignore" ? withBraces(pi, (await readRules(join(process.platform === "win32" ? (process.env.APPDATA ?? settingsDir()) : settingsDir(), "fd", "ignore"), stat)) ?? "") : "";
	// What the repository's own settings name comes with the repository, so it has to be a file of its own, in this worktree or the main one.
	const file = theirs && (await realOrNull(resolve(top, theirs)));
	const own = [top, ...(gitDir ? [gitDir.common, ...(basename(gitDir.common) === SKIPPED_DIR ? [dirname(gitDir.common)] : [])] : [])];
	if (file && file !== (await realOrNull(usersFile)) && !own.some((folder) => isInside(file, folder))) throw new Error("core.excludesFile in this repository's settings leads outside it. Set it with git config --global instead");
	const here = file ? ((await readRules(file)) ?? "") : "";
	return (dir) => [...rulesOf(dir, fd), ...rulesOf(dir, git), ...(dir === top ? rulesOf(dir, here) : [])];
}

/** The first say wins, from the innermost file out, as in `rg` and `fd`. */
function isIgnored(name: string, isDir: boolean, { own, search, git }: Scope): boolean {
	for (const level of [own, search, git]) {
		for (let at = level.length - 1; at >= 0; at--) {
			const { ignored, unignored } = verdict(level[at], name, isDir);
			if (ignored || unignored) return ignored;
		}
	}
	return false;
}

/** The scope inside `dir`. `names` are the rule files the folder holds; a folder above the search goes without. */
async function enter(pi: PiModule, dir: string, above: Scope, ownFile: OwnRuleFile, everywhere: Everywhere, isRepository: boolean, names?: ReadonlySet<string>): Promise<Scope> {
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
	const gitDir = isRepository ? await ownGitDir(dir, above.gitDirs) : null;
	return {
		own: [...above.own.map(readmit), ...rulesOf(dir, withBraces(pi, await read(ownFile)))],
		search: [...above.search.map(readmit), ...rulesOf(dir, withBraces(pi, await read(".ignore")))],
		// A repository starts afresh, with none of the outer one's rules.
		git: [
			...(isRepository ? [...everywhere(dir), ...rulesOf(dir, gitDir ? await excludeRules(gitDir.common) : "")] : above.git.map(readmit)),
			...(inRepository || names ? rulesOf(dir, await read(".gitignore")) : []),
		],
		inRepository,
		gitDirs: gitDir ? [...above.gitDirs, gitDir.common] : above.gitDirs,
	};
}

/** The repository `dir` lies in, itself included, and the git folders of those around that one. A fault in these has no say here. */
async function repositoryAround(dir: string): Promise<{ repository?: string; gitDir: GitDir | null; around: string[] }> {
	const repositories: string[] = [];
	for (const at of [...foldersAbove(dir), dir]) if (await lstat(join(at, SKIPPED_DIR)).catch(orNull)) repositories.push(at);
	const repository = repositories.pop();
	const around: string[] = [];
	for (const at of repositories) {
		const outer = await ownGitDir(at, around).catch(() => null);
		if (outer) around.push(outer.common);
	}
	return { repository, gitDir: repository ? await ownGitDir(repository, around) : null, around };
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
async function* walk(pi: PiModule, root: string, ownFile: OwnRuleFile, report: (error: unknown) => void, signal?: AbortSignal, keeps: (path: string, isDir: boolean) => boolean = () => true): AsyncGenerator<{ path: string; isDir: boolean; isFile: boolean }> {
	const { repository, gitDir, around } = await repositoryAround(root);
	const everywhere = await userRules(pi, root, repository, gitDir, ownFile, signal);
	let scope: Scope = { own: [], search: [], git: [], inRepository: false, gitDirs: around };
	for (const dir of foldersAbove(root)) scope = await enter(pi, dir, scope, ownFile, everywhere, dir === repository);
	if (!scope.inRepository) scope.git = everywhere(root);

	const ruleFiles = new Set([SKIPPED_DIR, ownFile, ".ignore", ".gitignore"]);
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
		try {
			entries = await listFolder(dir);
			const names = new Set(entries.filter((entry) => ruleFiles.has(entry.name)).map((entry) => entry.name));
			rules = await enter(pi, dir, at.above, ownFile, everywhere, names.has(SKIPPED_DIR), names);
		} catch (error) {
			signal?.throwIfAborted();
			// One closed folder inside does not end the search.
			if (dir === root) throw error;
			report(error);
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
			if (entry.name === SKIPPED_DIR || !keeps(path, isDir) || isIgnored(entry.name, isDir, rules)) continue;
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

async function findNames(pi: PiModule, glob: string, searched: string, limit: number, signal?: AbortSignal): Promise<string[]> {
	const root = await realpath(searched);
	if (!(await stat(root)).isDirectory()) throw new Error(`Not a directory: ${searched}`);
	const matches = globMatcher(pi, glob);
	const found: string[] = [];
	let bytes = 0;
	let closed: unknown;
	for await (const { path, isDir } of walk(pi, root, ".fdignore", (error) => (closed ??= error), signal)) {
		if (!matches(path, searched)) continue;
		// As pi with `fd`: past what a result can show, names are only counted.
		found.push(bytes > pi.DEFAULT_MAX_BYTES ? "" : `${path}${isDir ? "/" : ""}`);
		bytes += Buffer.byteLength(path) + 1;
		if (found.length >= limit) break;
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
					glob: (pattern, path, { limit }) => findNames(pi, pattern, path, limit, signal),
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
