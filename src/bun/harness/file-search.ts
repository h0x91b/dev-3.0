/**
 * `grep` and `find` for a read-only subagent, which has no shell, on a machine without the `rg` and `fd` pi runs them with.
 * One walk decides what may be read; git searches the text, as a process that can be stopped. decisions/2026/12/30/subagent-search-without-rg-and-fd.md
 */
import type { Dirent } from "node:fs";
import { lstat, open as openFile, readdir, readFile, realpath, stat } from "node:fs/promises";
import { devNull, homedir } from "node:os";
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
/** Paths one git process is handed, within what a command line may hold. */
const PATHS_PER_GIT = 2_000;
/** Git holds every file against every path it was given: from here on a folder is handed over whole. */
const WIDE_FOLDER_FILES = 200;
const PATH_CHARS_PER_GIT = process.platform === "win32" ? 24_000 : 200_000;
const posix = (path: string) => path.split(sep).join("/");

/** Git's answer must not depend on the caller's repository variables, and `\w` or ignoring case need a UTF-8 locale. */
const GIT_ENV = {
	...Object.fromEntries(["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_LITERAL_PATHSPECS", "GIT_GLOB_PATHSPECS", "GIT_NOGLOB_PATHSPECS", "GIT_ICASE_PATHSPECS"].map((name) => [name, ENV_UNSET])),
	LC_ALL: process.platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8",
};

/** A text search needs no repository, and in one git cannot open it would fail or look in the wrong folder. */
const NO_REPOSITORY_ENV = { ...GIT_ENV, GIT_DIR: devNull };

function startGit(args: string[], cwd: string, signal?: AbortSignal, env: Record<string, string> = GIT_ENV) {
	// A repository's own config may name a program for git to run (fsmonitor): never for a search.
	return spawn(["git", "-c", "core.fsmonitor=false", "-c", "grep.fullName=false", "--no-pager", ...args], { cwd, env, stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true, signal });
}

async function askGit(args: string[], cwd: string, signal?: AbortSignal): Promise<{ code: number; out: string; said: string }> {
	try {
		const child = startGit(args, cwd, signal);
		const [out, said, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
		return { code, out, said };
	} catch (error) {
		signal?.throwIfAborted();
		log.warn("git did not start: a file search goes without the ignore file only git can name", { error: String(error) });
		return { code: -1, out: "", said: "" };
	}
}

/** Every pattern a glob with braces stands for. `{ts}` is `ts`, as for `rg` and `fd`; what they refuse is an error here too. */
function braceChoices(pi: Pick<PiModule, "Minimatch">, glob: string): string[] {
	const bare = glob.replace(/\\./gs, "");
	if (bare.split("{").length !== bare.split("}").length) throw new Error(`Invalid glob ${JSON.stringify(glob)}: a brace is not closed`);
	const choices = new pi.Minimatch(glob.replace(/(?<!\\)\{([^{},]*)\}/g, (all, only: string) => (only.includes("..") ? all : only)), { braceExpandMax: MAX_BRACE_CHOICES + 1 }).braceExpand();
	if (choices.length > MAX_BRACE_CHOICES) throw new Error(`Invalid glob: its braces stand for more than ${MAX_BRACE_CHOICES} patterns`);
	return choices;
}

const cleanGlob = (glob: string) => (process.platform === "win32" ? glob.replaceAll("\\", "/") : glob).replace(/^(?:\.\/)+/, "");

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

/** Git on a Mac may answer in the other spelling of an accent. Elsewhere the two are two files. */
const spelled = (name: string) => (process.platform === "darwin" ? name.normalize() : name);

/** The files below a folder that may be searched, in groups for one git process each: what it is told, and the only names it may answer with. */
async function* fileGroups(pi: PiModule, dir: string, glob: string | undefined, report: (error: unknown) => void, signal?: AbortSignal): AsyncGenerator<{ specs: string[]; allowed: Set<string> }> {
	let specs: string[] = [];
	let allowed = new Set<string>();
	let chars = 0;
	let folder = "";
	let files: string[] = [];
	let hidden: string[] = [];
	let canBeWhole = true;
	const add = (spec: string) => {
		specs.push(spec);
		chars += spec.length + 1;
	};
	const take = () => {
		const group = { specs, allowed };
		specs = [];
		allowed = new Set();
		chars = 0;
		return group;
	};
	function* closeFolder() {
		if (canBeWhole && files.length > WIDE_FOLDER_FILES) {
			if (specs.length) yield take();
			// On Windows git reads every backslash as a slash, so only a real one is escaped with it.
			const inside = folder === "." ? "" : `${folder.replace(/[\\*?[]/g, (sign) => (sign === "\\" ? "\\\\" : `[${sign}]`))}/`;
			add(`:(glob)${inside}*`);
			add(`:(exclude,glob)${inside}*/**`);
			// Spares git reading what is hidden. `allowed` is what keeps it out of the result, also past this limit.
			for (const name of hidden) {
				if (specs.length > WIDE_FOLDER_FILES || chars + name.length > PATH_CHARS_PER_GIT / 2) break;
				add(`:(exclude,literal)${name}`);
			}
			for (const name of files) allowed.add(spelled(name));
			yield take();
		} else {
			for (const name of files) {
				if (specs.length >= PATHS_PER_GIT || (specs.length && chars + name.length > PATH_CHARS_PER_GIT)) yield take();
				add(`:(literal)${name}`);
				allowed.add(spelled(name));
			}
		}
		files = [];
		hidden = [];
		canBeWhole = true;
	}
	for await (const { path, isFile, isHidden } of walk(pi, dir, ".rgignore", report, signal, glob ? globFilter(pi, glob) : undefined)) {
		if (dirname(path) !== folder) {
			yield* closeFolder();
			folder = dirname(path);
		}
		// Git gives such a name in pieces, and the last one may read like another file's: it must never answer with it.
		if (path.includes("\n")) canBeWhole = false;
		if (isHidden) hidden.push(path);
		else if (isFile && /[\uFFFD\n]/.test(path)) report(`${JSON.stringify(path)}: git cannot be asked for this name`);
		else if (isFile) files.push(path);
	}
	yield* closeFolder();
	if (specs.length) yield take();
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
			const report = (error: unknown) => problems.push(error instanceof Error ? error.message : String(error));
			const isFull = () => more || bytes - 1 > pi.DEFAULT_MAX_BYTES;
			for await (const { specs, allowed } of isDir ? fileGroups(pi, dir, params.glob, report, signal) : [{ specs: [`:(literal)${basename(file)}`], allowed: null }]) {
				const child = startGit([
					// The walk has already applied every ignore rule: git must not add its own reading of them.
					"grep", "--no-index", "--no-recurse-submodules", "--no-color", "--no-exclude-standard",
					// `--column` prints a third field for a match and none for a context line: with `-z` nothing else tells them apart.
					// `-a`: git's attributes call many text files binary (lockfiles, snapshots). Real ones are left out below.
					"-a", "-n", "-z", "--column", params.literal ? "-F" : "-P",
					...(params.ignoreCase ? ["-i"] : []),
					...(context ? [`-C${context}`] : []),
					"-e", pattern, "--",
					...specs,
				], dir, signal, NO_REPOSITORY_ENV);
				const errors = new Response(child.stderr).text();
				for await (const raw of linesOf(child.stdout)) {
					if (++read % ENTRIES_PER_TURN === 0) await nextTurn();
					const found = /^([^\0]+)\0(\d+)\0(?:(\d+)\0)?/.exec(raw);
					if (!found) continue;
					const [head, name, number, column] = found;
					// As `rg`: a binary file is left out of a folder, never of a search that names it.
					if (isDir && at.path !== name) {
						const binary = !!allowed?.has(spelled(name)) && (await isBinary(join(dir, name)).catch((error: unknown) => (report(error), true)));
						at = { path: name, binary };
					}
					// A folder handed over whole may hold a hidden file.
					if (allowed && !allowed.has(spelled(name))) continue;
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
				if (isFull()) child.kill();
				const code = await child.exited;
				signal?.throwIfAborted();
				if (isFull()) break;
				const said = (await errors).trim();
				if (code !== 0 && code !== 1) throw new Error(said || `git grep exited with code ${code}`);
				// Git tells of a file it could not read only here, and still ends as if nothing matched.
				if (said) problems.push(said.replace(/\s*\n\s*/g, "; "));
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

/** One file of ignore rules; its patterns are read from `dir`, and without one from wherever the asked path starts. */
interface Rules {
	dir: string;
	rules: Ignore;
	tested: number;
}

/** The rules in force in a folder, outermost first. `rg` and `fd` ask their own file, then `.ignore`, and only then git's. */
interface Scope {
	own: Rules[];
	search: Rules[];
	git: Rules[];
	inRepository: boolean;
}

type OwnRuleFile = ".rgignore" | ".fdignore";

/** The package takes a lone `!` for "hide nothing" and finds nothing for a rule that starts with the folder `/**`, unlike git and `rg`. */
const rulesOf = (dir: string, text: string): Rules[] => (text.trim() ? [{ dir, rules: ignore({ ignorecase: false }).add(text.replace(/^!\/?[ \t\r]*$/gm, "").replace(/^(!?)\/(?=\*\*(?:\/|[ \t\r]*$))/gm, "$1")), tested: 0 }] : []);

/** `.ignore` and its like belong to `rg` and `fd`, which know braces. A line whose braces make no sense stays as it is. */
function withBraces(pi: Pick<PiModule, "Minimatch">, text: string): string {
	return text.split(/\r?\n/).flatMap((line) => {
		if (!line.includes("{") || line.startsWith("#")) return [line];
		const not = line.startsWith("!") ? "!" : "";
		try {
			return braceChoices(pi, line.slice(not.length)).map((each) => not + each);
		} catch (error) {
			log.warn("an ignore rule with braces is read as plain text", { error: String(error) });
			return [line];
		}
	}).join("\n");
}

/** What one file says of a path below its folder. */
function verdict(from: Rules, path: string, isDir: boolean) {
	// The package remembers every path it was asked about: a copy of the rules starts empty.
	if (++from.tested > ENTRIES_PER_TURN) Object.assign(from, { rules: ignore({ ignorecase: false }).add(from.rules), tested: 0 });
	return from.rules.test(`${from.dir ? posix(relative(from.dir, path)) : path}${isDir ? "/" : ""}`);
}

/** Null when there is no such file. One that is there but cannot be read is an error: its folder may hold what it hides. */
async function readRules(file: string, look: typeof stat = lstat): Promise<string | null> {
	const found = await look(file).catch((error: NodeJS.ErrnoException) => {
		if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
		throw error;
	});
	// As git: a link may lead out of the tree, and a pipe would never end.
	if (!found?.isFile()) return null;
	if (found.size > MAX_RULE_FILE_BYTES) throw new Error(`Ignore rules too large to read: ${file}`);
	return readFile(file, "utf8");
}

/** The user's own ignore rules, for every repository. The file may be a link: no repository put it there. */
async function globalRules(dir: string, signal?: AbortSignal): Promise<string> {
	const ask = (from: string) => askGit(["config", "--type=path", "--get", "core.excludesFile"], from, signal);
	let answer = await ask(dir);
	// 1 is "not set". Anything above may be a broken repository, which has no say in this.
	if (answer.code > 1) answer = await ask(parse(dir).root);
	if (answer.code > 1) throw new Error(answer.said.trim() || "git could not read its settings");
	const file = answer.code === 0 ? resolve(dir, answer.out.replace(/\r?\n$/, "")) : join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "git", "ignore");
	return (await readRules(file, stat)) ?? "";
}

/** `info/exclude` of the repository in `dir`, whose `.git` is a file in a worktree or a submodule. Read without git, which refuses some repositories. */
async function excludeRules(dir: string): Promise<string> {
	const link = /^gitdir: (.+?)\r?\n?$/.exec((await readRules(join(dir, SKIPPED_DIR), stat)) ?? "")?.[1];
	const own = resolve(dir, link ?? SKIPPED_DIR);
	const shared = (await readRules(join(own, "commondir"), stat))?.trim();
	return (await readRules(join(shared ? resolve(own, shared) : own, "info", "exclude"), stat)) ?? "";
}

/** The first say wins, from the innermost file out, as in `rg` and `fd`. */
function isIgnored(path: string, isDir: boolean, { own, search, git }: Scope): boolean {
	for (const level of [own, search, git]) {
		for (let at = level.length - 1; at >= 0; at--) {
			const { ignored, unignored } = verdict(level[at], path, isDir);
			if (ignored || unignored) return ignored;
		}
	}
	return false;
}

/** The scope inside `dir`. `names` is what the folder holds; a folder above the search goes without. */
async function enter(pi: PiModule, dir: string, above: Scope, ownFile: OwnRuleFile, everywhere: string, names?: ReadonlySet<string>): Promise<Scope> {
	// We are inside, so a rule that hides the folder itself has been overruled. What it says of single files still counts.
	const readmit = (from: Rules) => {
		const path = posix(relative(from.dir, dir));
		return path && verdict(from, dir, true).ignored ? { ...from, rules: ignore({ ignorecase: false }).add(from.rules).add(`!/${path.replace(/[\\*?[\] ]/g, "\\$&")}/`) } : from;
	};
	const read = async (name: string) => (!names || names.has(name) ? ((await readRules(join(dir, name))) ?? "") : "");
	const isRepository = names ? names.has(SKIPPED_DIR) : await lstat(join(dir, SKIPPED_DIR)).then(() => true, () => false);
	const inRepository = above.inRepository || isRepository;
	return {
		own: [...above.own.map(readmit), ...rulesOf(dir, withBraces(pi, await read(ownFile)))],
		search: [...above.search.map(readmit), ...rulesOf(dir, withBraces(pi, await read(".ignore")))],
		// A repository starts afresh, with none of the outer one's rules.
		git: [
			...(isRepository ? [...rulesOf(dir, everywhere), ...rulesOf(dir, await excludeRules(dir))] : above.git.map(readmit)),
			...(inRepository || names ? rulesOf(dir, await read(".gitignore")) : []),
		],
		inRepository,
	};
}

/** Everything below `root`, folder by folder. What a rule hides is named as hidden and not entered. `report` hears of a folder that had to be left out. */
async function* walk(pi: PiModule, root: string, ownFile: OwnRuleFile, report: (error: unknown) => void, signal?: AbortSignal, keeps: (path: string, isDir: boolean) => boolean = () => true): AsyncGenerator<{ path: string; isDir: boolean; isFile: boolean; isHidden: boolean }> {
	const everywhere = await globalRules(root, signal);
	const outer: string[] = [];
	for (let at = root; at !== dirname(at); at = dirname(at)) outer.unshift(dirname(at));
	let scope: Scope = { own: [], search: [], git: [], inRepository: false };
	for (const dir of outer) scope = await enter(pi, dir, scope, ownFile, everywhere);
	if (!scope.inRepository) scope.git = rulesOf(root, everywhere);

	let checked = 0;
	const open = [{ dir: root, above: scope }];
	for (let next = open.pop(); next; next = open.pop()) {
		signal?.throwIfAborted();
		const { dir, above } = next;
		const inside: typeof open = [];
		let entries: Dirent[];
		let rules: Scope;
		try {
			entries = await readdir(dir, { withFileTypes: true });
			rules = await enter(pi, dir, above, ownFile, everywhere, new Set(entries.map(({ name }) => name)));
		} catch (error) {
			signal?.throwIfAborted();
			// One closed folder inside does not end the search.
			if (dir === root) throw error;
			report(error);
			continue;
		}
		for (const entry of entries) {
			if (++checked % ENTRIES_PER_TURN === 0) {
				await nextTurn();
				signal?.throwIfAborted();
			}
			const full = join(dir, entry.name);
			const isDir = entry.isDirectory();
			const path = posix(relative(root, full));
			if (entry.name === SKIPPED_DIR) continue;
			const isHidden = !keeps(path, isDir) || isIgnored(full, isDir, rules);
			yield { path, isDir, isFile: entry.isFile(), isHidden };
			if (isDir && !isHidden) inside.push({ dir: full, above: rules });
		}
		for (const each of inside.reverse()) open.push(each);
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
	const closed: unknown[] = [];
	for await (const { path, isDir, isHidden } of walk(pi, root, ".fdignore", (error) => closed.push(error), signal)) {
		if (isHidden || !matches(path, searched)) continue;
		found.push(`${path}${isDir ? "/" : ""}`);
		if (found.length >= limit) break;
	}
	if (closed.length && found.length === 0) throw closed[0];
	if (closed.length) log.warn("a file search left out a folder it could not read", { error: String(closed[0]) });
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
