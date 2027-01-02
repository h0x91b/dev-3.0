import type { Project, Task, TaskDiffFile, TaskDiffFileStatus, TaskDiffMode, TaskDiffResponse, TaskDiffSkippedFile, TaskDiffSummary } from "../shared/types";
export { extractRepoName } from "../shared/types";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import {
	basename as basenamePath,
	dirname as dirnamePath,
	isAbsolute,
	relative as relativePath,
	resolve as resolvePath,
	join as joinPath,
	sep as pathSep,
} from "node:path";
import { createLogger } from "./logger";
import { leftOutFoldersNotice } from "../shared/left-out-folders";
import { CloneProgressParser } from "./clone-progress";
import { currentPreparationCancelled, markCurrentPreparationTree, reportCurrentPreparationStage } from "./preparation-runtime";
import { GIT_MISSING_ERROR } from "../shared/types";
import { gitInstalled } from "./git-binary";
import { spawn } from "./spawn";
import { readsStartInThread, StartLostError, startRead } from "./spawn-thread";
import { programCrumb, traceJob } from "./stall-breadcrumbs";
import { DEV3_HOME } from "./paths";
import { listDiffSnapshots, readDiffSnapshot, writeDiffSnapshot } from "./diff-snapshots";
import { projectStorageKey } from "../shared/project-storage-key";
import { startBranchMissingMessage } from "../shared/preparation-failure";
import { allProjectWorktreesRoots, taskDirFor } from "../shared/project-storage";
import { ensureInProjectStorageDirs } from "./in-project-storage";
import { isHalfRemovedWorktree, WorktreeHalfRemovedError } from "./worktree-leftover";
import { runGitHubRead } from "./github-reader";

const log = createLogger("git");
const MAX_INLINE_DIFF_FILE_BYTES = 250_000;
const MAX_BINARY_CHECK_BYTES = 8_192;

// Rename/copy detection at git's default similarity (50%). These flags must be
// passed explicitly and kept identical between the name-status listing
// (listDiffEntries) and the per-file stat listing (getNumstat):
//   - The default must be EXPLICIT because users may disable it globally via
//     `diff.renames=false`; without the flag a rename renders as a full
//     delete + add, making it look like the whole file changed.
//   - The threshold must be git's default (50%), not a stricter value. A high
//     threshold (e.g. 90%) splits a rename-with-edits into separate delete/add
//     entries, again showing the entire file as changed instead of the few
//     lines that actually differ.
const RENAME_DETECTION_ARGS = ["--find-renames", "--find-copies"] as const;

type ParsedNameStatusEntry = {
	status: TaskDiffFileStatus;
	oldPath: string | null;
	newPath: string | null;
	displayPath: string;
};

type TextReadResult =
	| { kind: "text"; content: string; size: number }
	| { kind: "binary"; size: number }
	| { kind: "large"; size: number }
	| { kind: "missing" }
	| { kind: "absent" };

type DiffContentSource =
	| { kind: "ref"; ref: string }
	| { kind: "worktree" };

// Global options that consume the following argv entry (`git -C <path> status`).
const GIT_GLOBAL_OPTIONS_WITH_VALUE = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env"]);

function gitSubcommand(cmd: string[]): string | undefined {
	for (let i = 1; i < cmd.length; i++) {
		const arg = cmd[i];
		if (GIT_GLOBAL_OPTIONS_WITH_VALUE.has(arg)) i++;
		else if (!arg.startsWith("-")) return arg;
	}
	return undefined;
}

/**
 * Exit 1 with empty stderr is a "no", not a failure, for the probes that answer
 * that way: `rev-parse --verify --quiet` (ref absent), `merge-base --is-ancestor`
 * (not an ancestor), `config --get` (key unset) and `merge-tree --write-tree`
 * (conflicts). An unresolvable ref still exits 128 with stderr and is logged.
 */
function isExpectedNo(cmd: string[], code: number | null, stderr: string): boolean {
	if (code !== 1 || stderr.trim()) return false;
	switch (gitSubcommand(cmd)) {
		case "rev-parse": return cmd.includes("--verify") && cmd.includes("--quiet");
		case "merge-base": return cmd.includes("--is-ancestor");
		case "config": return cmd.includes("--get");
		case "merge-tree": return cmd.includes("--write-tree");
		default: return false;
	}
}

/**
 * Every git argv dev3 spawns passes through here. `git status` additionally gets
 * `--no-optional-locks`: otherwise it holds index.lock for its whole scan just to
 * cache refreshed stat data, and a concurrent `git add`/`commit` in the same repo
 * fails. See decisions/2026/10/02/git-status-no-optional-locks.md.
 */
export function withGitDefaults(cmd: string[]): string[] {
	if (cmd[0] !== "git") {
		return cmd;
	}
	const optionalLocks = gitSubcommand(cmd) === "status" ? ["--no-optional-locks"] : [];
	return ["git", ...optionalLocks, "-c", "core.quotepath=false", ...cmd.slice(1)];
}

const PROCESS_CLEANUP_GRACE_MS = 1_000;

/**
 * Read-only probes the pollers fire every few seconds. One that never exits
 * (wedged fsmonitor, stalled filesystem) used to live forever and the next poll
 * stacked another on top (#2153), so these get a timeout even when the caller
 * passes none. See decisions/2026/11/04/git-probe-timeout-and-coalescing.md.
 */
const READ_PROBE_SUBCOMMANDS = new Set(["status", "rev-parse", "symbolic-ref", "rev-list", "merge-base"]);
export const DEFAULT_GIT_PROBE_TIMEOUT_MS = 30_000;
let gitProbeTimeoutMs = DEFAULT_GIT_PROBE_TIMEOUT_MS;

export function _setGitProbeTimeoutForTest(ms: number | null): void {
	gitProbeTimeoutMs = ms ?? DEFAULT_GIT_PROBE_TIMEOUT_MS;
}

function defaultTimeoutFor(cmd: string[]): number | undefined {
	const sub = gitSubcommand(cmd);
	return cmd[0] === "git" && sub && READ_PROBE_SUBCOMMANDS.has(sub) ? gitProbeTimeoutMs : undefined;
}

/** Verbs with no writing form. `symbolic-ref` is not here: with a second argument it moves HEAD. */
const THREAD_READS = new Set(["status", "rev-parse", "rev-list", "merge-base"]);

const onlyReads = (cmd: string[]): boolean => cmd[0] === "git" && THREAD_READS.has(gitSubcommand(cmd) ?? "");

export type GitRunResult = { ok: boolean; stdout: string; stderr: string; timedOut?: true };

// Windows has neither process groups nor negative-pid kill.
const OWN_PROCESS_GROUP = process.platform !== "win32";

/**
 * git runs as its own process-group leader so a timeout reaches what it spawned
 * too (fsmonitor hook, submodule `git status`). TERM first so git can drop its
 * lock files, then KILL whatever of the group is still there.
 */
async function killProcessGroup(proc: { pid?: number; kill: (signal?: number) => void; exited: Promise<unknown> }): Promise<void> {
	const signalGroup = (signal: NodeJS.Signals) => {
		try {
			if (OWN_PROCESS_GROUP && proc.pid) process.kill(-proc.pid, signal);
			else proc.kill(signal === "SIGKILL" ? 9 : undefined);
		} catch {
			// ESRCH: the group is already gone.
		}
	};
	signalGroup("SIGTERM");
	const exited = await settleWithin(proc.exited.then(() => true, () => true), PROCESS_CLEANUP_GRACE_MS, false);
	// Without a group, an exited leader leaves nothing to kill.
	if (OWN_PROCESS_GROUP && proc.pid || !exited) signalGroup("SIGKILL");
}

// Probes still running when dev3 exits would otherwise outlive it; they are
// read-only, so killing them on the way out loses nothing.
const liveProbeGroups = new Set<number>();
let probeExitHookInstalled = false;

function trackProbeGroup(pid: number | undefined): () => void {
	if (!OWN_PROCESS_GROUP || !pid) return () => {};
	if (!probeExitHookInstalled) {
		probeExitHookInstalled = true;
		process.on("exit", () => {
			for (const group of liveProbeGroups) {
				try { process.kill(-group, "SIGKILL"); } catch { /* already gone */ }
			}
		});
	}
	liveProbeGroups.add(pid);
	return () => liveProbeGroups.delete(pid);
}

async function settleWithin<T>(promise: Promise<T>, timeoutMs: number, fallback: T): Promise<T> {
	let timeoutId: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			promise,
			new Promise<T>((resolve) => {
				timeoutId = setTimeout(() => resolve(fallback), timeoutMs);
			}),
		]);
	} finally {
		if (timeoutId) clearTimeout(timeoutId);
	}
}

export async function run(
	cmd: string[],
	cwd: string,
	opts?: { timeoutMs?: number; env?: Record<string, string> },
): Promise<GitRunResult> {
	const finalCmd = withGitDefaults(cmd);
	const timeoutMs = opts?.timeoutMs ?? defaultTimeoutFor(finalCmd);
	// The same "no" as from a git that failed, which every caller handles already.
	if (finalCmd[0] === "git" && !gitInstalled()) return { ok: false, stdout: "", stderr: GIT_MISSING_ERROR };
	log.debug("Executing git command", { cwd, command: finalCmd });
	const how = { cwd, env: opts?.env, detached: OWN_PROCESS_GROUP };
	const read = readsStartInThread() && onlyReads(finalCmd) ? startRead(finalCmd, how) : null;
	const proc = read ?? spawn(finalCmd, { ...how, stdout: "pipe", stderr: "pipe" });
	let over = false;
	let untrackProbe = () => {};
	const began = (pid: number | undefined) => {
		// A cancel kills what git spawned too: a killed `worktree add` alone left its `reset --hard` checking out.
		markCurrentPreparationTree(pid);
		if (!over && defaultTimeoutFor(finalCmd)) untrackProbe = trackProbeGroup(pid);
	};
	if (read) void read.started.then(began);
	else began(proc.pid);
	void traceJob(programCrumb(finalCmd), () => proc.exited).catch(() => {});
	// Start draining stdout/stderr immediately, BEFORE awaiting exit. Otherwise a
	// command whose output exceeds the OS pipe buffer (~64KB) blocks on write with
	// nobody reading — proc.exited never resolves and we deadlock (commands without
	// a timeout would hang forever).
	const stdoutPromise = new Response(proc.stdout).text().catch(() => "");
	const stderrPromise = new Response(proc.stderr).text().catch(() => "");

	let timeoutId: ReturnType<typeof setTimeout> | undefined;
	const outcome = timeoutMs
		? await Promise.race([
			proc.exited.then((code) => ({ code, timedOut: false as const })),
			new Promise<{ code: null; timedOut: true }>((resolve) => {
				timeoutId = setTimeout(() => resolve({ code: null, timedOut: true }), timeoutMs);
			}),
		])
		: { code: await proc.exited, timedOut: false as const };
	if (timeoutId) clearTimeout(timeoutId);
	if (outcome.timedOut) await killProcessGroup(proc);
	over = true;
	untrackProbe();
	// The same as from `spawn` when nothing was started. A lost thread says nothing about the repository, like a timeout.
	const lost = read?.failure instanceof StartLostError;
	if (read?.failure && !lost) throw read.failure;
	// On timeout the killed process closes its pipes, so the readers resolve with
	// whatever partial output arrived; bound the wait just in case.
	const [stdout, stderr] = outcome.timedOut
		? await Promise.all([
			settleWithin(stdoutPromise, PROCESS_CLEANUP_GRACE_MS, ""),
			settleWithin(stderrPromise, PROCESS_CLEANUP_GRACE_MS, ""),
		])
		: await Promise.all([stdoutPromise, stderrPromise]);
	const failure = outcome.timedOut ? `timed out after ${timeoutMs}ms` : lost ? read!.failure!.message : stderr.trim();
	const result = { ok: outcome.code === 0, stdout: stdout.trim(), stderr: failure, ...(outcome.timedOut || lost ? { timedOut: true as const } : {}) };
	if (!result.ok && !isExpectedNo(finalCmd, outcome.code, stderr)) {
		log.warn("Git command failed", {
			command: finalCmd,
			subcommand: gitSubcommand(finalCmd),
			exitCode: outcome.code,
			stderr: result.stderr,
		});
	}
	return result;
}

async function measureGitStep<T>(
	step: string,
	meta: Record<string, unknown>,
	fn: () => Promise<T>,
): Promise<T> {
	const startedAt = performance.now();
	try {
		const result = await fn();
		log.info("Git step finished", {
			step,
			durationMs: Math.round(performance.now() - startedAt),
			...meta,
		});
		return result;
	} catch (err) {
		log.warn("Git step failed", {
			step,
			durationMs: Math.round(performance.now() - startedAt),
			error: String(err),
			...meta,
		});
		throw err;
	}
}

function isProbablyBinary(bytes: Uint8Array): boolean {
	const limit = Math.min(bytes.length, MAX_BINARY_CHECK_BYTES);
	for (let i = 0; i < limit; i++) {
		if (bytes[i] === 0) {
			return true;
		}
	}
	return false;
}

function parseShortStat(text: string): TaskDiffSummary {
	const trimmed = text.trim();
	const filesMatch = trimmed.match(/(\d+)\s+file/);
	const insertionsMatch = trimmed.match(/(\d+)\s+insertion/);
	const deletionsMatch = trimmed.match(/(\d+)\s+deletion/);
	return {
		files: filesMatch ? parseInt(filesMatch[1], 10) : 0,
		insertions: insertionsMatch ? parseInt(insertionsMatch[1], 10) : 0,
		deletions: deletionsMatch ? parseInt(deletionsMatch[1], 10) : 0,
	};
}

function mapNameStatus(code: string): TaskDiffFileStatus {
	switch (code[0]) {
		case "A":
			return "added";
		case "M":
			return "modified";
		case "D":
			return "deleted";
		case "R":
			return "renamed";
		case "C":
			return "copied";
		case "T":
			return "type-changed";
		default:
			return "unknown";
	}
}

function parseNameStatusZ(output: string): ParsedNameStatusEntry[] {
	if (!output) {
		return [];
	}

	const tokens = output.split("\0").filter((token) => token.length > 0);
	const entries: ParsedNameStatusEntry[] = [];

	for (let index = 0; index < tokens.length; index++) {
		const code = tokens[index];
		const status = mapNameStatus(code);
		if (status === "renamed" || status === "copied") {
			const oldPath = tokens[index + 1] ?? null;
			const newPath = tokens[index + 2] ?? null;
			if (oldPath && newPath) {
				entries.push({
					status,
					oldPath,
					newPath,
					displayPath: `${oldPath} -> ${newPath}`,
				});
			}
			index += 2;
			continue;
		}

		const path = tokens[index + 1] ?? null;
		if (!path) {
			continue;
		}

		entries.push({
			status,
			oldPath: status === "added" ? null : path,
			newPath: status === "deleted" ? null : path,
			displayPath: path,
		});
		index += 1;
	}

	return entries;
}

async function listDiffEntries(
	worktreePath: string,
	diffArgs: string[],
): Promise<ParsedNameStatusEntry[]> {
	const result = await run(
		[
			"git",
			"diff",
			"--name-status",
			"-z",
			...RENAME_DETECTION_ARGS,
			"--diff-filter=ACDMRT",
			...diffArgs,
		],
		worktreePath,
	);
	return result.ok ? parseNameStatusZ(result.stdout) : [];
}

async function listUntrackedEntries(worktreePath: string): Promise<ParsedNameStatusEntry[]> {
	const result = await run(
		["git", "ls-files", "--others", "--exclude-standard", "-z"],
		worktreePath,
	);
	if (!result.ok || !result.stdout) {
		return [];
	}

	return result.stdout
		.split("\0")
		.filter((path) => path.length > 0)
		.map((path) => ({
			status: "untracked" as const,
			oldPath: null,
			newPath: path,
			displayPath: path,
		}));
}

async function getDiffShortStat(
	worktreePath: string,
	diffArgs: string[],
): Promise<TaskDiffSummary> {
	const result = await run(
		["git", "diff", "--shortstat", ...RENAME_DETECTION_ARGS, ...diffArgs],
		worktreePath,
	);
	return result.ok && result.stdout ? parseShortStat(result.stdout) : { files: 0, insertions: 0, deletions: 0 };
}

// Runs a git command, feeding `stdin`, and returns raw stdout bytes. Used for
// the cat-file --batch protocol whose output is binary-safe (length-prefixed).
// stdin is a Blob so the test spawn mock (which only forwards Blob stdin) works.
async function runGitStdinBinary(
	cmd: string[],
	cwd: string,
	stdin: string,
): Promise<{ code: number; stdout: Uint8Array }> {
	const finalCmd = withGitDefaults(cmd);
	log.debug("Executing git command with stdin", { cwd, command: finalCmd });
	const proc = spawn(finalCmd, {
		cwd,
		stdin: new Blob([stdin]),
		stdout: "pipe",
		stderr: "pipe",
	});
	const [stdoutBuffer] = await Promise.all([
		new Response(proc.stdout).arrayBuffer(),
		new Response(proc.stderr).text(),
	]);
	return { code: await proc.exited, stdout: new Uint8Array(stdoutBuffer) };
}

type PipeSink = {
	write(chunk: Uint8Array): number;
	flush(): Promise<number> | number;
	end(): void;
};

/**
 * Streams one git process's stdout straight into another git process's stdin,
 * with no shell involved.
 *
 * A `bash -c "git … | git …"` pipeline is unusable on Windows: PATH there
 * resolves `bash` to WSL bash, whose filesystem view mangles the native
 * worktree cwd, so the whole pipeline exits 128. See decision 178.
 *
 * Bytes are copied verbatim (patches are binary-safe) and each chunk is flushed
 * before the next read, so memory stays bounded no matter how large the patch.
 */
export async function runGitPipe(
	producerCmd: string[],
	consumerCmd: string[],
	cwd: string,
	opts?: { prefix?: Uint8Array },
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
	const producerFinal = withGitDefaults(producerCmd);
	const consumerFinal = withGitDefaults(consumerCmd);
	log.debug("Executing git pipeline", { cwd, producer: producerFinal, consumer: consumerFinal });

	let producer: ReturnType<typeof spawn> | undefined;
	let consumer: ReturnType<typeof spawn> | undefined;
	try {
		producer = spawn(producerFinal, { cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
		consumer = spawn(consumerFinal, { cwd, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
	} catch (err) {
		// One side never started — never leave the other running.
		try { producer?.kill(); } catch { /* already gone */ }
		try { consumer?.kill(); } catch { /* already gone */ }
		const stderr = `git pipeline spawn failed: ${String(err)}`;
		log.warn("Git pipeline spawn failed", { producer: producerFinal, consumer: consumerFinal, error: String(err) });
		return { ok: false, stdout: "", stderr };
	}

	// Drain every pipe before awaiting exit, or a >64KB write blocks forever.
	const consumerStdoutPromise = new Response(consumer.stdout as unknown as ReadableStream<Uint8Array>).text().catch(() => "");
	const consumerStderrPromise = new Response(consumer.stderr as unknown as ReadableStream<Uint8Array>).text().catch(() => "");
	const producerStderrPromise = new Response(producer.stderr as unknown as ReadableStream<Uint8Array>).text().catch(() => "");

	const sink = consumer.stdin as unknown as PipeSink;
	const reader = (producer.stdout as unknown as ReadableStream<Uint8Array>).getReader();
	let pipeError: string | null = null;
	try {
		if (opts?.prefix) {
			sink.write(opts.prefix);
			await sink.flush();
		}
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value?.byteLength) continue;
			sink.write(value);
			await sink.flush();
		}
	} catch (err) {
		// Consumer died early (broken pipe) or the producer stream errored.
		pipeError = String(err);
	} finally {
		try { reader.releaseLock(); } catch { /* already released */ }
		try { sink.end(); } catch { /* consumer already gone */ }
		if (pipeError) {
			try { producer.kill(); } catch { /* already gone */ }
		}
	}

	const [producerCode, consumerCode] = await Promise.all([
		producer.exited.catch(() => 1),
		consumer.exited.catch(() => 1),
	]);
	const [stdout, producerStderr, consumerStderr] = await Promise.all([
		consumerStdoutPromise,
		producerStderrPromise,
		consumerStderrPromise,
	]);

	const ok = producerCode === 0 && consumerCode === 0 && !pipeError;
	const stderr = [pipeError, producerStderr.trim(), consumerStderr.trim()].filter(Boolean).join("\n");
	if (!ok) {
		log.warn("Git pipeline failed", {
			producer: producerFinal,
			consumer: consumerFinal,
			producerCode,
			consumerCode,
			stderr,
		});
	}
	return { ok, stdout: stdout.trim(), stderr };
}

const BATCH_HEADER_RE = /^[0-9a-f]{40,64} blob (\d+)$/;

function indexOfNewline(bytes: Uint8Array, from: number): number {
	for (let i = from; i < bytes.length; i++) {
		if (bytes[i] === 0x0a) {
			return i;
		}
	}
	return -1;
}

// Reads many blobs at a single ref in two git invocations (cat-file
// --batch-check for sizes, then --batch for the content of under-limit blobs),
// instead of two processes per file (cat-file -s + git show). Returns a map
// keyed by the input file path.
async function readRefBlobsBatch(
	worktreePath: string,
	ref: string,
	paths: string[],
): Promise<Map<string, TextReadResult>> {
	const out = new Map<string, TextReadResult>();
	const unique = [...new Set(paths)];
	if (unique.length === 0) {
		return out;
	}

	// Phase 1: sizes + existence, without reading content.
	const checkInput = unique.map((p) => `${ref}:${p}\n`).join("");
	const check = await runGitStdinBinary(["git", "cat-file", "--batch-check"], worktreePath, checkInput);
	const checkLines = new TextDecoder().decode(check.stdout).split("\n");
	const underLimit: string[] = [];
	for (let i = 0; i < unique.length; i++) {
		const path = unique[i];
		const match = (checkLines[i] ?? "").match(BATCH_HEADER_RE);
		if (!match) {
			out.set(path, { kind: "missing" });
			continue;
		}
		const size = parseInt(match[1], 10);
		if (size > MAX_INLINE_DIFF_FILE_BYTES) {
			out.set(path, { kind: "large", size });
		} else {
			underLimit.push(path);
		}
	}
	if (underLimit.length === 0) {
		return out;
	}

	// Phase 2: content for under-limit blobs. --batch output is length-prefixed
	// ("<oid> blob <size>\n" + <size> bytes + "\n"), so we parse it positionally
	// and binary-safely against the input order.
	const batchInput = underLimit.map((p) => `${ref}:${p}\n`).join("");
	const batch = await runGitStdinBinary(["git", "cat-file", "--batch"], worktreePath, batchInput);
	const bytes = batch.stdout;
	let cursor = 0;
	for (const path of underLimit) {
		const nl = indexOfNewline(bytes, cursor);
		if (nl < 0) {
			out.set(path, { kind: "missing" });
			continue;
		}
		const header = new TextDecoder().decode(bytes.subarray(cursor, nl));
		const match = header.match(BATCH_HEADER_RE);
		if (!match) {
			// Missing object: "<input> missing" line, no content block follows.
			out.set(path, { kind: "missing" });
			cursor = nl + 1;
			continue;
		}
		const size = parseInt(match[1], 10);
		const start = nl + 1;
		const content = bytes.subarray(start, start + size);
		cursor = start + size + 1; // skip the trailing newline after content
		if (isProbablyBinary(content)) {
			out.set(path, { kind: "binary", size });
		} else {
			out.set(path, { kind: "text", content: new TextDecoder().decode(content), size });
		}
	}
	return out;
}

async function readWorktreeTextFile(
	worktreePath: string,
	filePath: string,
): Promise<TextReadResult> {
	try {
		const file = Bun.file(`${worktreePath}/${filePath}`);
		const fileSize = file.size;
		if (fileSize > MAX_INLINE_DIFF_FILE_BYTES) {
			return { kind: "large", size: fileSize };
		}
		// Decoded only when it is text: see countUncommittedChanges.
		const bytes = await readFile(`${worktreePath}/${filePath}`);
		if (bytes.includes(0)) {
			return { kind: "binary", size: bytes.length };
		}
		const content = bytes.toString("utf-8");
		const textSize = Buffer.byteLength(content, "utf-8");
		if (textSize > MAX_INLINE_DIFF_FILE_BYTES) {
			return { kind: "large", size: textSize };
		}
		return { kind: "text", content, size: textSize };
	} catch {
		return { kind: "missing" };
	}
}

function readSize(result: TextReadResult): number | null {
	switch (result.kind) {
		case "text":
		case "binary":
		case "large":
			return result.size;
		case "absent":
		case "missing":
			return null;
	}
}

function readTextContent(result: TextReadResult): string {
	return result.kind === "text" ? result.content : "";
}

function countLines(content: string): number {
	if (content === "") {
		return 0;
	}
	const normalized = content.endsWith("\n") ? content.slice(0, -1) : content;
	return normalized.split("\n").length;
}

type DiffStat = { insertions: number; deletions: number };

// Per-file added/removed line counts for the whole diff in one `git diff
// --numstat -z` call. Keyed by the file's new path (or old path for deletes),
// which matches how name-status entries are keyed. Renames use the -z layout
// "add\tdel\t\0<old>\0<new>"; binary files report "-\t-".
async function getNumstat(
	worktreePath: string,
	diffArgs: string[],
): Promise<Map<string, DiffStat>> {
	const stats = new Map<string, DiffStat>();
	const result = await run(
		[
			"git",
			"diff",
			"--numstat",
			"-z",
			...RENAME_DETECTION_ARGS,
			"--diff-filter=ACDMRT",
			...diffArgs,
		],
		worktreePath,
	);
	if (!result.ok || !result.stdout) {
		return stats;
	}

	const tokens = result.stdout.split("\0");
	let i = 0;
	while (i < tokens.length) {
		const token = tokens[i];
		if (!token) {
			i += 1;
			continue;
		}
		const parts = token.split("\t");
		if (parts.length < 3) {
			i += 1;
			continue;
		}
		const insertions = parts[0] === "-" ? 0 : parseInt(parts[0], 10) || 0;
		const deletions = parts[1] === "-" ? 0 : parseInt(parts[1], 10) || 0;
		const path = parts.slice(2).join("\t");
		if (path === "") {
			// Rename/copy: empty path field, the following two tokens are old/new.
			const newPath = tokens[i + 2];
			if (newPath) {
				stats.set(newPath, { insertions, deletions });
			}
			i += 3;
		} else {
			stats.set(path, { insertions, deletions });
			i += 1;
		}
	}
	return stats;
}

async function mapWithConcurrency<T, R>(
	items: T[],
	limit: number,
	fn: (item: T) => Promise<R>,
): Promise<R[]> {
	const results = new Array<R>(items.length);
	let next = 0;
	const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
		while (true) {
			const index = next++;
			if (index >= items.length) {
				return;
			}
			results[index] = await fn(items[index]);
		}
	});
	await Promise.all(workers);
	return results;
}

const WORKTREE_READ_CONCURRENCY = 24;

// Resolves the content of every entry's two sides with a constant number of git
// processes: ref sides are batched through cat-file (one pair of processes per
// distinct ref), worktree sides are read from disk concurrently. Hunks are no
// longer computed here — the renderer derives them from old/new content via
// @git-diff-view's generateDiffFile, saving one `git diff` process per file.
async function buildTaskDiffFiles(
	worktreePath: string,
	entries: ParsedNameStatusEntry[],
	oldSource: DiffContentSource,
	newSource: DiffContentSource,
	stats: Map<string, DiffStat>,
): Promise<Pick<TaskDiffResponse, "files" | "skippedFiles">> {
	const files: TaskDiffFile[] = [];
	const skippedFiles: TaskDiffSkippedFile[] = [];

	const refReads = new Map<string, Map<string, TextReadResult>>();
	async function batchRef(ref: string, paths: (string | null)[]): Promise<void> {
		if (refReads.has(ref)) {
			return;
		}
		const wanted = paths.filter((p): p is string => p !== null);
		refReads.set(ref, await readRefBlobsBatch(worktreePath, ref, wanted));
	}

	if (oldSource.kind === "ref") {
		await batchRef(oldSource.ref, entries.map((e) => e.oldPath));
	}
	if (newSource.kind === "ref") {
		await batchRef(newSource.ref, entries.map((e) => e.newPath));
	}

	const worktreeReads = new Map<string, TextReadResult>();
	if (oldSource.kind === "worktree" || newSource.kind === "worktree") {
		const wtPaths = new Set<string>();
		for (const entry of entries) {
			if (oldSource.kind === "worktree" && entry.oldPath) wtPaths.add(entry.oldPath);
			if (newSource.kind === "worktree" && entry.newPath) wtPaths.add(entry.newPath);
		}
		const unique = [...wtPaths];
		const read = await mapWithConcurrency(unique, WORKTREE_READ_CONCURRENCY, (p) =>
			readWorktreeTextFile(worktreePath, p),
		);
		unique.forEach((p, idx) => worktreeReads.set(p, read[idx]));
	}

	function resolve(source: DiffContentSource, filePath: string | null): TextReadResult {
		if (!filePath) {
			return { kind: "absent" };
		}
		if (source.kind === "ref") {
			return refReads.get(source.ref)?.get(filePath) ?? { kind: "missing" };
		}
		return worktreeReads.get(filePath) ?? { kind: "missing" };
	}

	for (const entry of entries) {
		const oldContent = resolve(oldSource, entry.oldPath);
		const newContent = resolve(newSource, entry.newPath);

		const isBinary = oldContent.kind === "binary" || newContent.kind === "binary";
		const isLarge = oldContent.kind === "large" || newContent.kind === "large";

		if (isBinary || isLarge) {
			skippedFiles.push({
				id: entry.oldPath ?? entry.newPath ?? entry.displayPath,
				status: entry.status,
				reason: isBinary ? "binary" : "too-large",
				displayPath: entry.displayPath,
				oldPath: entry.oldPath,
				newPath: entry.newPath,
				oldSize: readSize(oldContent),
				newSize: readSize(newContent),
			});
			continue;
		}

		const newText = readTextContent(newContent);
		const statKey = entry.newPath ?? entry.oldPath ?? entry.displayPath;
		// Untracked files are absent from `git diff` numstat — every line is new.
		const stat = stats.get(statKey)
			?? (entry.status === "untracked"
				? { insertions: countLines(newText), deletions: 0 }
				: { insertions: 0, deletions: 0 });

		files.push({
			id: entry.oldPath ?? entry.newPath ?? entry.displayPath,
			status: entry.status,
			displayPath: entry.displayPath,
			oldPath: entry.oldPath,
			newPath: entry.newPath,
			oldContent: readTextContent(oldContent),
			newContent: newText,
			hunks: null,
			insertions: stat.insertions,
			deletions: stat.deletions,
		});
	}

	return { files, skippedFiles };
}

// Validates that a string is a safe git ref (SHA, branch name, origin/xxx).
// Rejects shell metacharacters to prevent injection when used in bash -c.
const GIT_REF_RE = /^[a-zA-Z0-9_\/.@{}\-^~]+$/;
function assertSafeRef(value: string, label: string): void {
	if (!GIT_REF_RE.test(value)) {
		throw new Error(`Unsafe git ref (${label}): ${value}`);
	}
}

export async function isGitRepo(path: string): Promise<boolean> {
	log.info("Checking if git repo", { path });
	const result = await run(
		["git", "rev-parse", "--is-inside-work-tree"],
		path,
	);
	const isRepo = result.ok && result.stdout === "true";
	log.info(`isGitRepo=${isRepo}`, { path });
	return isRepo;
}

/** Top level of the repository containing `path`, or null when it is not inside one. */
export async function getRepoTopLevel(path: string): Promise<string | null> {
	if (!existsSync(path)) return null;
	const result = await run(["git", "rev-parse", "--show-toplevel"], path);
	return result.ok && result.stdout ? result.stdout : null;
}

/** `local` reads only what the repo already has: no `remote set-head`, so no network and no write into it. */
export async function getDefaultBranch(path: string, opts: { local?: boolean } = {}): Promise<string> {
	log.info("Detecting default branch", { path });

	// Strategy 1: symbolic-ref (works after clone when origin/HEAD is set)
	const result = await run(
		["git", "symbolic-ref", "refs/remotes/origin/HEAD"],
		path,
	);
	if (result.ok) {
		const branch = result.stdout.replace("refs/remotes/origin/", "");
		log.info(`Default branch: ${branch}`, { path });
		return branch;
	}

	// Strategy 2: auto-set origin/HEAD from the remote (requires network)
	const setHead = opts.local ? null : await run(
		["git", "remote", "set-head", "origin", "--auto"],
		path,
	);
	if (setHead?.ok) {
		const retry = await run(
			["git", "symbolic-ref", "refs/remotes/origin/HEAD"],
			path,
		);
		if (retry.ok) {
			const branch = retry.stdout.replace("refs/remotes/origin/", "");
			log.info(`Default branch (auto-detected): ${branch}`, { path });
			return branch;
		}
	}

	// Strategy 3: check remote tracking branches
	const remoteBranches = await run(
		["git", "branch", "-r", "--format=%(refname:short)"],
		path,
	);
	if (remoteBranches.ok && remoteBranches.stdout) {
		const branches = remoteBranches.stdout.split("\n").map((b) => b.trim());
		if (branches.includes("origin/main")) {
			log.info("Default branch (remote fallback): main", { path });
			return "main";
		}
		if (branches.includes("origin/master")) {
			log.info("Default branch (remote fallback): master", { path });
			return "master";
		}
	}

	// Strategy 4: check local branches
	const mainCheck = await run(
		["git", "rev-parse", "--verify", "--quiet", "main"],
		path,
	);
	if (mainCheck.ok) {
		log.info("Default branch (local fallback): main", { path });
		return "main";
	}

	const masterCheck = await run(
		["git", "rev-parse", "--verify", "--quiet", "master"],
		path,
	);
	if (masterCheck.ok) {
		log.info("Default branch (local fallback): master", { path });
		return "master";
	}

	// Strategy 5: use whatever local branch exists
	const localBranches = await run(
		["git", "branch", "--format=%(refname:short)"],
		path,
	);
	if (localBranches.ok && localBranches.stdout.trim()) {
		const first = localBranches.stdout.trim().split("\n")[0].trim();
		if (first) {
			log.info(`Default branch (first local branch): ${first}`, { path });
			return first;
		}
	}

	// No branches at all (empty repo with no commits)
	log.warn("No branches found in repository", { path });
	throw new Error("No branches found in repository. Make at least one commit before adding the project.");
}

export function shortId(taskId: string): string {
	return taskId.slice(0, 8);
}

/**
 * Directory name for this project's data and worktrees.
 *
 * POSIX output is the frozen `/a/b/c` → `a-b-c` mapping; Windows gets a
 * sanitised key because a drive-qualified path is not a legal directory name.
 * The formula itself lives in `shared/project-storage-key.ts` so the CLI and
 * the conversation index cannot drift from it.
 */
export function projectSlug(projectPath: string): string {
	return projectStorageKey(projectPath);
}

/** `…/<shortId>` holding `worktree/` and `logs/`, in home or the project folder — see `taskDirFor`. */
export function taskDir(project: Project, task: Task): string {
	return taskDirFor(DEV3_HOME, project, task);
}

/**
 * Managed working dir for a task in a virtual ("Operations") project. Nests
 * directly under the project's synthetic `path` (`~/.dev3.0/ops/<slug>`), so it
 * does NOT re-apply projectSlug (that would double-munge). Used as the agent +
 * shell cwd when the operation has no user-chosen fixed folder.
 */
export function virtualWorkDir(project: Project, task: Task): string {
	return `${project.path}/${shortId(task.id)}/work`;
}

function worktreePath(project: Project, task: Task): string {
	return `${taskDir(project, task)}/worktree`;
}

type WorktreeRegistration = {
	path: string;
	lockedReason: string | null;
	/** `refs/heads/<name>` the worktree has checked out; null when detached or unknown. */
	branch: string | null;
};

function parseWorktreeRegistrations(output: string): WorktreeRegistration[] {
	const registrations: WorktreeRegistration[] = [];
	let current: WorktreeRegistration | null = null;
	for (const field of output.split("\0")) {
		if (!field) {
			if (current) registrations.push(current);
			current = null;
			continue;
		}
		const separator = field.indexOf(" ");
		const name = separator < 0 ? field : field.slice(0, separator);
		const value = separator < 0 ? "" : field.slice(separator + 1);
		if (name === "worktree") {
			if (current) registrations.push(current);
			current = { path: value, lockedReason: null, branch: null };
		} else if (name === "locked" && current) {
			current.lockedReason = value || "locked";
		} else if (name === "branch" && current) {
			current.branch = value;
		}
	}
	if (current) registrations.push(current);
	return registrations;
}

async function listWorktreeRegistrations(projectPath: string): Promise<WorktreeRegistration[]> {
	const result = await run(["git", "worktree", "list", "--porcelain", "-z"], projectPath);
	return result.ok ? parseWorktreeRegistrations(result.stdout) : [];
}

/**
 * Git's lock reason on an open task's worktree. Git prints it to whoever runs
 * `git worktree remove` on it, so it speaks to that person or agent.
 * See decisions/2026/12/10/lock-open-task-worktrees.md.
 */
export const TASK_WORKTREE_LOCK_REASON =
	"dev3: this worktree belongs to an open dev3 task. Do not remove it by hand; dev3 removes it when the task is completed or cancelled.";

function isTaskWorktreeLock(reason: string | null | undefined): boolean {
	return !!reason && reason.startsWith("dev3:");
}

async function findWorktreeRegistration(projectPath: string, path: string): Promise<WorktreeRegistration | undefined> {
	const target = canonicalWorktreePath(path);
	return (await listWorktreeRegistrations(projectPath)).find((candidate) => canonicalWorktreePath(candidate.path) === target);
}

/** Git's own lock reason while `git worktree add` runs; only that process lifts it, once the checkout is written. */
const GIT_ADD_LOCK_REASON = "initializing";

/**
 * Lock an open task's worktree so a stray `git worktree remove --force` or
 * `git worktree prune` — typically an agent in another task cleaning up after
 * `gh pr merge --delete-branch` — cannot take it. Best effort: never throws.
 */
export async function lockTaskWorktree(project: Project, wtPath: string): Promise<boolean> {
	if (!isManagedTaskWorktreePath(project, wtPath) || !existsSync(wtPath)) return false;
	try {
		const registration = await findWorktreeRegistration(project.path, wtPath);
		if (!registration) return false;
		if (registration.lockedReason) return isTaskWorktreeLock(registration.lockedReason);
		const result = await run(["git", "worktree", "lock", "--reason", TASK_WORKTREE_LOCK_REASON, wtPath], project.path);
		if (!result.ok) log.warn("Could not lock task worktree", { wtPath, stderr: result.stderr });
		return result.ok;
	} catch (err) {
		log.warn("Could not lock task worktree", { wtPath, error: String(err) });
		return false;
	}
}

function canonicalWorktreePath(candidate: string): string {
	let existingAncestor = resolvePath(candidate);
	const missingSegments: string[] = [];
	while (!existsSync(existingAncestor)) {
		const parent = dirnamePath(existingAncestor);
		if (parent === existingAncestor) return resolvePath(candidate);
		missingSegments.unshift(basenamePath(existingAncestor));
		existingAncestor = parent;
	}
	try {
		return resolvePath(realpathSync(existingAncestor), ...missingSegments);
	} catch {
		return resolvePath(candidate);
	}
}

function isManagedTaskWorktreePath(project: Project, candidate: string): boolean {
	const target = canonicalWorktreePath(candidate);
	return allProjectWorktreesRoots(DEV3_HOME, project.path).some((root) =>
		/^[0-9a-f]{8}[\\/]worktree$/i.test(relativePath(canonicalWorktreePath(root), target)),
	);
}

export async function recoverStaleInitializingWorktrees(
	project: Project,
	activePaths: ReadonlySet<string>,
): Promise<string[]> {
	const protectedPaths = new Set([...activePaths].map(canonicalWorktreePath));
	const recovered: string[] = [];
	for (const registration of await listWorktreeRegistrations(project.path)) {
		if (registration.lockedReason !== GIT_ADD_LOCK_REASON) continue;
		if (protectedPaths.has(canonicalWorktreePath(registration.path))) continue;
		if (!isManagedTaskWorktreePath(project, registration.path)) continue;
		const result = await run(
			["git", "worktree", "remove", "--force", "--force", registration.path],
			project.path,
		);
		if (result.ok) {
			recovered.push(registration.path);
			log.warn("Recovered stale initializing worktree", { path: registration.path });
		} else {
			log.warn("Failed to recover stale initializing worktree", {
				path: registration.path,
				error: result.stderr,
			});
		}
	}
	return recovered;
}

function branchName(task: Task): string {
	return `dev3/task-${shortId(task.id)}`;
}

async function localBranchExists(projectPath: string, branch: string): Promise<boolean> {
	return (await run(["git", "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], projectPath)).ok;
}

/**
 * `createWorktree` found a leftover from an earlier run of this task that it
 * cannot reclaim without losing work — or cannot prove it would not. Nothing was
 * touched. The preparation-failure path must not clean up after it either
 * (`preserveWorkspace` on the failure event), or it would delete what this
 * refusal protected.
 */
export class WorkspaceReclaimRefusedError extends Error {
	constructor(
		readonly kind: "dirty-dir" | "unknown-dir" | "unique-commits" | "inspect-failed" | "tip-changed" | "no-fresh-branch" | "base-missing" | "base-unverified" | "base-diverged" | "live-session",
		/** `notAdopted`: why dev3 could not take the folder back as this task's own checkout. */
		readonly detail: { path?: string; branch?: string; sha?: string; commits?: number | null; notAdopted?: string },
	) {
		const where = [detail.branch && `branch ${detail.branch}${detail.sha ? ` (tip ${detail.sha})` : ""}`, detail.path && `folder ${detail.path}`]
			.filter(Boolean).join(" and ");
		const why = {
			"dirty-dir": "has uncommitted or untracked files",
			"unknown-dir": "is not a git worktree dev3 can inspect, and it is not empty",
			"unique-commits": `holds ${detail.commits ?? "an unknown number of"} commit(s) found on no other branch, remote or tag`,
			"inspect-failed": "could not be checked, so it is treated as holding work",
			"tip-changed": "moved while it was being checked",
			"no-fresh-branch": "left no free, valid name for a fresh variant branch",
			"base-missing": "cannot be found any more, so there is nothing fresh to start from",
			"base-unverified": "could not be refreshed from its remote, so its current tip is unknown",
			"base-diverged": "differs between this machine and its remote",
			"live-session": "still has its terminal session running",
		}[kind];
		const notAdopted = detail.notAdopted ? ` dev3 did not take it back as this task's own checkout: ${detail.notAdopted}.` : "";
		super(
			kind === "live-session"
				? `This task ${why}, so dev3 did not start a second agent in its kept folder ${detail.path}. Nothing was started, stopped or deleted. `
					+ "Open the task and finish in that session, or close the session, then start the task again."
			: kind === "base-missing"
				? `The branch this variant starts from (${detail.branch}) ${why}. Nothing was started or deleted. Start the task from a branch that exists.`
				: kind === "base-unverified"
					? `The branch this variant starts from (${detail.branch}) ${why}. Nothing was started or deleted. Check the network or the remote and start the task again.`
				: kind === "base-diverged"
					? `The branch this variant starts from (${detail.branch}) ${why} (${detail.sha}). Nothing was started or deleted: dev3 will not pick one side for you. Reconcile them (pull or push), then start the task again.`
				: kind === "no-fresh-branch"
					? `Every candidate name for a fresh variant branch (${detail.branch}) is taken or invalid, so nothing was started or deleted. `
						+ "Earlier variant branches of this task are kept on purpose; review them and delete the ones you no longer need (git branch -D <name>), then start again."
					: `This task still has ${where} from an earlier run, which ${why}.${notAdopted} Nothing was started or deleted. `
						+ "Keep what you need (commit it, or rename the branch with git branch -m), remove the leftover, then start the task again.",
		);
		this.name = "WorkspaceReclaimRefusedError";
	}
}

/** A fresh variant run took a new name because earlier variant branches were still there. */
export interface VariantBranchesKept {
	kept: string[];
	created: string;
	baseRef: string;
	baseSha: string;
	/** true: verified against its remote just now; null: a local branch with no remote counterpart. */
	fetched: boolean | null;
}

/** Commits reachable from `tip` and from no branch (except `excludeBranch`), remote or tag; null when git cannot say. */
export async function commitsReachableOnlyFrom(projectPath: string, tip: string, excludeBranch?: string): Promise<number | null> {
	// `--exclude` must precede the `--branches` it narrows, and takes the name without `refs/heads/`.
	const args = ["git", "rev-list", "--count", tip, "--not", ...(excludeBranch ? [`--exclude=${excludeBranch}`] : []), "--branches", "--remotes", "--tags"];
	const only = await run(args, projectPath);
	const counted = only.ok ? Number.parseInt(only.stdout.trim(), 10) : Number.NaN;
	return Number.isFinite(counted) ? counted : null;
}

/**
 * Read-only preflight before a task folder is destroyed (the stale-folder reclaim,
 * and the preparation-failure cleanup): allowed only when git shows no dirty or
 * untracked file and no commit its HEAD alone reaches (a checkout git never
 * finished is judged by untracked files alone). Ignored files are NOT
 * checked (decisions/2026/09/27/todo-reset-is-a-consented-teardown.md). Anything
 * it cannot establish is refused.
 */
export async function assertWorkspaceReclaimable(wtPath: string): Promise<void> {
	let entries: string[];
	try {
		if (!statSync(wtPath).isDirectory()) throw new WorkspaceReclaimRefusedError("unknown-dir", { path: wtPath });
		entries = readdirSync(wtPath);
	} catch (err) {
		if (err instanceof WorkspaceReclaimRefusedError) throw err;
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
		throw new WorkspaceReclaimRefusedError("inspect-failed", { path: wtPath });
	}
	if (entries.length === 0) return;
	try {
		lstatSync(`${wtPath}/.git`);
	} catch {
		throw new WorkspaceReclaimRefusedError("unknown-dir", { path: wtPath });
	}
	const adminDir = linkedWorktreeAdminDir(wtPath);
	if (adminDir && isUnfinishedCheckout(adminDir)) {
		// No HEAD: killed before the checkout began, so no commit can be reachable from here alone.
		if (!await assertUnfinishedCheckoutHoldsNoWork(wtPath, adminDir)) return;
	} else {
		const status = await run(["git", "-C", wtPath, "status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"], wtPath);
		if (!status.ok) throw new WorkspaceReclaimRefusedError("inspect-failed", { path: wtPath });
		if (status.stdout.trim()) throw new WorkspaceReclaimRefusedError("dirty-dir", { path: wtPath });
	}
	const head = await run(["git", "-C", wtPath, "rev-parse", "--verify", "--quiet", "HEAD^{commit}"], wtPath);
	if (!head.ok || !head.stdout.trim()) throw new WorkspaceReclaimRefusedError("inspect-failed", { path: wtPath });
	const onlyHere = await commitsReachableOnlyFrom(wtPath, head.stdout.trim());
	if (onlyHere === null) throw new WorkspaceReclaimRefusedError("inspect-failed", { path: wtPath });
	if (onlyHere > 0) throw new WorkspaceReclaimRefusedError("unique-commits", { path: wtPath, sha: head.stdout.trim(), commits: onlyHere });
}

/** The admin dir a linked worktree's `.git` file names, read directly: git itself refuses a worktree whose HEAD is not written yet. */
function linkedWorktreeAdminDir(wtPath: string): string | null {
	try {
		const link = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(joinPath(wtPath, ".git"), "utf8"));
		return link ? resolvePath(wtPath, link[1]) : null;
	} catch {
		return null;
	}
}

/**
 * A `git worktree add` killed mid-checkout: git's `initializing` lock is still on
 * it and no index was ever written (git writes it only once every file is out).
 * Plain `git status` reads such a tree as every file deleted and re-added.
 * See decisions/2026/12/12/reclaim-unfinished-worktree-checkout.md.
 */
function isUnfinishedCheckout(adminDir: string): boolean {
	try {
		if (readFileSync(joinPath(adminDir, "locked"), "utf8").trim() !== GIT_ADD_LOCK_REASON) return false;
	} catch {
		return false;
	}
	return !existsSync(joinPath(adminDir, "index"));
}

/**
 * The checkout writes only paths HEAD has, and a killed one leaves some of them
 * missing or cut short — none of that is work. Anything else is refused: a file
 * at a path HEAD lacks, anything inside a submodule path (the checkout never
 * fills one), and, before HEAD exists, anything at all beside `.git`.
 * Returns whether HEAD could be read.
 */
async function assertUnfinishedCheckoutHoldsNoWork(wtPath: string, adminDir: string): Promise<boolean> {
	const refuse = () => new WorkspaceReclaimRefusedError("dirty-dir", { path: wtPath });
	const scratch = await mkdtemp(joinPath(tmpdir(), "dev3-reclaim-"));
	try {
		const env = { GIT_INDEX_FILE: joinPath(scratch, "index") };
		const headIndex = existsSync(joinPath(adminDir, "HEAD"))
			? await run(["git", "-C", wtPath, "read-tree", "HEAD"], wtPath, { env })
			: null;
		if (!headIndex?.ok) {
			if (readdirSync(wtPath).some((name) => name !== ".git")) throw refuse();
			return false;
		}
		const foreign = await run(["git", "-C", wtPath, "ls-files", "--others", "--exclude-standard", "-z"], wtPath, { env });
		if (!foreign.ok) throw new WorkspaceReclaimRefusedError("inspect-failed", { path: wtPath });
		if (foreign.stdout.replaceAll("\0", "").trim()) throw refuse();
		const staged = await run(["git", "-C", wtPath, "ls-files", "--stage", "-z"], wtPath, { env });
		if (!staged.ok) throw new WorkspaceReclaimRefusedError("inspect-failed", { path: wtPath });
		for (const entry of staged.stdout.split("\0")) {
			if (!entry.startsWith("160000 ")) continue;
			const submodule = joinPath(wtPath, entry.slice(entry.indexOf("\t") + 1));
			if (!existsSync(submodule)) continue;
			if (!statSync(submodule).isDirectory() || readdirSync(submodule).length > 0) throw refuse();
		}
		return true;
	} finally {
		await rm(scratch, { recursive: true, force: true });
	}
}

/**
 * Free the task's own worktree directory before `git worktree add`. The path is
 * derived from task.id, so dev3 owns it: a leftover means a prior failed cleanup
 * or a re-run after the task was moved back to To Do. Stderr-driven retries do
 * not work here — a failed add still creates the directory as a side effect.
 */
export async function reclaimStaleWorktreeDir(repo: string, wtPath: string): Promise<void> {
	// A killed `worktree add` leaves git's lock behind, and so does an open task's own lock once its
	// folder is gone; git refuses to add over a locked path either way.
	const lockedReason = (await findWorktreeRegistration(repo, wtPath))?.lockedReason;
	const reclaimableLock = lockedReason === GIT_ADD_LOCK_REASON || isTaskWorktreeLock(lockedReason);
	if (reclaimableLock) await run(["git", "worktree", "unlock", wtPath], repo);
	if (!existsSync(wtPath)) {
		if (reclaimableLock) await run(["git", "worktree", "prune"], repo);
		return;
	}
	log.warn("Reclaiming leftover worktree directory", { wtPath, projectPath: repo });
	await run(["git", "worktree", "remove", "--force", wtPath], repo);
	if (existsSync(wtPath)) {
		// Async on purpose: a leftover monorepo tree takes seconds, and the sync form
		// froze every RPC for all of them (decisions/2026/10/01/clonefile-off-the-host-thread.md).
		await rm(wtPath, { recursive: true, force: true });
	}
	await run(["git", "worktree", "prune"], repo);
}

interface GitLockRetryPolicy {
	attempts: number;
	baseDelayMs: number;
	maxDelayMs: number;
	budgetMs: number;
}

const DEFAULT_WORKTREE_ADD_RETRY: GitLockRetryPolicy = {
	attempts: 8,
	baseDelayMs: 150,
	maxDelayMs: 2_000,
	budgetMs: 12_000,
};

let worktreeAddRetry = DEFAULT_WORKTREE_ADD_RETRY;

/** Tests shrink the delays so an exhausted retry does not cost seconds of wall-clock. */
export function _setWorktreeAddRetryPolicy(policy?: Partial<GitLockRetryPolicy>): void {
	worktreeAddRetry = { ...DEFAULT_WORKTREE_ADD_RETRY, ...policy };
}

/**
 * Exponential ceiling with "equal jitter": half fixed, half random. Launches that
 * collided once must not wake up on the same millisecond and collide again.
 */
export function gitLockRetryDelayMs(
	retry: number,
	policy: Pick<GitLockRetryPolicy, "baseDelayMs" | "maxDelayMs">,
	random: () => number = Math.random,
): number {
	const ceiling = Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** retry);
	return Math.round(ceiling / 2 + random() * (ceiling / 2));
}

/** Lock files git creates per-operation: another git process holds one right now. */
function isGitLockContention(stderr: string): boolean {
	return /could not lock config file/i.test(stderr)
		|| (/\.lock/.test(stderr) && /File exists/i.test(stderr));
}

/**
 * Every git command that lists worktrees dies while a sibling `worktree add` has
 * created `.git/worktrees/<name>/commondir` but not yet written it. The errno
 * text varies by platform ("Undefined error", "Result too large").
 */
function isSiblingWorktreeInitRace(stderr: string): boolean {
	return /failed to read \S*worktrees[\\/][^\\/\s]+[\\/]commondir/i.test(stderr);
}

export function isTransientWorktreeAddFailure(stderr: string): boolean {
	return isGitLockContention(stderr) || isSiblingWorktreeInitRace(stderr);
}

/** One git command that may lose the race for a lock file and changes nothing when it does. */
async function runWithLockRetry(cmd: string[], cwd: string): Promise<GitRunResult> {
	let result = await run(cmd, cwd);
	for (let attempt = 1; !result.ok && isTransientWorktreeAddFailure(result.stderr) && attempt < worktreeAddRetry.attempts; attempt++) {
		await new Promise((resolve) => setTimeout(resolve, gitLockRetryDelayMs(attempt - 1, worktreeAddRetry)));
		result = await run(cmd, cwd);
	}
	return result;
}

/** About half the time on 479,000 files, and the computer stays usable (decisions/2026/12/29/four-checkout-workers.md). */
const PARALLEL_CHECKOUT = ["-c", "checkout.workers=4"];

/** Options that make one git command write files in parallel; none when the user chose `checkout.workers` themselves. */
async function checkoutWorkers(repo: string): Promise<string[]> {
	return (await run(["git", "config", "--get", "checkout.workers"], repo)).ok ? [] : PARALLEL_CHECKOUT;
}

/** Not after a cancel, on a full disk, or when git refused before it wrote a file: one process would fail the same way. */
function workersMayHaveFailed(result: GitRunResult, workers: string[]): boolean {
	return !result.ok && workers.length > 0 && !currentPreparationCancelled()
		&& !isTransientWorktreeAddFailure(result.stderr)
		&& !/already exists|already checked out|already used by worktree|invalid reference|no space left/i.test(result.stderr);
}

/**
 * `git worktree add`, writing only what `rules` keep when the Worktree File Filter is on (null: every file).
 * Git's own `initializing` lock stays until the files are out, so a start cut off anywhere in between reads as the
 * unfinished checkout it is. Every command names the folder, which is how `stopCutOffProcesses` finds a survivor.
 * Throws once the worktree exists: the callers' fallbacks are for an `add` that created nothing.
 * See decisions/2026/12/29/file-filter-before-checkout.md.
 */
async function addWorktree(args: string[], repo: string, wtPath: string, rules: SparseRules | null, workers: string[]): Promise<GitRunResult> {
	if (!rules) return run(["git", ...workers, ...args.slice(1)], repo);
	const inWorktree = async (cmd: string[], options: string[] = []) => {
		let result = await runWithLockRetry(["git", "-C", wtPath, ...options, ...cmd], repo);
		// In place: these commands start over by themselves.
		if (workersMayHaveFailed(result, options)) result = await runWithLockRetry(["git", "-C", wtPath, ...cmd], repo);
		if (!result.ok) throw new Error(`Failed to create worktree: git ${cmd[0]}: ${result.stderr}`);
	};
	const setFilter = () => inWorktree(["sparse-checkout", "set", rules.cone ? "--cone" : "--no-cone", "--", ...rules.patterns]);
	log.info("Creating a worktree with the file filter", { wtPath, ...rules });
	const added = await run(["git", "worktree", "add", "--no-checkout", "--lock", "--reason", GIT_ADD_LOCK_REASON, ...args.slice(3)], repo);
	if (!added.ok) {
		if (!/unknown option/i.test(added.stderr)) return added;
		// Git before 2.33 has no `--reason`: filter after a full checkout, slower but the same result.
		const full = await run(args, repo);
		if (full.ok) await setFilter();
		return full;
	}
	await setFilter();
	await inWorktree(["reset", "--hard", "--quiet", "--no-recurse-submodules"], workers);
	await inWorktree(["worktree", "unlock", wtPath]);
	// `--no-checkout` skips the hook a plain `git worktree add` ends with; a new worktree is told by the null commit.
	const head = await run(["git", "-C", wtPath, "rev-parse", "HEAD"], repo);
	const hook = await run(["git", "-C", wtPath, "hook", "run", "--ignore-missing", "post-checkout", "--", "0".repeat(head.stdout.length), head.stdout, "1"], repo);
	if (hook.ok) return added;
	if (!/is not a git command/i.test(hook.stderr)) return hook;
	// Git before 2.36 has no `git hook`; a checkout that changes nothing runs it too.
	return run(["git", "-C", wtPath, "checkout", "--quiet"], repo);
}

/** Regular files of a commit, read without a checkout; a path the commit lacks is left out. */
export async function readFilesAtCommit(repo: string, commit: string, paths: string[]): Promise<Map<string, string>> {
	const files = new Map<string, string>();
	const listed = await run(["git", "ls-tree", "--full-tree", "-z", commit, "--", ...paths], repo);
	if (!listed.ok) throw new Error(`Could not read ${commit}: ${listed.stderr}`);
	for (const entry of listed.stdout.split("\0")) {
		const [, blob, path] = /^100\d{3} blob (\S+)\t(.+)$/.exec(entry) ?? [];
		if (!blob) continue;
		const content = await run(["git", "cat-file", "blob", blob], repo);
		if (!content.ok) throw new Error(`Could not read ${path} at ${commit}: ${content.stderr}`);
		files.set(path, content.stdout);
	}
	return files;
}

/** The line that tells an agent which folders its worktree lacks, or null when it has them all. */
export function leftOutFolders(wtPath: string): Promise<string | null> {
	return leftOutFoldersNotice(async (args) => {
		const result = await run(["git", ...args], wtPath);
		return result.ok ? result.stdout : null;
	});
}

/** The file filter's rules for a worktree about to be made from `branch`, `alternatives` when it is no local branch yet. */
async function filterRulesFor(repo: string, branch: string, alternatives: string[], options?: WorktreeFilterOption): Promise<SparseRules | null> {
	if (!options?.filterRulesAt) return null;
	for (const ref of [`refs/heads/${branch}`, ...alternatives, branch]) {
		const tip = await run(["git", "rev-parse", "--verify", "--quiet", `${ref}^{commit}`], repo);
		if (tip.ok && tip.stdout) return options.filterRulesAt(tip.stdout);
	}
	// `git worktree add` also takes the name from another remote that has it.
	const remote = await run(["git", "for-each-ref", "--count=1", "--format=%(objectname)", `refs/remotes/*/${branch}`], repo);
	return remote.ok && remote.stdout ? options.filterRulesAt(remote.stdout) : null;
}

/**
 * `git worktree add` writes the new branch's tracking config into the repo-wide
 * .git/config, so launches starting together — and any other git writing config
 * meanwhile — lose the race for config.lock ("could not lock config file … File
 * exists"). The loser only has to wait, but the failed attempt already created
 * the branch (and possibly half its config section), so every retry re-runs the
 * same reclaim the first attempt did. Other failures are returned untouched.
 */
async function worktreeAddThroughContention(
	args: string[],
	project: Project,
	wtPath: string,
	createdBranch: string | undefined,
	rules: SparseRules | null,
	workers: string[],
): Promise<GitRunResult> {
	const policy = worktreeAddRetry;
	const startedAt = performance.now();
	// Only a branch THIS call creates may be deleted between attempts; one that
	// already existed (a kept leftover) is never touched here.
	const branchPreexisted = createdBranch ? await localBranchExists(project.path, createdBranch) : false;
	let result = await addWorktree(args, project.path, wtPath, rules, workers);
	let attempt = 1;
	while (!result.ok && isTransientWorktreeAddFailure(result.stderr) && attempt < policy.attempts) {
		const delayMs = gitLockRetryDelayMs(attempt - 1, policy);
		if (performance.now() - startedAt + delayMs > policy.budgetMs) break;
		log.warn("Worktree add hit transient git contention, retrying", { wtPath, attempt, delayMs, stderr: result.stderr });
		await new Promise((resolve) => setTimeout(resolve, delayMs));
		attempt++;
		await reclaimStaleWorktreeDir(project.path, wtPath);
		if (createdBranch && !branchPreexisted && await localBranchExists(project.path, createdBranch)) {
			await run(["git", "branch", "-D", createdBranch], project.path);
			// The reclaim can lose the same race. `add -b` over a surviving branch
			// fails with a permanent "already exists", so spend the attempt waiting.
			if (await localBranchExists(project.path, createdBranch)) continue;
		}
		result = await addWorktree(args, project.path, wtPath, rules, workers);
	}
	if (!result.ok && isTransientWorktreeAddFailure(result.stderr) && attempt > 1) {
		const elapsedS = ((performance.now() - startedAt) / 1000).toFixed(1);
		log.error("Worktree add gave up on transient git contention", { wtPath, attempts: attempt, elapsedS });
		return {
			...result,
			stderr: `${result.stderr.trimEnd()}\n(gave up after ${attempt} attempts over ${elapsedS}s: other git processes kept the repository busy)`,
		};
	}
	return result;
}

/** `git worktree add` with parallel file writing; a checkout that fails is cleaned up and run once more git's ordinary way. */
async function worktreeAddWithRetry(
	args: string[],
	project: Project,
	wtPath: string,
	createdBranch: string | undefined,
	rules: SparseRules | null,
): Promise<GitRunResult> {
	const workers = await checkoutWorkers(project.path);
	const newBranch = args.includes("-b") ? args[args.indexOf("-b") + 1] : undefined;
	const branchPreexisted = newBranch ? await localBranchExists(project.path, newBranch) : false;
	const result = await worktreeAddThroughContention(args, project, wtPath, createdBranch, rules, workers);
	// With the file filter on, `addWorktree` repeats its own checkout.
	if (rules || !workersMayHaveFailed(result, workers)) return result;
	log.warn("Worktree add with parallel checkout failed, running it once more without", { wtPath, stderr: result.stderr });
	await reclaimStaleWorktreeDir(project.path, wtPath);
	// Git did not say "already exists", so a branch that was not there before is the failed attempt's own.
	if (newBranch && !branchPreexisted && await localBranchExists(project.path, newBranch)) {
		const deleted = await run(["git", "branch", "-D", newBranch], project.path);
		if (!deleted.ok) return result;
	}
	return worktreeAddThroughContention(args, project, wtPath, createdBranch, rules, []);
}

/** Suffix attempts for a fresh variant name before refusing — runaway growth becomes a refusal. */
const VARIANT_NAME_ATTEMPTS = 20;

async function isValidBranchName(projectPath: string, name: string): Promise<boolean> {
	return (await run(["git", "check-ref-format", "--branch", name], projectPath)).ok;
}

/** Taken = a local branch OR a branch of that name on any remote (a later push would collide). */
async function branchNameTaken(projectPath: string, name: string): Promise<boolean> {
	if (await localBranchExists(projectPath, name)) return true;
	const remote = await run(["git", "for-each-ref", "--format=%(refname)", `refs/remotes/*/${name}`], projectPath);
	return !remote.ok || remote.stdout.trim().length > 0;
}

/**
 * The commit a fresh variant starts from: the CURRENT tip of the branch the task
 * names. Whenever the branch has a remote counterpart (it IS a remote-tracking
 * ref, or a local branch with an upstream / an `origin/<name>`), freshness must be
 * established against the remote, or the start is refused — never a silent stale
 * base (Seq 2003 review 2003-014, coordinator ruling):
 * - gone on the remote (`ls-remote` answers, but without the ref) → `base-missing`;
 * - remote unreachable, fetch failed → `base-unverified` (retry later);
 * - local and remote diverged → `base-diverged` (neither side is silently chosen);
 * - local behind → the remote tip; local ahead or equal → the local tip.
 * A local branch with no remote counterpart is its own current base.
 */
async function resolveVariantBase(projectPath: string, existingBranch: string): Promise<{ ref: string; sha: string; fetched: boolean | null }> {
	const tipOf = async (ref: string): Promise<string | null> => {
		const tip = await run(["git", "rev-parse", "--verify", "--quiet", `${ref}^{commit}`], projectPath);
		return tip.ok && tip.stdout.trim() ? tip.stdout.trim() : null;
	};
	const isRemoteRef = (await run(["git", "rev-parse", "--verify", "--quiet", `refs/remotes/${existingBranch}`], projectPath)).ok;
	let remoteName: string | null = null;
	let remoteBranch: string | null = null;
	if (isRemoteRef) {
		// A remote name may itself contain "/": match the configured remote (git refuses
		// nested remote names, so at most one matches; longest-first is belt and braces).
		const remotes = await run(["git", "remote"], projectPath);
		const owner = (remotes.ok ? remotes.stdout.split("\n").map((r) => r.trim()).filter(Boolean) : [])
			.filter((r) => existingBranch.startsWith(`${r}/`))
			.sort((a, b) => b.length - a.length)[0];
		if (!owner) throw new WorkspaceReclaimRefusedError("base-unverified", { branch: existingBranch });
		remoteName = owner;
		remoteBranch = existingBranch.slice(owner.length + 1);
	} else {
		// Read the upstream from git's own metadata: a local upstream reports remote ".".
		const upstream = await run([
			"git", "for-each-ref", "--format=%(upstream:remotename)%09%(upstream:remoteref)", `refs/heads/${existingBranch}`,
		], projectPath);
		const [upRemote = "", upRef = ""] = upstream.ok ? upstream.stdout.trim().split("\t") : [];
		if (upRemote && upRemote !== "." && upRef.startsWith("refs/heads/")) {
			remoteName = upRemote;
			remoteBranch = upRef.slice("refs/heads/".length);
		} else if (!upRemote && await tipOf(`refs/remotes/origin/${existingBranch}`)) {
			remoteName = "origin";
			remoteBranch = existingBranch;
		}
	}

	const localTip = isRemoteRef ? null : await tipOf(`refs/heads/${existingBranch}`);
	if (!remoteName || !remoteBranch) {
		if (!localTip) throw new WorkspaceReclaimRefusedError("base-missing", { branch: existingBranch });
		return { ref: existingBranch, sha: localTip, fetched: null };
	}

	// No credential prompt: an answer is needed now, or the start is refused.
	const probe = await run(["git", "ls-remote", "--heads", remoteName, `refs/heads/${remoteBranch}`], projectPath, {
		timeoutMs: DEFAULT_FETCH_TIMEOUT_MS,
		env: { GIT_TERMINAL_PROMPT: "0" },
	});
	if (!probe.ok) throw new WorkspaceReclaimRefusedError("base-unverified", { branch: `${remoteName}/${remoteBranch}` });
	if (!probe.stdout.trim()) {
		// The remote answered and the branch is not there (merged and deleted, say):
		// a lingering remote-tracking ref is history, not a base.
		if (isRemoteRef || !localTip) throw new WorkspaceReclaimRefusedError("base-missing", { branch: `${remoteName}/${remoteBranch}` });
		// A local branch whose remote counterpart is gone is still the user's own.
		return { ref: existingBranch, sha: localTip, fetched: null };
	}
	if (!await fetchFromRemote(projectPath, remoteName, remoteBranch)) {
		throw new WorkspaceReclaimRefusedError("base-unverified", { branch: `${remoteName}/${remoteBranch}` });
	}
	const remoteTip = await tipOf(`refs/remotes/${remoteName}/${remoteBranch}`);
	if (!remoteTip) throw new WorkspaceReclaimRefusedError("base-unverified", { branch: `${remoteName}/${remoteBranch}` });
	if (!localTip || localTip === remoteTip) return { ref: `${remoteName}/${remoteBranch}`, sha: remoteTip, fetched: true };
	const isAncestor = async (a: string, b: string) => (await run(["git", "merge-base", "--is-ancestor", a, b], projectPath)).ok;
	if (await isAncestor(localTip, remoteTip)) return { ref: `${remoteName}/${remoteBranch}`, sha: remoteTip, fetched: true };
	if (await isAncestor(remoteTip, localTip)) return { ref: existingBranch, sha: localTip, fetched: true };
	throw new WorkspaceReclaimRefusedError("base-diverged", { branch: existingBranch, sha: `${localTip.slice(0, 12)} vs ${remoteName}/${remoteBranch} ${remoteTip.slice(0, 12)}` });
}

/** `adopted`: the task's own folder from an earlier run, taken back as it was (see {@link adoptRetainedTaskWorktree}). */
type CreatedWorktree = { worktreePath: string; branchName: string; variantBranchesKept?: VariantBranchesKept; adopted?: true };

/** What `git sparse-checkout set` takes. Made only by `worktreeFilterRules` in repo-config.ts. */
export interface SparseRules {
	/** Git's cone mode: `patterns` are folders to keep, and files directly in their parents come along. */
	cone: boolean;
	patterns: string[];
}

export interface WorktreeFilterOption {
	/** The Worktree File Filter's rules for this commit; null when it is off. Asked before any file is written. */
	filterRulesAt?: (commit: string) => Promise<SparseRules | null>;
}

export interface CreateWorktreeOptions extends WorktreeFilterOption {
	/** Whether this task's terminal still runs; asked only before a kept folder is taken back. */
	terminalAlive?: () => Promise<boolean>;
}

/** Creates the task's worktree and locks it for as long as the task stays open. */
export async function createWorktree(
	project: Project,
	task: Task,
	existingBranch?: string,
	variantBranchName?: string,
	options?: CreateWorktreeOptions,
): Promise<CreatedWorktree> {
	const created = await addTaskWorktree(project, task, existingBranch, variantBranchName, options);
	await lockTaskWorktree(project, created.worktreePath);
	return created;
}

/** What a kept folder may have checked out to count as this task's own. */
interface RetainedOwnership {
	/** The `dev3/task-*` branch this task creates; renamed later, it still counts. */
	derivedBranch: string;
	/** Refs a branch this task created may start from (its reflog's `Created from`). */
	bases: readonly string[];
	/** A branch the task names itself (Start from branch): checked out as is, no reflog needed. */
	namedBranch?: string;
}

/**
 * Take back the task's own folder that an earlier run left holding work (a Cancel or a failed
 * preparation keeps it). Null when there is nothing to take back: no folder, or one the ordinary
 * reclaim may clear. Throws when the folder holds work it cannot prove is this task's checkout of
 * this repo. Read-only: nothing is moved, reset, stashed or deleted.
 * See decisions/2026/12/21/adopt-retained-task-worktree.md.
 */
async function adoptRetainedTaskWorktree(
	project: Project,
	task: Task,
	wtPath: string,
	own: RetainedOwnership,
	options?: CreateWorktreeOptions,
): Promise<CreatedWorktree | null> {
	let entry: ReturnType<typeof lstatSync>;
	try {
		entry = lstatSync(wtPath);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw new WorkspaceReclaimRefusedError("inspect-failed", { path: wtPath });
	}
	if (entry.isSymbolicLink()) {
		throw new WorkspaceReclaimRefusedError("unknown-dir", { path: wtPath, notAdopted: "it is a symbolic link, not the folder dev3 created" });
	}
	if (!entry.isDirectory()) return null;
	let holdsWork: WorkspaceReclaimRefusedError;
	try {
		await assertWorkspaceReclaimable(wtPath);
		return null;
	} catch (err) {
		if (!(err instanceof WorkspaceReclaimRefusedError) || (err.kind !== "dirty-dir" && err.kind !== "unique-commits")) throw err;
		holdsWork = err;
	}
	// The refusal the folder already earned, now also saying why it was not taken back.
	const refuse = (notAdopted: string) => new WorkspaceReclaimRefusedError(holdsWork.kind, { ...holdsWork.detail, notAdopted });
	if (task.foreignCode) throw refuse("the task runs someone else's code, so dev3 does not take a kept checkout of it back");
	let gitLink: ReturnType<typeof lstatSync>;
	try {
		gitLink = lstatSync(joinPath(wtPath, ".git"));
	} catch {
		throw refuse("it has no .git");
	}
	if (!gitLink.isFile()) throw refuse("its .git is not a linked-worktree file");
	const registrations = await listWorktreeRegistrations(project.path);
	const target = canonicalWorktreePath(wtPath);
	const registration = registrations.find((candidate) => canonicalWorktreePath(candidate.path) === target);
	if (!registration) throw refuse("it is not registered as a worktree of this project's repository");
	if (registration.lockedReason && !isTaskWorktreeLock(registration.lockedReason)) {
		throw refuse(`git holds it locked for another reason (${registration.lockedReason})`);
	}
	const commonDir = async (cwd: string) => {
		const result = await run(["git", "-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"], cwd);
		return result.ok && result.stdout.trim() ? canonicalWorktreePath(result.stdout.trim()) : null;
	};
	const [ownCommon, projectCommon] = await Promise.all([commonDir(wtPath), commonDir(project.path)]);
	if (!ownCommon || ownCommon !== projectCommon) throw refuse("it belongs to a different repository");
	if (!registration.branch?.startsWith("refs/heads/")) throw refuse("it is not on a branch (detached HEAD)");
	const branch = registration.branch.slice("refs/heads/".length);
	const elsewhere = registrations.find((candidate) => candidate !== registration && candidate.branch === registration.branch);
	if (elsewhere) throw refuse(`its branch ${branch} is also checked out at ${elsewhere.path}`);
	if (branch !== own.namedBranch) {
		const reflog = await run(["git", "reflog", "show", "--format=%gs", `refs/heads/${branch}`, "--"], project.path);
		if (!reflog.ok) throw refuse(`the history of its branch ${branch} could not be read`);
		const entries = reflog.stdout.split("\n").map((line) => line.trim()).filter(Boolean);
		// Newest first: walk each rename back to the name the branch was created under.
		let name = branch;
		for (const line of entries) {
			const renamed = /^Branch: renamed refs\/heads\/(.+) to refs\/heads\/(.+)$/.exec(line);
			if (renamed && renamed[2] === name) name = renamed[1];
		}
		if (name !== own.derivedBranch) {
			throw refuse(`its branch ${branch} was neither created by this task nor renamed from ${own.derivedBranch}`);
		}
		const created = /^branch: Created from (.+)$/.exec(entries[entries.length - 1] ?? "");
		if (!created || !own.bases.includes(created[1])) {
			throw refuse(`its branch ${branch} was not created from this task's base (${own.bases.join(" or ")})`);
		}
	}
	// An unanswerable probe counts as alive: a second agent in the same folder is the harm to avoid.
	if (options?.terminalAlive && await options.terminalAlive().catch(() => true)) {
		throw new WorkspaceReclaimRefusedError("live-session", { path: wtPath });
	}
	log.warn("Taking back the task's own folder kept from an earlier run", { taskId: task.id.slice(0, 8), wtPath, branch });
	return { worktreePath: wtPath, branchName: branch, adopted: true };
}

async function addTaskWorktree(
	project: Project,
	task: Task,
	existingBranch?: string,
	variantBranchName?: string,
	options?: CreateWorktreeOptions,
): Promise<CreatedWorktree> {
	await reportCurrentPreparationStage("creating-worktree");
	const startedAt = performance.now();
	const wtPath = worktreePath(project, task);
	const tDir = taskDir(project, task);

	if (task.taskDirLocation === "project") await ensureInProjectStorageDirs(project.path);
	// Create the task container directory (with logs/ subfolder). `mkdir -p` is
	// not a Windows binary, and this runs before any worktree exists.
	mkdirSync(`${tDir}/logs`, { recursive: true });

	if (existingBranch && variantBranchName) {
		// Multi-variant mode: a FRESH branch from the existing branch's current tip.
		// A variant branch that already exists (kept by a reset, or by a failed
		// preparation) is never adopted and never deleted: the run takes the next
		// free name instead (decisions/2026/09/27/todo-reset-is-a-consented-teardown.md).
		await assertWorkspaceReclaimable(wtPath);
		await reclaimStaleWorktreeDir(project.path, wtPath);
		const base = await resolveVariantBase(project.path, existingBranch);
		const rules = await options?.filterRulesAt?.(base.sha) ?? null;
		log.info("Creating variant worktree from existing branch", {
			wtPath, variantBranchName, base: base.ref, baseSha: base.sha, taskId: task.id,
		});

		const skipped: string[] = [];
		for (let attempt = 0; attempt < VARIANT_NAME_ATTEMPTS; attempt++) {
			const name = attempt === 0 ? variantBranchName : `${variantBranchName}-${attempt + 1}`;
			if (!await isValidBranchName(project.path, name)) {
				throw new WorkspaceReclaimRefusedError("no-fresh-branch", { branch: name });
			}
			if (await branchNameTaken(project.path, name)) {
				skipped.push(name);
				continue;
			}
			// Create-only (`-b` refuses an existing name atomically) and no branch
			// cleanup between retries: a name another process takes after our probe
			// is theirs, so a collision just moves on to the next suffix.
			const result = await measureGitStep(
				"createWorktree.variant.worktreeAdd",
				{ taskId: task.id.slice(0, 8), wtPath, name, base: base.sha },
				() => worktreeAddWithRetry(["git", "worktree", "add", "-b", name, wtPath, base.sha], project, wtPath, undefined, rules),
			);
			if (result.ok) {
				log.info("Variant worktree created", { wtPath, branch: name, skipped, durationMs: Math.round(performance.now() - startedAt) });
				return {
					worktreePath: wtPath,
					branchName: name,
					...(skipped.length > 0 ? { variantBranchesKept: { kept: skipped, created: name, baseRef: base.ref, baseSha: base.sha, fetched: base.fetched } } : {}),
				};
			}
			if (/already exists/i.test(result.stderr) && await branchNameTaken(project.path, name)) {
				skipped.push(name);
				await assertWorkspaceReclaimable(wtPath);
				await reclaimStaleWorktreeDir(project.path, wtPath);
				continue;
			}
			log.error("Failed to create variant worktree", { stderr: result.stderr, taskId: task.id });
			throw new Error(`Failed to create worktree: ${result.stderr}`);
		}
		throw new WorkspaceReclaimRefusedError("no-fresh-branch", { branch: `${variantBranchName}…-${VARIANT_NAME_ATTEMPTS}` });
	}

	if (existingBranch) {
		const resolvedBranch = await localBranchNameForRef(project.path, existingBranch);
		const isRemoteRef = resolvedBranch !== existingBranch;

		log.info("Creating worktree from existing branch", {
			wtPath, existingBranch, resolvedBranch, isRemoteRef, taskId: task.id,
		});

		const adopted = await adoptRetainedTaskWorktree(project, task, wtPath, {
			derivedBranch: branchName(task),
			bases: [...new Set([resolvedBranch, existingBranch])],
			namedBranch: resolvedBranch,
		}, options);
		if (adopted) return adopted;
		await assertWorkspaceReclaimable(wtPath);
		await reclaimStaleWorktreeDir(project.path, wtPath);
		const rules = await filterRulesFor(project.path, resolvedBranch, [existingBranch], options);

		const result = await measureGitStep(
			"createWorktree.existing.worktreeAdd",
			{ taskId: task.id.slice(0, 8), wtPath, resolvedBranch, isRemoteRef },
			() => worktreeAddWithRetry(
				["git", "worktree", "add", wtPath, resolvedBranch],
				project,
				wtPath,
				undefined,
				rules,
			),
		);

		if (!result.ok) {
			const isAlreadyCheckedOut = result.stderr.includes("already checked out") || result.stderr.includes("already used by worktree");
			// `--track -b` only helps when the local branch is still missing. With the
			// branch already on disk it fails with a misleading "a branch named X
			// already exists" that hides the real reason the first add failed.
			const localBranchMissing = isRemoteRef
				&& !(await localBranchExists(project.path, resolvedBranch));

			if (isRemoteRef && localBranchMissing && !isAlreadyCheckedOut) {
				// Remote branch without a local tracking branch yet — create one
				log.info("Retrying with tracking branch creation", { existingBranch });
				const trackResult = await measureGitStep(
					"createWorktree.existing.trackRemoteBranch",
					{ taskId: task.id.slice(0, 8), wtPath, resolvedBranch, existingBranch },
					() => worktreeAddWithRetry(
						["git", "worktree", "add", "--track", "-b", resolvedBranch, wtPath, existingBranch],
						project,
						wtPath,
						resolvedBranch,
						rules,
					),
				);
				if (!trackResult.ok) {
					log.error("Failed to create worktree from existing branch", { stderr: trackResult.stderr, taskId: task.id });
					throw new Error(`Failed to create worktree: ${trackResult.stderr}`);
				}
				log.info("Worktree created from existing branch (tracking)", { wtPath, branch: resolvedBranch });
				return { worktreePath: wtPath, branchName: resolvedBranch };
			}

			if (isAlreadyCheckedOut) {
				// Branch is checked out in another worktree — create a new task branch based on it
				const taskBranch = branchName(task);
				log.info("Branch already checked out, creating task branch based on it", {
					existingBranch: resolvedBranch, taskBranch, taskId: task.id,
				});
				const fallbackResult = await measureGitStep(
					"createWorktree.existing.fallbackBranch",
					{ taskId: task.id.slice(0, 8), wtPath, taskBranch, resolvedBranch },
					() => worktreeAddWithRetry(
						["git", "worktree", "add", "-b", taskBranch, wtPath, resolvedBranch],
						project,
						wtPath,
						taskBranch,
						rules,
					),
				);
				if (!fallbackResult.ok) {
					log.error("Failed to create worktree from existing branch (fallback)", { stderr: fallbackResult.stderr, taskId: task.id });
					throw new Error(`Failed to create worktree: ${fallbackResult.stderr}`);
				}
				// Set up remote tracking so `git push` targets the original remote branch
				const remoteRef = isRemoteRef ? existingBranch : `origin/${resolvedBranch}`;
				const remoteCheckResult = await run(
					["git", "rev-parse", "--verify", "--quiet", remoteRef],
					project.path,
				);
				if (remoteCheckResult.ok) {
					await run(
						["git", "branch", "--set-upstream-to", remoteRef],
						wtPath,
					);
					log.info("Set remote tracking branch for fallback task branch", { taskBranch, remoteRef });
				}
				log.info("Worktree created with task branch based on existing", {
					wtPath,
					branch: taskBranch,
					base: resolvedBranch,
					durationMs: Math.round(performance.now() - startedAt),
				});
				return { worktreePath: wtPath, branchName: taskBranch };
			}

			log.error("Failed to create worktree from existing branch", { stderr: result.stderr, taskId: task.id });
			if (!await resolveRef(project.path, existingBranch)) {
				throw new Error(startBranchMissingMessage(existingBranch, task.taskType));
			}
			throw new Error(`Failed to create worktree: ${result.stderr}`);
		}

		log.info("Worktree created from existing branch", {
			wtPath,
			branch: resolvedBranch,
			durationMs: Math.round(performance.now() - startedAt),
		});
		return { worktreePath: wtPath, branchName: resolvedBranch };
	}

	// Default: create a new branch
	const branch = branchName(task);
	const baseBranch = task.baseBranch || project.defaultBaseBranch || "main";
	const adopted = await adoptRetainedTaskWorktree(project, task, wtPath, {
		derivedBranch: branch,
		bases: [`origin/${baseBranch}`, baseBranch],
	}, options);
	if (adopted) return adopted;

	// Fetch origin so the worktree starts from the latest remote commit,
	// not a potentially stale local branch.
	const fetched = await measureGitStep(
		"createWorktree.fetchOrigin",
		{ taskId: task.id.slice(0, 8), projectPath: project.path },
		() => fetchOrigin(project.path, baseBranch),
	);
	// The fetch took the stage; the checkout below is what takes minutes in a big repository.
	await reportCurrentPreparationStage("creating-worktree");
	const remoteBase = `origin/${baseBranch}`;
	const refCheckResult = fetched
		? await run(["git", "rev-parse", "--verify", "--quiet", remoteBase], project.path)
		: { ok: false };
	const resolvedBase = refCheckResult.ok ? remoteBase : baseBranch;

	// Verify the resolved base actually exists before attempting worktree creation
	if (!refCheckResult.ok) {
		const localCheck = await run(["git", "rev-parse", "--verify", "--quiet", baseBranch], project.path);
		if (!localCheck.ok) {
			// An empty repository (no commits at all) needs a different fix —
			// create an initial commit — than a repo that simply lacks the
			// configured base branch (fix the base-branch setting). The generic
			// "branch does not exist" message misleads in the empty-repo case.
			const hasAnyCommit = (await run(["git", "rev-parse", "--verify", "--quiet", "HEAD"], project.path)).ok;
			if (!hasAnyCommit) {
				log.error("Repository has no commits", { baseBranch, taskId: task.id });
				throw new Error(
					`Repository has no commits yet, so there is no "${baseBranch}" branch to start from. ` +
					`Create an initial commit in the repository before starting a task.`,
				);
			}
			log.error("Base branch does not exist", { baseBranch, taskId: task.id });
			throw new Error(
				`Branch "${baseBranch}" does not exist locally or on the remote. ` +
				`Check your project's base branch setting, or make sure the branch exists.`,
			);
		}
	}

	log.info("Creating worktree", { wtPath, branch, baseBranch, resolvedBase, taskId: task.id, taskDir: tDir });

	// Reclaim stale leftovers from a prior failed cleanup before `git worktree
	// add`. Both the path and the `dev3/task-*` branch are derived from task.id,
	// so dev3 owns them and recreating them from the base branch is safe.
	// Judge everything first, destroy second: the folder, then the task's own
	// leftover branch. A branch a reset or teardown deliberately KEPT (its note
	// failed, git refused the delete) holds commits found nowhere else.
	await assertWorkspaceReclaimable(wtPath);
	let leftoverTip: string | null = null;
	if (await localBranchExists(project.path, branch)) {
		const tip = await run(["git", "rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`], project.path);
		leftoverTip = tip.ok ? tip.stdout.trim() : null;
		if (!leftoverTip) throw new WorkspaceReclaimRefusedError("inspect-failed", { branch });
		const onlyHere = await commitsReachableOnlyFrom(project.path, leftoverTip, branch);
		if (onlyHere === null) throw new WorkspaceReclaimRefusedError("inspect-failed", { branch, sha: leftoverTip });
		if (onlyHere > 0) throw new WorkspaceReclaimRefusedError("unique-commits", { branch, sha: leftoverTip, commits: onlyHere });
	}
	await reclaimStaleWorktreeDir(project.path, wtPath);
	if (leftoverTip) {
		log.warn("Reclaiming leftover task branch", { taskId: task.id.slice(0, 8), branch });
		// Compare-and-swap: deletes only the tip that was just judged.
		const deleted = await run(["git", "update-ref", "-d", `refs/heads/${branch}`, leftoverTip], project.path);
		if (!deleted.ok) throw new WorkspaceReclaimRefusedError("tip-changed", { branch, sha: leftoverTip });
	}

	const rules = await filterRulesFor(project.path, resolvedBase, [], options);
	const result = await measureGitStep(
		"createWorktree.default.worktreeAdd",
		{ taskId: task.id.slice(0, 8), wtPath, branch, resolvedBase },
		() => worktreeAddWithRetry(
			["git", "worktree", "add", "-b", branch, wtPath, resolvedBase],
			project,
			wtPath,
			branch,
			rules,
		),
	);

	if (!result.ok) {
		log.error("Failed to create worktree", { stderr: result.stderr, taskId: task.id });
		throw new Error(`Failed to create worktree: ${result.stderr}`);
	}

	log.info("Worktree created", {
		wtPath,
		branch,
		durationMs: Math.round(performance.now() - startedAt),
	});

	return { worktreePath: wtPath, branchName: branch };
}

/**
 * Worktree of a user's own repo for an Operations task, at `wtPath` (under the ops
 * dir) on `dev3/task-<shortId>`. Idempotent for a reopen: an existing worktree is
 * kept. A leftover branch of this task (same derived name) is adopted, never reset.
 * shortcut: no lock-contention retry or stale-dir reclaim like createWorktree, add when it bites.
 */
export async function createOpsWorktree(
	repo: string,
	task: Task,
	wtPath: string,
	baseBranch: string,
	options?: WorktreeFilterOption,
): Promise<{ worktreePath: string; branchName: string }> {
	const branch = branchName(task);
	const adminDir = linkedWorktreeAdminDir(wtPath);
	if (adminDir && isUnfinishedCheckout(adminDir)) {
		await assertWorkspaceReclaimable(wtPath);
		await reclaimStaleWorktreeDir(repo, wtPath);
	}
	if (existsSync(`${wtPath}/.git`)) return { worktreePath: wtPath, branchName: branch };
	await reportCurrentPreparationStage("creating-worktree");
	mkdirSync(dirnamePath(wtPath), { recursive: true });
	// A registration left by a failed prune would make `add` refuse this very path.
	await pruneWorktrees(repo);
	const fetched = await fetchOrigin(repo, baseBranch);
	await reportCurrentPreparationStage("creating-worktree");
	const remoteBase = `origin/${baseBranch}`;
	const base = fetched && (await run(["git", "rev-parse", "--verify", "--quiet", remoteBase], repo)).ok ? remoteBase : baseBranch;
	const leftover = await localBranchExists(repo, branch);
	const onBranch = ["git", "worktree", "add", wtPath, branch];
	const args = leftover ? onBranch : ["git", "worktree", "add", "-b", branch, wtPath, base];
	const rules = await filterRulesFor(repo, leftover ? branch : base, [], options);
	const workers = await checkoutWorkers(repo);
	let result = await addWorktree(args, repo, wtPath, rules, workers);
	if (!rules && workersMayHaveFailed(result, workers)) {
		log.warn("Operations worktree with parallel checkout failed, running it once more without", { wtPath, stderr: result.stderr });
		await reclaimStaleWorktreeDir(repo, wtPath);
		result = await addWorktree(await localBranchExists(repo, branch) ? onBranch : args, repo, wtPath, rules, []);
	}
	if (!result.ok) {
		const elsewhere = /already (?:checked out|used by worktree) at '([^']+)'/.exec(result.stderr)?.[1];
		if (elsewhere) throw new Error(`Branch ${branch} is checked out at ${elsewhere}; switch it away and retry`);
		throw new Error(`Failed to create worktree: ${result.stderr}`);
	}
	log.info("Operations worktree created", { wtPath, branch, base, taskId: task.id });
	return { worktreePath: wtPath, branchName: branch };
}

export type LinkedWorktreeKind =
	| { kind: "linked"; mainRepo: string }
	| { kind: "plain" }
	| { kind: "unknown"; error: string };

/**
 * "plain" only when git positively answers that the checkout owns its git dir. A missing path or a
 * failed probe is "unknown", so a broken repo is never mistaken for a clone that is safe to ignore.
 * A subfolder of a linked worktree is "plain": only the worktree root may be removed as a worktree.
 */
export async function classifyLinkedWorktree(path: string): Promise<LinkedWorktreeKind> {
	if (!existsSync(path)) return { kind: "unknown", error: `Path not found: ${path}` };
	let result: GitRunResult;
	try {
		result = await run(["git", "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-dir", "--git-common-dir"], path);
	} catch (err) {
		return { kind: "unknown", error: String(err) };
	}
	if (!result.ok) return { kind: "unknown", error: result.stderr.trim() || "git rev-parse failed" };
	const [topLevel, gitDir, commonDir] = result.stdout.split("\n");
	if (!topLevel || !gitDir || !commonDir) return { kind: "unknown", error: `Unexpected git rev-parse output: ${result.stdout}` };
	if (realPathOr(topLevel) !== realPathOr(path)) return { kind: "plain" };
	if (gitDir === commonDir) return { kind: "plain" };
	return { kind: "linked", mainRepo: commonDir.endsWith("/.git") ? commonDir.slice(0, -"/.git".length) : commonDir };
}

function realPathOr(path: string): string {
	try { return realpathSync(path); } catch { return path; }
}

/**
 * The real path of `path` when it lies inside an Operations task folder with no symlink on the way, or
 * null. Removal runs long after the attach check, so a link swapped in since, on the path or on any folder
 * from `opsDir` down (the task folder included), must not lead git or `rm` outside. Only `opsDir` is
 * canonicalized: the expected real path is built from it and the written path, never read back from a link.
 * `skipped` names what the caller leaves alone on a refusal. `allowFolderItself`: `path` may be the task folder.
 */
export function resolvePathInsideOpsTaskFolder(path: string, taskFolder: string, opsDir: string, skipped: string, allowFolderItself = false): string | null {
	if (!existsSync(path)) return null;
	try {
		const realOps = realpathSync(opsDir);
		const base = [opsDir, realOps].find((root) => isLexicallyInside(taskFolder, root));
		if (!base) throw new Error("the task folder is not inside the managed root");
		const rel = relativePath(taskFolder, path);
		const inFolder = rel === "" ? allowFolderItself : isLexicallyInside(path, taskFolder);
		if (!inFolder) throw new Error("it is not inside the task folder");
		const fromRoot = relativePath(base, resolvePath(path));
		let current = base;
		for (const part of fromRoot.split(pathSep)) {
			current = `${current}${pathSep}${part}`;
			if (lstatSync(current).isSymbolicLink()) throw new Error(`a symlink on the way: ${current}`);
		}
		const expected = resolvePath(realOps, fromRoot);
		const real = realpathSync(path);
		if (real !== expected) throw new Error("it resolves elsewhere than where it is written");
		return real;
	} catch (err) {
		log.warn(`Kept ${skipped}: its path is not safely inside the task folder`, { path, taskFolder, reason: err instanceof Error ? err.message : String(err) });
		return null;
	}
}

function isLexicallyInside(path: string, root: string): boolean {
	const rel = relativePath(root, path);
	return rel !== "" && rel !== ".." && !rel.startsWith(`..${pathSep}`) && !isAbsolute(rel);
}

/**
 * Removes a linked worktree through its main repo; the branch stays. If git refuses, the directory is
 * deleted and the stale registration pruned, but only when the main repo still lists it as a worktree.
 * Returns false when the directory is still there.
 */
export async function removeLinkedWorktree(mainRepo: string, path: string): Promise<boolean> {
	try {
		const result = await run(["git", "worktree", "remove", "--force", "--force", path], mainRepo);
		if (result.ok) return true;
		log.warn("git worktree remove failed", { mainRepo, path, stderr: result.stderr });
	} catch (err) {
		log.warn("git worktree remove failed", { mainRepo, path, error: String(err) });
	}
	if (!existsSync(path)) {
		await pruneWorktrees(mainRepo);
		return true;
	}
	if (!(await isRegisteredWorktree(mainRepo, path))) {
		log.warn("Kept the directory: the main repo does not list it as a worktree", { mainRepo, path });
		return false;
	}
	try {
		await rm(path, { recursive: true, force: true });
	} catch (err) {
		log.warn("Could not delete the attached worktree directory", { path, error: String(err) });
		return false;
	}
	await pruneWorktrees(mainRepo);
	return !existsSync(path);
}

async function isRegisteredWorktree(mainRepo: string, path: string): Promise<boolean> {
	try {
		const result = await run(["git", "worktree", "list", "--porcelain"], mainRepo);
		if (!result.ok) return false;
		const target = realPathOr(path);
		return result.stdout.split("\n").some((line) => line.startsWith("worktree ") && realPathOr(line.slice("worktree ".length)) === target);
	} catch {
		return false;
	}
}

/** Drop registrations of worktrees whose directory is gone. Never throws. */
export async function pruneWorktrees(repo: string): Promise<void> {
	try {
		const result = await run(["git", "worktree", "prune"], repo);
		if (!result.ok) log.warn("git worktree prune failed", { repo, stderr: result.stderr });
	} catch (err) {
		log.warn("git worktree prune failed", { repo, error: String(err) });
	}
}

export interface BranchInfo {
	name: string;
	isRemote: boolean;
}

export async function listBranches(projectPath: string): Promise<BranchInfo[]> {
	const [localResult, remoteResult] = await Promise.all([
		run(["git", "branch", "--format=%(refname:short)"], projectPath),
		run(["git", "branch", "-r", "--format=%(refname:short)"], projectPath),
	]);

	const branches: BranchInfo[] = [];

	if (localResult.ok && localResult.stdout) {
		for (const name of localResult.stdout.split("\n")) {
			if (name) branches.push({ name, isRemote: false });
		}
	}

	if (remoteResult.ok && remoteResult.stdout) {
		for (const name of remoteResult.stdout.split("\n")) {
			if (name && !name.endsWith("/HEAD")) {
				branches.push({ name, isRemote: true });
			}
		}
	}

	return branches;
}

export async function refExists(projectPath: string, ref: string): Promise<boolean> {
	const result = await run(["git", "rev-parse", "--verify", "--quiet", ref], projectPath);
	return result.ok;
}

// detectDefaultCompareRef spawns several git commands (and sets up base-branch
// tracking). It is invoked by resolveProjectConfig, which the renderer polls every
// few seconds, so the result is cached with a TTL. The in-flight promise is cached
// too, coalescing concurrent callers.
const compareRefCache = new Map<string, { at: number; promise: Promise<string> }>();
const COMPARE_REF_CACHE_TTL_MS = 10 * 60_000;

/** Test-only: clear the detectDefaultCompareRef cache. */
export function _resetCompareRefCache(): void {
	compareRefCache.clear();
	configuredCompareRefCache.clear();
	warnedMissingCompareRefs.clear();
}

export async function detectDefaultCompareRef(
	projectPath: string,
	baseBranch: string,
): Promise<string> {
	const key = `${projectPath}\0${baseBranch}`;
	const cached = compareRefCache.get(key);
	if (cached && Date.now() - cached.at < COMPARE_REF_CACHE_TTL_MS) {
		return cached.promise;
	}
	const promise = detectDefaultCompareRefUncached(projectPath, baseBranch);
	compareRefCache.set(key, { at: Date.now(), promise });
	promise.catch(() => compareRefCache.delete(key));
	return promise;
}

// A configured compare ref is checked on the same polled path, so the verdict is
// cached too — briefly, so a ref that a fetch brings in is picked up within a minute.
const configuredCompareRefCache = new Map<string, { at: number; promise: Promise<string> }>();
const CONFIGURED_COMPARE_REF_CACHE_TTL_MS = 60_000;
const warnedMissingCompareRefs = new Set<string>();

/**
 * A compare ref the project configures (`defaultCompareRef`, or the `origin/<base>`
 * that `defaultCompareRefMode: "remote"` implies) when the repo actually has it,
 * otherwise the auto-detected default. Trusting a missing one made every status
 * poll and merge check fail forever (`origin/master` in a repo that only has main).
 */
export async function resolveConfiguredCompareRef(
	projectPath: string,
	baseBranch: string,
	configured: string,
): Promise<string> {
	const key = `${projectPath}\0${baseBranch}\0${configured}`;
	const cached = configuredCompareRefCache.get(key);
	if (cached && Date.now() - cached.at < CONFIGURED_COMPARE_REF_CACHE_TTL_MS) {
		return cached.promise;
	}
	const promise = (async () => {
		if (await refExists(projectPath, configured)) return configured;
		const fallback = await resolveCompareRef(projectPath, baseBranch);
		const warnKey = `${projectPath}\0${configured}`;
		if (!warnedMissingCompareRefs.has(warnKey)) {
			warnedMissingCompareRefs.add(warnKey);
			log.warn("Configured compare ref does not exist, using the detected default", {
				projectPath, configured, fallback,
			});
		}
		return fallback;
	})();
	configuredCompareRefCache.set(key, { at: Date.now(), promise });
	promise.catch(() => configuredCompareRefCache.delete(key));
	return promise;
}

/**
 * The ONE answer to "what does this task compare against, and what does an action
 * run against". An explicit choice (the user's `vs … ▾` override, or the project's
 * configured compare ref) always wins; otherwise ask git, which knows whether
 * `origin/<base>` exists at all.
 *
 * Every caller goes through here — reading a status AND running a rebase or a
 * merge check. Spelling `origin/${baseBranch}` at a call site is what shipped the
 * Rebase button that announced the local base and then ran `git rebase
 * origin/master` in a repo with no remote (`fatal: invalid upstream`).
 */
export async function resolveCompareRef(
	projectPath: string,
	baseBranch: string,
	explicit?: string,
): Promise<string> {
	if (explicit) return explicit;
	try {
		return await detectDefaultCompareRef(projectPath, baseBranch);
	} catch (err) {
		log.warn("Compare-ref detection failed, comparing against the local base branch", {
			projectPath, baseBranch, error: String(err),
		});
		return baseBranch;
	}
}

/**
 * Does this repo have an `origin` remote at all? A project added from a local
 * folder has none, and then every `origin/...` ref, `git push`, and `gh` call is
 * a dead end. Callers use it to make the absence explicit instead of letting a
 * missing ref look like "no changes".
 */
export async function hasOriginRemote(projectPath: string): Promise<boolean> {
	return (await listRemotes(projectPath)).includes("origin");
}

async function detectDefaultCompareRefUncached(
	projectPath: string,
	baseBranch: string,
): Promise<string> {
	const originPresent = await hasOriginRemote(projectPath);
	const remoteBaseRef = `origin/${baseBranch}`;
	const remoteBaseExists = originPresent && await refExists(projectPath, remoteBaseRef);
	const localBaseExists = await refExists(projectPath, baseBranch);
	if (baseBranch === "main" || baseBranch === "master") {
		if (remoteBaseExists) {
			if (localBaseExists) {
				await run(["git", "branch", "--set-upstream-to", remoteBaseRef, baseBranch], projectPath);
			} else {
				await run(["git", "branch", "--track", baseBranch, remoteBaseRef], projectPath);
			}
		}
	}

	// The remote ref always wins: dev3 fetches origin but never fast-forwards the
	// main clone's local base branch, so the local one goes stale and diffs lie.
	if (remoteBaseExists) return remoteBaseRef;

	if (originPresent) {
		for (const branchName of ["main", "master"]) {
			const remoteRef = `origin/${branchName}`;
			if (await refExists(projectPath, remoteRef)) return remoteRef;
		}
	}

	return baseBranch;
}

/**
 * Compare ref for a repo that is not ours to modify (an attached Operations repo).
 * `resolveCompareRef` may rewrite branch tracking; this only reads.
 */
export async function resolveReadOnlyCompareRef(repo: string, baseBranch: string, explicit?: string): Promise<string> {
	if (explicit) return explicit;
	return await refExists(repo, `origin/${baseBranch}`) ? `origin/${baseBranch}` : baseBranch;
}

export async function getCurrentBranch(worktreePath: string): Promise<string | null> {
	const result = await run(["git", "rev-parse", "--abbrev-ref", "HEAD"], worktreePath);
	if (!result.ok || result.stdout === "HEAD") return null; // detached HEAD
	return result.stdout;
}

export async function getHeadSha(worktreePath: string): Promise<string | null> {
	const result = await run(["git", "rev-parse", "HEAD"], worktreePath);
	if (!result.ok) return null;
	return result.stdout.trim() || null;
}

/**
 * Was `sha` ever checked out here? The HEAD reflog is per worktree, so another worktree's or
 * another person's push, fetched or not, answers false.
 */
export async function wasCheckedOut(worktreePath: string, sha: string): Promise<boolean> {
	const result = await run(["git", "log", "-g", "--format=%H", "HEAD"], worktreePath);
	return result.ok && result.stdout.split("\n").includes(sha);
}

/** Is `sha` a commit this repository has? A foreign push is not, until somebody fetches. */
export async function commitExists(worktreePath: string, sha: string): Promise<boolean> {
	return (await run(["git", "cat-file", "-e", `${sha}^{commit}`], worktreePath)).ok;
}

/**
 * What the remotes last had for `branch`, as the one authoritative answer: the
 * remote-tracking ref(s) (`refs/remotes/<remote>/<branch>`) updated most recently, by
 * reflog time. With several remotes holding the branch name one ref can be left stale;
 * "any ref" would read its old commit as current. A ref without a reflog time is ignored
 * while another has one. Not the upstream, which on a task branch is usually `origin/main`.
 * `ambiguous` is true when the newest refs (or, with no reflog times, all refs) disagree.
 */
export async function getRemoteBranchTips(worktreePath: string, branch: string): Promise<{ tips: string[]; ambiguous: boolean }> {
	const result = await run(
		["git", "for-each-ref", "--format=%(refname) %(objectname)", `refs/remotes/*/${branch}`],
		worktreePath,
	);
	if (!result.ok) return { tips: [], ambiguous: false };
	// The glob also matches a deeper path (`refs/remotes/a/b/<branch>`); keep only `<remote>/<branch>`.
	const refs = result.stdout.split("\n").flatMap((line) => {
		const [ref = "", sha = ""] = line.trim().split(" ");
		const rest = ref.slice("refs/remotes/".length);
		return sha && rest.slice(rest.indexOf("/") + 1) === branch ? [{ ref, sha }] : [];
	});
	const distinct = (shas: string[]) => {
		const tips = [...new Set(shas)];
		return { tips, ambiguous: tips.length > 1 };
	};
	if (refs.length <= 1) return distinct(refs.map(({ sha }) => sha));
	const timed = await Promise.all(refs.map(async ({ ref, sha }) => {
		const log = await run(["git", "log", "-g", "-1", "--date=unix", "--format=%gd", ref], worktreePath);
		const time = log.ok ? Number.parseInt(/@\{(\d+)\}$/.exec(log.stdout.trim())?.[1] ?? "", 10) : Number.NaN;
		return { sha, time };
	}));
	const known = timed.filter(({ time }) => Number.isFinite(time));
	if (known.length === 0) return distinct(refs.map(({ sha }) => sha));
	const newest = Math.max(...known.map(({ time }) => time));
	return distinct(known.filter(({ time }) => time === newest).map(({ sha }) => sha));
}

// One `git status` per worktree at a time: every caller of isWorktreeDirty is a
// poller, so a caller arriving mid-scan takes that scan's answer instead of
// forking another git on top of it.
const dirtyChecksInFlight = new Map<string, Promise<GitRunResult>>();

export async function isWorktreeDirty(worktreePath: string): Promise<boolean> {
	let check = dirtyChecksInFlight.get(worktreePath);
	if (!check) {
		check = run(["git", "status", "--porcelain"], worktreePath)
			.finally(() => dirtyChecksInFlight.delete(worktreePath));
		dirtyChecksInFlight.set(worktreePath, check);
	}
	const result = await check;
	// A scan that never finished proves nothing about cleanliness; "clean" would
	// let the merge watcher offer completion over uncommitted work.
	if (result.timedOut) return true;
	if (!result.ok) return false;
	return result.stdout.trim().length > 0;
}

/** Like isWorktreeDirty, but a failed `git status` counts as dirty: for callers about to delete. */
export async function isWorktreeDirtyOrUnknown(worktreePath: string): Promise<boolean> {
	// Explicit flags: user config (showUntrackedFiles=no, submodule ignore=all) must not hide work from a delete guard.
	const result = await run(["git", "status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"], worktreePath);
	return !result.ok || result.stdout.trim().length > 0;
}

// Per-project fetch deduplication: reuse in-flight fetch promises and enforce
// a cooldown to prevent lock contention when multiple callers (polling, git
// operation completion, merge detection) trigger concurrent fetches.
//
// fetchProjectQueue serializes the actual git subprocess per repo so that
// concurrent fetches for *different* branches don't race on .git/packed-refs.lock.
// Same-branch callers are coalesced by fetchInFlight before reaching the queue.
// Priority jobs (the task the user is looking at) run before queued normal jobs.
const fetchInFlight = new Map<string, Promise<boolean>>();
const fetchLastSuccess = new Map<string, number>();
interface FetchQueueJob {
	priority: boolean;
	start: () => void;
}
interface RepoFetchQueue {
	pending: FetchQueueJob[];
	running: boolean;
}
const fetchProjectQueue = new Map<string, RepoFetchQueue>();
const FETCH_QUEUE_WAIT_LOG_MS = 2_000;
const FETCH_COOLDOWN_MS = 5_000;
const DEFAULT_FETCH_TIMEOUT_MS = 30_000;

// Failed fetches (dead remote, no network, auth issues) get an exponential
// backoff so background pollers don't retry them on every tick. Without this,
// a repo with an unreachable origin was re-fetched every poller cycle forever.
const fetchLastFailure = new Map<string, { at: number; failures: number; stderr: string }>();
const FETCH_FAILURE_BACKOFF_BASE_MS = 2 * 60_000;
const FETCH_FAILURE_BACKOFF_MAX_MS = 30 * 60_000;

function fetchFailureBackoffMs(failures: number, maxMs = FETCH_FAILURE_BACKOFF_MAX_MS): number {
	return Math.min(FETCH_FAILURE_BACKOFF_BASE_MS * 2 ** (failures - 1), maxMs);
}

function isInFailureBackoff(cacheKey: string, now: number): boolean {
	const failure = fetchLastFailure.get(cacheKey);
	if (!failure) return false;
	return now - failure.at < fetchFailureBackoffMs(failure.failures);
}

// A deleted repo or a missing remote fails every branch the same way, so it is tracked per
// remote: one shared backoff with a longer cap instead of a 30-minute retry per branch.
const UNREACHABLE_REMOTE_STDERR = /repository not found|does not appear to be a git repository/i;
const UNREACHABLE_REMOTE_BACKOFF_MAX_MS = 6 * 60 * 60_000;
const remoteUnreachable = new Map<string, { at: number; failures: number }>();

function isUnreachableRemoteError(stderr: string): boolean {
	return UNREACHABLE_REMOTE_STDERR.test(stderr);
}

function isRemoteInBackoff(projectPath: string, remote: string, now: number): boolean {
	const failure = remoteUnreachable.get(`${projectPath}:${remote}`);
	return !!failure && now - failure.at < fetchFailureBackoffMs(failure.failures, UNREACHABLE_REMOTE_BACKOFF_MAX_MS);
}

/** Returns the next retry delay when the failure marks the whole remote unreachable, else null. */
function recordRemoteFailure(projectPath: string, remote: string, stderr: string): number | null {
	if (!isUnreachableRemoteError(stderr)) return null;
	const key = `${projectPath}:${remote}`;
	const failures = (remoteUnreachable.get(key)?.failures ?? 0) + 1;
	remoteUnreachable.set(key, { at: Date.now(), failures });
	return fetchFailureBackoffMs(failures, UNREACHABLE_REMOTE_BACKOFF_MAX_MS);
}

/**
 * `force` skips the cooldown and failure backoff (an explicit user refresh); it still joins the queue.
 * `priority` moves the job ahead of queued normal jobs of the same repo.
 */
export interface FetchOptions {
	force?: boolean;
	priority?: boolean;
}

/**
 * ssh refuses outright (exit 255) when a ControlPath does not fit sun_path (104 bytes on
 * macOS, NUL included) instead of connecting directly. The master also binds a temporary
 * `<path>.<16 random chars>` first, so that suffix has to fit too.
 */
const SSH_SOCKET_PATH_MAX_BYTES = 103;
const SSH_ENDPOINT_KEY_HEX = 16;
const SSH_CONTROL_SOCKET_NAME_BYTES = "/".length + SSH_ENDPOINT_KEY_HEX + ".".length + 16;

/**
 * `user@host:port` exactly as the remote URL spells it, with the ~/.ssh/config alias kept
 * (`github.com-work`, not the resolved `github.com`). Null for a URL ssh does not carry.
 */
export function sshEndpointOf(url: string): string | null {
	const sshUrl = /^(?:ssh|git\+ssh|ssh\+git):\/\/(?:([^@/]+)@)?(\[[^\]]+\]|[^:/]+)(?::(\d*))?\//.exec(url);
	if (sshUrl) return `${sshUrl[1] ?? ""}@${sshUrl[2]}:${sshUrl[3] ?? ""}`;
	if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) return null;
	const scpLike = /^(?:([^@/:]+)@)?(\[[^\]]+\]|[^:/]+):/.exec(url);
	return scpLike ? `${scpLike[1] ?? ""}@${scpLike[2]}:` : null;
}

/**
 * ControlMaster reuse turns a ~2.2 s fetch into ~0.75 s (the SSH handshake is most of it).
 * The socket is keyed by the remote's own ssh endpoint, never by ssh's `%C`: `%C` hashes the
 * resolved HostName, so two ~/.ssh/config aliases for two GitHub accounts would share one
 * master and one identity. The ControlPath is double-quoted for ssh and single-quoted for `sh`.
 */
export function fetchSshCommand(platform: NodeJS.Platform, controlDir: string | null, endpoint: string | null): string {
	const base = "ssh -o BatchMode=yes -o ConnectTimeout=10";
	if (platform === "win32" || !controlDir || !endpoint) return base;
	if (Buffer.byteLength(controlDir) + SSH_CONTROL_SOCKET_NAME_BYTES > SSH_SOCKET_PATH_MAX_BYTES) return base;
	const key = createHash("sha256").update(endpoint).digest("hex").slice(0, SSH_ENDPOINT_KEY_HEX);
	const controlPath = `ControlPath="${controlDir}/${key}"`.replaceAll("'", `'\\''`);
	return `${base} -o ControlMaster=auto -o '${controlPath}' -o ControlPersist=300`;
}

/**
 * A sibling of the `ssh/` dir older versions use: their sockets are keyed by `%C`, so one
 * of them can hold the wrong account. This version never looks there, and never deletes it.
 */
let sshControlDir: string | null | undefined;
function getSshControlDir(): string | null {
	if (sshControlDir !== undefined) return sshControlDir;
	try {
		const dir = `${DEV3_HOME}/ssh-mux`;
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		sshControlDir = dir;
	} catch (err) {
		log.warn("ssh control dir unavailable, fetching without connection reuse", { error: String(err) });
		sshControlDir = null;
	}
	return sshControlDir;
}

/**
 * The ssh command for fetching `remote`. A repo (or the user's environment) that picks
 * its own ssh command keeps it: GIT_SSH_COMMAND would otherwise override core.sshCommand
 * and with it the identity that repo was set up to use.
 */
async function fetchSshEnv(projectPath: string, remote: string): Promise<Record<string, string>> {
	if (process.env.GIT_SSH_COMMAND || process.env.GIT_SSH) return {};
	const [ownCommand, url] = await Promise.all([
		run(["git", "config", "--get", "core.sshCommand"], projectPath),
		run(["git", "ls-remote", "--get-url", remote], projectPath),
	]);
	if (ownCommand.ok && ownCommand.stdout.trim()) return {};
	const endpoint = url.ok ? sshEndpointOf(url.stdout.trim()) : null;
	return { GIT_SSH_COMMAND: fetchSshCommand(process.platform, getSshControlDir(), endpoint) };
}

function enqueueFetchJob<T>(projectPath: string, branch: string | undefined, priority: boolean, work: () => Promise<T>): Promise<T> {
	let queue = fetchProjectQueue.get(projectPath);
	if (!queue) {
		queue = { pending: [], running: false };
		fetchProjectQueue.set(projectPath, queue);
	}
	const repoQueue = queue;
	const enqueuedAt = Date.now();
	return new Promise<T>((resolve, reject) => {
		const job: FetchQueueJob = {
			priority,
			start: () => {
				const waitMs = Date.now() - enqueuedAt;
				if (waitMs > FETCH_QUEUE_WAIT_LOG_MS) {
					log.info("fetchOrigin: queue wait", { projectPath, branch, waitMs, priority });
				}
				Promise.resolve().then(work).then(resolve, reject).finally(() => {
					repoQueue.running = false;
					drainFetchQueue(projectPath, repoQueue);
				});
			},
		};
		// After the last priority job, before every normal one.
		const firstNormal = repoQueue.pending.findIndex((queued) => !queued.priority);
		if (priority && firstNormal !== -1) repoQueue.pending.splice(firstNormal, 0, job);
		else repoQueue.pending.push(job);
		drainFetchQueue(projectPath, repoQueue);
	});
}

function drainFetchQueue(projectPath: string, queue: RepoFetchQueue): void {
	if (queue.running) return;
	const next = queue.pending.shift();
	if (!next) {
		if (fetchProjectQueue.get(projectPath) === queue) fetchProjectQueue.delete(projectPath);
		return;
	}
	queue.running = true;
	next.start();
}

async function runGitFetch(projectPath: string, remote: string, args: string[], timeoutMs: number, env?: Record<string, string>) {
	return run(["git", "fetch", remote, ...args], projectPath, {
		timeoutMs,
		env: { GIT_TERMINAL_PROMPT: "0", ...await fetchSshEnv(projectPath, remote), ...env },
	});
}

/** What git said when the latest fetch of `origin/<branch>` failed; null once a fetch succeeds. */
export function lastOriginFetchError(projectPath: string, branch: string): string | null {
	return fetchLastFailure.get(`${projectPath}:origin/${branch}`)?.stderr ?? null;
}

export async function fetchOrigin(
	projectPath: string,
	branch?: string,
	timeoutMs: number = DEFAULT_FETCH_TIMEOUT_MS,
	options: FetchOptions = {},
): Promise<boolean> {
	return fetchFromRemote(projectPath, "origin", branch, timeoutMs, options);
}

async function fetchFromRemote(
	projectPath: string,
	remote: string,
	branch?: string,
	timeoutMs: number = DEFAULT_FETCH_TIMEOUT_MS,
	{ force = false, priority = false }: FetchOptions = {},
): Promise<boolean> {
	await reportCurrentPreparationStage("fetching-origin");
	const now = Date.now();
	// Cache key is scoped to the specific remote+branch, or "*" for a full fetch.
	const cacheKey = branch ? `${projectPath}:${remote}/${branch}` : `${projectPath}:${remote}:*`;
	const lastSuccess = fetchLastSuccess.get(cacheKey) ?? 0;

	// Skip if a successful fetch completed recently
	if (!force && now - lastSuccess < FETCH_COOLDOWN_MS) {
		log.debug("fetchOrigin: skipping (cooldown)", { projectPath, branch, msSinceLast: now - lastSuccess });
		return true;
	}

	// Skip if recent fetches for this key, or the whole remote, keep failing (exponential backoff)
	if (!force && (isInFailureBackoff(cacheKey, now) || isRemoteInBackoff(projectPath, remote, now))) {
		log.debug("fetchOrigin: skipping (failure backoff)", {
			projectPath,
			branch,
			failures: fetchLastFailure.get(cacheKey)?.failures,
			remoteFailures: remoteUnreachable.get(`${projectPath}:${remote}`)?.failures,
		});
		return false;
	}

	// Reuse in-flight fetch for the same project+branch
	const existing = fetchInFlight.get(cacheKey);
	if (existing) {
		log.debug("fetchOrigin: reusing in-flight fetch", { projectPath, branch });
		return existing;
	}

	const promise: Promise<boolean> = enqueueFetchJob(projectPath, branch, priority, async () => {
		// Re-check cooldown: a preceding branch fetch may have taken long enough that we
		// now fall within the window, or another caller for this branch got here first.
		if (!force && Date.now() - (fetchLastSuccess.get(cacheKey) ?? 0) < FETCH_COOLDOWN_MS) {
			log.debug("fetchOrigin: skipping (cooldown after queue wait)", { projectPath, branch });
			return true;
		}
		if (!force && (isInFailureBackoff(cacheKey, Date.now()) || isRemoteInBackoff(projectPath, remote, Date.now()))) {
			log.debug("fetchOrigin: skipping (failure backoff after queue wait)", { projectPath, branch });
			return false;
		}

		const startedAt = performance.now();
		// A non-origin remote needs an explicit refspec, otherwise `git fetch <fork>
		// <branch>` lands in FETCH_HEAD only and refs/remotes/<fork>/<branch> —
		// the ref every comparison resolves — stays frozen at its old commit.
		const args = branch
			? remote === "origin"
				? [branch, "--quiet"]
				: [`+refs/heads/${branch}:refs/remotes/${remote}/${branch}`, "--quiet"]
			: ["--quiet"];
		log.debug("Fetching remote", { projectPath, remote, branch });
		const result = await runGitFetch(projectPath, remote, args, timeoutMs);
		if (result.ok) {
			fetchLastSuccess.set(cacheKey, Date.now());
			fetchLastFailure.delete(cacheKey);
			remoteUnreachable.delete(`${projectPath}:${remote}`);
			log.debug("fetchOrigin finished", {
				projectPath,
				branch,
				durationMs: Math.round(performance.now() - startedAt),
			});
		} else {
			const failures = (fetchLastFailure.get(cacheKey)?.failures ?? 0) + 1;
			fetchLastFailure.set(cacheKey, { at: Date.now(), failures, stderr: result.stderr });
			const remoteRetryMs = recordRemoteFailure(projectPath, remote, result.stderr);
			log.warn("fetchOrigin failed", {
				projectPath,
				branch,
				stderr: result.stderr,
				failures,
				remoteUnreachable: remoteRetryMs !== null,
				nextRetryInMs: Math.max(fetchFailureBackoffMs(failures), remoteRetryMs ?? 0),
				durationMs: Math.round(performance.now() - startedAt),
			});
		}
		return result.ok;
	});

	fetchInFlight.set(cacheKey, promise);
	try {
		return await promise;
	} finally {
		fetchInFlight.delete(cacheKey);
	}
}

/**
 * Fetch several origin branches in ONE git process (one SSH handshake). Branches in
 * cooldown or failure backoff are left out unless `force`; when the combined fetch fails
 * (e.g. one branch was deleted upstream) each branch is retried on its own so a dead
 * branch never blocks the others.
 */
export async function fetchOriginBranches(
	projectPath: string,
	branches: string[],
	timeoutMs: number = DEFAULT_FETCH_TIMEOUT_MS,
	options: FetchOptions = {},
): Promise<boolean> {
	const { force = false, priority = false } = options;
	const unique = [...new Set(branches)];
	if (unique.length === 0) return true;
	if (unique.length === 1) return fetchOrigin(projectPath, unique[0], timeoutMs, options);
	await reportCurrentPreparationStage("fetching-origin");

	const keyOf = (branch: string) => `${projectPath}:origin/${branch}`;
	const dueBranches = () => {
		const now = Date.now();
		return force
			? unique
			: unique.filter((b) => now - (fetchLastSuccess.get(keyOf(b)) ?? 0) >= FETCH_COOLDOWN_MS && !isInFailureBackoff(keyOf(b), now));
	};
	if (!force && isRemoteInBackoff(projectPath, "origin", Date.now())) {
		log.debug("fetchOrigin: skipping (remote unreachable backoff)", { projectPath, branches: unique });
		return false;
	}
	const due = dueBranches();
	const backedOff = force ? 0 : unique.filter((b) => isInFailureBackoff(keyOf(b), Date.now())).length;
	if (due.length === 0) return backedOff === 0;

	const groupKey = `${projectPath}:origin:${due.join(",")}`;
	const existing = fetchInFlight.get(groupKey);
	if (existing) return existing;

	let remoteGone = false;
	const combined: Promise<boolean> = enqueueFetchJob(projectPath, due.join(","), priority, async () => {
		const stillDue = dueBranches().filter((b) => due.includes(b));
		if (stillDue.length === 0) return true;
		if (!force && isRemoteInBackoff(projectPath, "origin", Date.now())) {
			remoteGone = true;
			return false;
		}
		const startedAt = performance.now();
		log.debug("Fetching remote", { projectPath, remote: "origin", branches: stillDue });
		const result = await runGitFetch(projectPath, "origin", [...stillDue, "--quiet"], timeoutMs);
		if (result.ok) {
			for (const b of stillDue) {
				fetchLastSuccess.set(keyOf(b), Date.now());
				fetchLastFailure.delete(keyOf(b));
			}
			remoteUnreachable.delete(`${projectPath}:origin`);
			log.debug("fetchOrigin finished", { projectPath, branches: stillDue, durationMs: Math.round(performance.now() - startedAt) });
		} else if (recordRemoteFailure(projectPath, "origin", result.stderr) !== null) {
			// Retrying each branch would only hit the same missing repository again.
			remoteGone = true;
			const at = Date.now();
			for (const b of stillDue) {
				fetchLastFailure.set(keyOf(b), { at, failures: (fetchLastFailure.get(keyOf(b))?.failures ?? 0) + 1, stderr: result.stderr });
			}
			log.warn("fetchOrigin (combined) failed: remote unreachable", { projectPath, branches: stillDue, stderr: result.stderr });
		} else {
			log.warn("fetchOrigin (combined) failed, retrying per branch", { projectPath, branches: stillDue, stderr: result.stderr });
		}
		return result.ok;
	});
	fetchInFlight.set(groupKey, combined);
	let ok: boolean;
	try {
		ok = await combined;
	} finally {
		fetchInFlight.delete(groupKey);
	}
	if (!ok && !remoteGone) {
		const results: boolean[] = [];
		for (const b of due) results.push(await fetchOrigin(projectPath, b, timeoutMs, options));
		ok = results.every(Boolean);
	}
	return ok && backedOff === 0;
}

/** Configured remote names, e.g. `["origin", "arditti"]`. Empty when git fails. */
export async function listRemotes(projectPath: string): Promise<string[]> {
	const result = await run(["git", "remote"], projectPath);
	if (!result.ok) return [];
	return result.stdout.split("\n").map((remote) => remote.trim()).filter(Boolean);
}

/**
 * True when `existingBranch` names a ref the local user did not author: a
 * remote-tracking branch (`origin/feature`) or a fork remote's branch
 * (`arditti/feat/x`, added by {@link fetchFork} for a cross-repo pull request).
 *
 * Answered from the remote LIST on purpose, never from `refs/remotes/<ref>`:
 * a merged pull request's branch is deleted upstream, and a ref check would then
 * quietly reclassify the task as the user's own work. Remotes outlive branches.
 */
export async function isForeignBranchRef(projectPath: string, existingBranch?: string | null): Promise<boolean> {
	const ref = existingBranch?.trim().replace(/^refs\/remotes\//, "");
	if (!ref) return false;
	const slash = ref.indexOf("/");
	if (slash <= 0) return false; // plain local branch name
	const remotes = await listRemotes(projectPath);
	// listRemotes folds git failures into []. A repo that produced a remote-qualified
	// ref cannot genuinely have zero remotes, so an empty answer means "could not
	// tell" — and an unknown provenance is treated as foreign, never as trusted.
	if (remotes.length === 0) return true;
	return remotes.includes(ref.slice(0, slash));
}

/**
 * The plain branch name behind a ref a task starts on: `origin/feat/x` and the
 * fork remote's `arditti/feat/x` both become `feat/x`, a local name is returned
 * untouched. Keyed off `refs/remotes/<ref>` existing rather than off the first
 * slash, because `feat/x` is itself a legal local branch name.
 */
export async function localBranchNameForRef(projectPath: string, ref: string): Promise<string> {
	const isRemoteRef = (await run(["git", "rev-parse", "--verify", "--quiet", `refs/remotes/${ref}`], projectPath)).ok;
	return isRemoteRef ? ref.slice(ref.indexOf("/") + 1) : ref;
}

/**
 * Who wrote the tip of a ref and what they called it — the fallback identity for
 * a review task whose branch has no pull request to name it. `%an` is the commit
 * author's own name, so a fork branch still names its real author.
 */
export async function refAuthorAndSubject(
	projectPath: string,
	ref: string,
): Promise<{ author: string | null; subject: string | null }> {
	const result = await run(["git", "log", "-1", "--format=%an%x00%s", ref], projectPath, { timeoutMs: 10_000 });
	if (!result.ok) return { author: null, subject: null };
	const [author, subject] = result.stdout.split("\0");
	return { author: author?.trim() || null, subject: subject?.trim() || null };
}

/** The non-origin remote that owns a remote-qualified compare ref (`arditti/feat/x`), else null. */
export async function forkRemoteOf(projectPath: string, branch: string): Promise<string | null> {
	const slash = branch.indexOf("/");
	if (slash <= 0) return null;
	const remote = branch.slice(0, slash);
	return remote !== "origin" && (await listRemotes(projectPath)).includes(remote) ? remote : null;
}

/**
 * Fetch the branch a task actually compares against. A fork-review base is
 * stored remote-qualified (`arditti/feat/x`) and resolves to
 * `refs/remotes/arditti/feat/x`, so fetching it from `origin` fails with
 * "couldn't find remote ref" and the comparison keeps using a frozen ref.
 * Route it to the remote that owns it; anything else is an origin branch.
 */
export async function fetchCompareRef(
	projectPath: string,
	branch: string,
	timeoutMs: number = DEFAULT_FETCH_TIMEOUT_MS,
	options: FetchOptions = {},
): Promise<boolean> {
	const forkRemote = await forkRemoteOf(projectPath, branch);
	if (forkRemote) {
		return fetchFromRemote(projectPath, forkRemote, branch.slice(forkRemote.length + 1), timeoutMs, options);
	}
	return fetchFromRemote(projectPath, "origin", branch, timeoutMs, options);
}

/** Is `ref` fully contained in `targetRef`? False when either ref is unresolvable. */
export async function isRefMergedInto(projectPath: string, ref: string, targetRef: string): Promise<boolean> {
	const result = await run(["git", "merge-base", "--is-ancestor", ref, targetRef], projectPath);
	return result.ok;
}

// `git pull --ff-only` intermittently dies with "fatal: Cannot fast-forward to
// multiple branches." — a transient race where a concurrent background fetch
// (see the fetchOrigin dedup machinery above) rewrites FETCH_HEAD between the
// pull's own fetch and merge steps, leaving several branches flagged for-merge.
// Re-running the pull re-fetches a clean FETCH_HEAD, so a single retry clears it.
const MULTIPLE_BRANCHES_FF_ERROR = /Cannot fast-forward to multiple branches/i;
const PULL_RETRY_DELAY_MS = 400;

export async function pullOrigin(
	projectPath: string,
	branch: string,
	opts?: { retryDelayMs?: number },
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
	const startedAt = performance.now();
	log.info("pullOrigin", { projectPath, branch });
	let result = await run(["git", "pull", "--ff-only", "origin", branch], projectPath);
	// One (and only one) retry, scoped to the multiple-branches fast-forward race.
	if (!result.ok && MULTIPLE_BRANCHES_FF_ERROR.test(result.stderr)) {
		const delayMs = opts?.retryDelayMs ?? PULL_RETRY_DELAY_MS;
		log.warn("pullOrigin: 'cannot fast-forward to multiple branches' — retrying once", {
			projectPath,
			branch,
			delayMs,
		});
		if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
		result = await run(["git", "pull", "--ff-only", "origin", branch], projectPath);
	}
	log.info("pullOrigin finished", {
		projectPath,
		branch,
		ok: result.ok,
		durationMs: Math.round(performance.now() - startedAt),
	});
	if (result.ok) {
		// A successful pull effectively refreshes the remote tracking branch too —
		// keep the fetch cache honest so immediate callers don't re-fetch.
		fetchLastSuccess.set(`${projectPath}:${branch}`, Date.now());
	}
	return result;
}

export async function getOriginUrl(projectPath: string): Promise<string | null> {
	const result = await run(["git", "remote", "get-url", "origin"], projectPath);
	return result.ok ? result.stdout : null;
}

/**
 * The sha a ref currently points at, or null when the ref is absent. Used to bake
 * an explicit `--force-with-lease=<branch>:<sha>` value: the bare form leases
 * against whatever remote-tracking ref is on disk, which may be stale, and a stale
 * lease silently overwrites a push nobody fetched.
 */
export async function resolveRef(repoPath: string, ref: string): Promise<string | null> {
	const result = await run(["git", "rev-parse", "--verify", "--quiet", `${ref}^{commit}`], repoPath);
	return result.ok && result.stdout ? result.stdout.trim() : null;
}

/**
 * Derive a fork URL from the origin URL by replacing the owner.
 * Supports both HTTPS and SSH formats:
 *   https://github.com/h0x91b/dev-3.0.git → https://github.com/yanive/dev-3.0.git
 *   git@github.com:h0x91b/dev-3.0.git → git@github.com:yanive/dev-3.0.git
 */
export function deriveForkUrl(originUrl: string, forkOwner: string): string | null {
	// HTTPS: https://github.com/OWNER/REPO.git
	const httpsMatch = originUrl.match(/^(https?:\/\/[^/]+\/)([^/]+)(\/[^/]+)$/);
	if (httpsMatch) {
		return `${httpsMatch[1]}${forkOwner}${httpsMatch[3]}`;
	}
	// SSH: git@github.com:OWNER/REPO.git
	const sshMatch = originUrl.match(/^([^@]+@[^:]+:)([^/]+)(\/[^/]+)$/);
	if (sshMatch) {
		return `${sshMatch[1]}${forkOwner}${sshMatch[3]}`;
	}
	return null;
}

/**
 * Add a fork remote and fetch a specific branch from it.
 * Returns true if the branch was successfully fetched.
 */
export async function fetchFork(
	projectPath: string,
	forkOwner: string,
	branchName: string,
): Promise<boolean> {
	const originUrl = await getOriginUrl(projectPath);
	if (!originUrl) {
		log.warn("fetchFork: could not determine origin URL", { projectPath });
		return false;
	}

	const forkUrl = deriveForkUrl(originUrl, forkOwner);
	if (!forkUrl) {
		log.warn("fetchFork: could not derive fork URL", { originUrl, forkOwner });
		return false;
	}

	// Check if remote already exists
	const remoteCheck = await run(["git", "remote", "get-url", forkOwner], projectPath);
	if (!remoteCheck.ok) {
		// Add the remote
		log.info("Adding fork remote", { forkOwner, forkUrl });
		const addResult = await run(["git", "remote", "add", forkOwner, forkUrl], projectPath);
		if (!addResult.ok) {
			log.error("Failed to add fork remote", { stderr: addResult.stderr });
			return false;
		}
	}

	// Fetch the specific branch
	const remoteTrackingRef = `refs/remotes/${forkOwner}/${branchName}`;
	const fetchRefspec = `+refs/heads/${branchName}:${remoteTrackingRef}`;
	log.info("Fetching fork branch", { forkOwner, branchName, remoteTrackingRef });
	// Terminal prompts are already off; suppress graphical credential prompts too.
	const fetchResult = await runGitFetch(projectPath, forkOwner, [fetchRefspec, "--quiet"], DEFAULT_FETCH_TIMEOUT_MS, {
		GIT_ASKPASS: "",
		GCM_INTERACTIVE: "Never",
	});
	if (!fetchResult.ok) {
		log.warn("fetchFork: failed to fetch branch", { forkOwner, branchName, stderr: fetchResult.stderr });
		return false;
	}

	return true;
}

/** Remove fetch cache for a specific project path (call on project deletion). */
export function removeFetchCache(projectPath: string): void {
	for (const key of fetchInFlight.keys()) {
		if (key.startsWith(projectPath + ":")) fetchInFlight.delete(key);
	}
	for (const key of fetchLastSuccess.keys()) {
		if (key.startsWith(projectPath + ":")) fetchLastSuccess.delete(key);
	}
	for (const key of fetchLastFailure.keys()) {
		if (key.startsWith(projectPath + ":")) fetchLastFailure.delete(key);
	}
	fetchProjectQueue.delete(projectPath);
}

/** Reset fetch dedup state — for tests only. */
export function _resetFetchState(): void {
	fetchInFlight.clear();
	fetchLastSuccess.clear();
	fetchLastFailure.clear();
	remoteUnreachable.clear();
	fetchProjectQueue.clear();
}

/**
 * Is there a commit both `ref` and HEAD descend from? Everything the git bar
 * shows about a branch is measured from that fork point, so its absence is a
 * fact the caller has to know rather than paper over.
 *
 * A local clone that is shallow (or grafted) is the way this happens in
 * practice: truncated history hides the common ancestor, and then the two
 * commands that ask for it diverge in the worst possible way — `git diff
 * ref...HEAD` dies with "no merge base", while `git rev-list --count
 * --left-right ref...HEAD` silently degrades to the FULL symmetric difference
 * and answers with the size of each side's whole history. Arseny's bar read
 * "1889 ahead · 6 behind" for a branch that was 2 ahead of a 1894-commit main.
 */
async function hasMergeBase(worktreePath: string, ref: string): Promise<boolean> {
	const result = await run(["git", "merge-base", ref, "HEAD"], worktreePath);
	return result.ok && result.stdout.length > 0;
}

export async function getBranchStatus(
	worktreePath: string,
	baseBranch: string,
): Promise<{ ahead: number; behind: number; baseUnreachable: boolean }> {
	const result = await run(
		["git", "rev-list", "--count", "--left-right", `${baseBranch}...HEAD`],
		worktreePath,
	);
	if (!result.ok) {
		log.warn("getBranchStatus failed", { stderr: result.stderr });
		return { ahead: 0, behind: 0, baseUnreachable: false };
	}
	// Output is "behind\tahead" (left = remote, right = local)
	const parts = result.stdout.split("\t");
	const behind = parseInt(parts[0], 10) || 0;
	const ahead = parseInt(parts[1], 10) || 0;
	// The probe never misses: with no fork point both sides are the whole history
	// of their end, so both are necessarily non-zero. Skipping it when either is
	// zero costs nothing in accuracy and spares the extra spawn on every poll of
	// a branch that is purely ahead or purely behind.
	if (ahead > 0 && behind > 0 && !await hasMergeBase(worktreePath, baseBranch)) {
		log.warn("getBranchStatus: no merge base — reporting the counts as unknown", {
			worktreePath, baseBranch, degradedAhead: ahead, degradedBehind: behind,
		});
		return { ahead: 0, behind: 0, baseUnreachable: true };
	}
	return { behind, ahead, baseUnreachable: false };
}

/**
 * True only when `git status` positively reports nothing to commit — a failed
 * status is not "clean". Untracked files and submodules are forced on so a
 * user's `status.showUntrackedFiles=no` cannot hide what `ls-files` would count.
 * Callers skip worktree `git diff` on a clean answer: that diff takes index.lock
 * to refresh stat-only changes, and `--no-optional-locks` cannot stop it.
 */
async function isWorktreeKnownClean(worktreePath: string): Promise<boolean> {
	const result = await run(
		["git", "status", "--porcelain", "--untracked-files=normal", "--ignore-submodules=none"],
		worktreePath,
	);
	return result.ok && result.stdout.trim().length === 0;
}

export async function getUncommittedChanges(
	worktreePath: string,
): Promise<{ insertions: number; deletions: number }> {
	if (await isWorktreeKnownClean(worktreePath)) return { insertions: 0, deletions: 0 };
	return traceJob("uncommitted lines", () => countUncommittedChanges(worktreePath));
}

/** An unfinished last line counts too. */
function lineCount(bytes: Buffer): number {
	let lines = bytes[bytes.length - 1] === 0x0a ? 0 : 1;
	for (let at = bytes.indexOf(0x0a); at >= 0; at = bytes.indexOf(0x0a, at + 1)) lines++;
	return lines;
}

async function countUncommittedChanges(
	worktreePath: string,
): Promise<{ insertions: number; deletions: number }> {
	// Tracked file changes (staged + unstaged)
	const trackedResult = await run(
		["git", "diff", "--numstat", ...RENAME_DETECTION_ARGS, "HEAD"],
		worktreePath,
	);

	let insertions = 0;
	let deletions = 0;

	if (trackedResult.ok && trackedResult.stdout.trim()) {
		for (const line of trackedResult.stdout.trim().split("\n")) {
			const [ins, del] = line.split("\t");
			// Binary files show "-" instead of numbers
			if (ins !== "-") insertions += parseInt(ins, 10) || 0;
			if (del !== "-") deletions += parseInt(del, 10) || 0;
		}
	}

	// Untracked files — count lines for text files only, skip binary
	const untrackedResult = await run(
		["git", "ls-files", "--others", "--exclude-standard"],
		worktreePath,
	);
	if (untrackedResult.ok && untrackedResult.stdout.trim()) {
		const files = untrackedResult.stdout.trim().split("\n");
		for (const file of files) {
			try {
				const bunFile = Bun.file(`${worktreePath}/${file}`);
				const size = bunFile.size;

				// Skip empty files and files larger than 1 MB (likely binary or generated)
				if (size === 0 || size > 1_048_576) continue;

				// Bytes, not text: Bun decodes a binary file on this thread at 140 MB/s, and a folder of screenshots froze the app.
				const content = await readFile(`${worktreePath}/${file}`);
				if (isProbablyBinary(content)) continue;
				insertions += lineCount(content);
			} catch {
				// File might have been deleted between listing and reading
			}
		}
	}

	return { insertions, deletions };
}

export async function getBranchDiffStats(
	worktreePath: string,
	ref: string,
): Promise<{ files: number; insertions: number; deletions: number; fileStats: Array<{ path: string; insertions: number; deletions: number }> }> {
	const result = await run(["git", "diff", "--numstat", ...RENAME_DETECTION_ARGS, `${ref}...HEAD`], worktreePath);
	if (!result.ok || !result.stdout.trim()) {
		return { files: 0, insertions: 0, deletions: 0, fileStats: [] };
	}
	// numstat lines: "<added>\t<removed>\t<path>" — added/removed are "-" for binary.
	// Renames render as "added\tremoved\told => new" or with {old => new} brace syntax.
	const fileStats: Array<{ path: string; insertions: number; deletions: number }> = [];
	let totalInsertions = 0;
	let totalDeletions = 0;
	for (const line of result.stdout.split("\n")) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		const parts = trimmed.split("\t");
		if (parts.length < 3) continue;
		const added = parts[0] === "-" ? 0 : parseInt(parts[0], 10);
		const removed = parts[1] === "-" ? 0 : parseInt(parts[1], 10);
		if (!Number.isFinite(added) || !Number.isFinite(removed)) continue;
		// For renamed files, prefer the new path. Strip "{old => new}" arrow notation.
		let path = parts.slice(2).join("\t");
		const arrowMatch = path.match(/^(.*)\{(.+?) => (.+?)\}(.*)$/);
		if (arrowMatch) {
			path = `${arrowMatch[1]}${arrowMatch[3]}${arrowMatch[4]}`;
		} else if (path.includes(" => ")) {
			const [, after] = path.split(" => ");
			if (after) path = after;
		}
		fileStats.push({ path, insertions: added, deletions: removed });
		totalInsertions += added;
		totalDeletions += removed;
	}
	return {
		files: fileStats.length,
		insertions: totalInsertions,
		deletions: totalDeletions,
		fileStats,
	};
}

const PATCH_ID_CMD = ["git", "patch-id", "--stable"];
// git patch-id keys each patch by the commit line preceding it; a raw `git diff`
// has none, so we synthesise a zero SHA header.
const FAKE_COMMIT_HEADER = new TextEncoder().encode(`commit ${"0".repeat(40)}\n\n`);

/**
 * Reflog messages that mean "this branch produced a commit of its own". A branch
 * that only ever moved by `branch:`/`checkout:`/`reset:` entries never did.
 *
 * `rebase` is deliberately absent: its finish entry records the tip the branch
 * was replayed onto, which for an empty branch is the base itself — proof of
 * nothing. A rebase that kept real commits still leaves its `commit:` entries.
 * A fast-forward entry is excluded: its tip is a base commit, not the branch's work.
 */
const WORK_PRODUCING_REFLOG_RE = /^(commit|merge|cherry-pick|am|revert|pull|applypatch)\b/;
const FAST_FORWARD_REFLOG_RE = /^(merge|pull)\b.*: Fast-forward( \(no commit created; -m option ignored\))?$/;
/** How many distinct reflog tips to ancestry-test before giving up. */
const REFLOG_PROOF_LIMIT = 10;

/**
 * Positive proof that a branch with **no commits of its own** against `ref` got
 * there by having its work merged, rather than by never having written any.
 *
 * Both states are the same graph — HEAD is an ancestor of `ref` either way — so
 * only history outside the graph can tell them apart. The branch's own reflog
 * is that history: a tip it once committed (or rebased/cherry-picked) that is
 * now contained in `ref` is work that landed. A brand-new branch has only its
 * `branch: Created from ...` entry and yields nothing. A pruned or foreign
 * reflog yields nothing either, which errs toward "not merged" on purpose.
 *
 * The graph still answers one case on its own: a plain (non-fast-forward) merge
 * leaves a merge commit in `ref` whose parent is our HEAD, and that holds even
 * for a branch this machine never committed on (a PR-review checkout).
 *
 * No `gh` call here — callers own their own PR proof, and this runs on every
 * poll of every fresh task.
 */
async function isMergedWithoutOwnCommits(worktreePath: string, ref: string): Promise<boolean> {
	const [headShaResult, branchResult] = await Promise.all([
		run(["git", "rev-parse", "HEAD"], worktreePath),
		run(["git", "rev-parse", "--abbrev-ref", "HEAD"], worktreePath),
	]);
	if (!headShaResult.ok || !headShaResult.stdout) return false;
	const headSha = headShaResult.stdout;
	assertSafeRef(headSha, "headSha");
	assertSafeRef(ref, "ref");

	// A merge commit in `ref` that has HEAD as one of its parents.
	const mergesResult = await run(
		["git", "rev-list", "--merges", "--parents", "--max-count=500", `${headSha}..${ref}`],
		worktreePath,
	);
	if (mergesResult.ok && mergesResult.stdout) {
		for (const line of mergesResult.stdout.split("\n")) {
			if (line.split(" ").slice(1).includes(headSha)) {
				log.info("isContentMergedInto", { ref, method: "merge-commit-parent", merged: true });
				return true;
			}
		}
	}

	const branch = branchResult.ok ? branchResult.stdout : "";
	if (!branch || branch === "HEAD") return false;
	assertSafeRef(branch, "branch");
	const reflogResult = await run(
		["git", "log", "-g", "--format=%H%x09%gs", "--max-count=200", `refs/heads/${branch}`],
		worktreePath,
	);
	if (!reflogResult.ok || !reflogResult.stdout) return false;

	const tips: string[] = [];
	for (const line of reflogResult.stdout.split("\n")) {
		const [sha, message = ""] = line.split("\t");
		if (!sha || !WORK_PRODUCING_REFLOG_RE.test(message) || FAST_FORWARD_REFLOG_RE.test(message)) continue;
		if (!tips.includes(sha)) tips.push(sha);
		if (tips.length >= REFLOG_PROOF_LIMIT) break;
	}
	for (const tip of tips) {
		assertSafeRef(tip, "reflogTip");
		if ((await run(["git", "merge-base", "--is-ancestor", tip, ref], worktreePath)).ok) {
			log.info("isContentMergedInto", { ref, method: "reflog-tip", tip, merged: true });
			return true;
		}
	}
	log.info("isContentMergedInto", { ref, method: "no-own-commits", merged: false });
	return false;
}

/**
 * The commit `ref`'s first-parent line held as of `at`, by committer date: the base
 * as it stood at that moment, including what was not fetched yet. Null when none.
 */
export async function commitOnRefAsOf(worktreePath: string, ref: string, at: Date): Promise<string | null> {
	assertSafeRef(ref, "ref");
	const result = await run(["git", "rev-list", "-1", "--first-parent", `--before=${Math.floor(at.getTime() / 1000)}`, ref], worktreePath);
	if (!result.ok) return null;
	return result.stdout.trim() || null;
}

export async function isContentMergedInto(
	worktreePath: string,
	ref: string,
	project?: Pick<Project, "githubAuthHost" | "githubAuthLogin">,
): Promise<boolean> {
	// A branch with nothing of its own against `ref` makes every content strategy
	// below trivially say "merged" — which is how a brand-new task branch that had
	// not written a line got a "Branch merged → complete the task?" prompt. Ask
	// for positive proof instead of reading the empty diff as a delivered merge.
	const aheadResult = await run(["git", "rev-list", "--count", `${ref}..HEAD`], worktreePath);
	if (aheadResult.ok && aheadResult.stdout === "0") {
		return await isMergedWithoutOwnCommits(worktreePath, ref);
	}

	// Strategy 1: merge-tree comparison.
	// Compute a hypothetical merge of ref and HEAD. If the resulting tree
	// matches ref's tree, all of HEAD's changes are already incorporated —
	// regardless of how they got there (squash, rebase, cherry-pick, etc.).
	// This handles cases where main diverged BEFORE the squash merge with
	// overlapping changes to the same files (which breaks patch-id matching).
	const [mergeTreeResult, refTreeResult] = await Promise.all([
		run(["git", "merge-tree", "--write-tree", ref, "HEAD"], worktreePath),
		run(["git", "rev-parse", `${ref}^{tree}`], worktreePath),
	]);

	if (mergeTreeResult.ok && refTreeResult.ok && mergeTreeResult.stdout === refTreeResult.stdout) {
		log.info("isContentMergedInto", { ref, method: "merge-tree", merged: true });
		return true;
	}

	// Strategy 2: patch-id comparison (fallback).
	// merge-tree can report conflicts when main has additional changes to the
	// same files AFTER the squash merge (add/add conflicts). In that case,
	// fall back to patch-id matching which handles post-merge divergence well.
	//
	// IMPORTANT: We stream git log -p directly into git patch-id via runGitPipe
	// (no shell) to avoid reading multi-MB patch output into JS memory.
	const mergeBaseResult = await run(["git", "merge-base", ref, "HEAD"], worktreePath);
	if (!mergeBaseResult.ok) return false;
	const mergeBase = mergeBaseResult.stdout;

	// Check if there are any task changes at all (lightweight --stat check)
	const taskStatResult = await run(["git", "diff", "--shortstat", mergeBase, "HEAD"], worktreePath);
	if (!taskStatResult.ok || !taskStatResult.stdout) return true; // no task changes

	// Validate refs before use — mergeBase is a SHA from git merge-base, ref is
	// origin/<baseBranch> from project config. Nothing below goes through a
	// shell, but a ref starting with "-" would still be read as a git option.
	assertSafeRef(mergeBase, "mergeBase");
	assertSafeRef(ref, "ref");

	const [combinedPatchIdResult, taskPatchIdsResult, mainPatchIdsResult] = await Promise.all([
		// Combined diff as a single patch-id (for squash merge detection).
		// We prepend a fake commit header so git patch-id can parse it.
		runGitPipe(["git", "diff", mergeBase, "HEAD"], PATCH_ID_CMD, worktreePath, {
			prefix: FAKE_COMMIT_HEADER,
		}),
		// Per-commit patch-ids from the task branch (capped to prevent unbounded memory)
		runGitPipe(
			["git", "log", "-p", "--no-merges", "--max-count=500", `${mergeBase}..HEAD`],
			PATCH_ID_CMD,
			worktreePath,
		),
		// Per-commit patch-ids from the base branch (capped to prevent unbounded memory)
		runGitPipe(
			["git", "log", "-p", "--no-merges", "--max-count=500", `${mergeBase}..${ref}`],
			PATCH_ID_CMD,
			worktreePath,
		),
	]);

	if (!mainPatchIdsResult.ok || !mainPatchIdsResult.stdout) return false;

	const mainPatchIds = new Set(
		mainPatchIdsResult.stdout
			.split("\n")
			.map((line) => line.split(" ")[0])
			.filter(Boolean),
	);

	const combinedPatchId = combinedPatchIdResult.stdout.split(" ")[0];
	const squashMerged = Boolean(combinedPatchId) && mainPatchIds.has(combinedPatchId);

	const taskIndividualPatchIds = taskPatchIdsResult.stdout
		.split("\n")
		.map((line) => line.split(" ")[0])
		.filter(Boolean);
	const rebaseMerged =
		taskIndividualPatchIds.length > 0 && taskIndividualPatchIds.every((id) => mainPatchIds.has(id));

	if (squashMerged || rebaseMerged) {
		log.info("isContentMergedInto", { ref, mergeBase, method: "patch-id", squashMerged, rebaseMerged, merged: true });
		return true;
	}

	// Strategy 3: GitHub PR status check.
	// When both local strategies fail (main diverged before AND after the squash
	// on the same files), ask GitHub directly if a merged PR exists for this branch.
	// This is the definitive source of truth for GitHub-hosted repos.
	if (await isBranchMergedViaGitHubPR(worktreePath, project)) {
		return true;
	}

	log.info("isContentMergedInto", { ref, mergeBase, merged: false });
	return false;
}

// CRITICAL: a merged PR matching the head branch *name* is NOT enough. Branch
// names get reused — a previously merged PR can coexist with brand-new unmerged
// work pushed to the same branch, or an open PR for the same head. This bites
// PR-review tasks especially. We only trust the merged-PR signal when the PR's
// merged head commit (headRefOid) equals the current local HEAD; in every
// GitHub merge method (merge/squash/rebase) the head ref tip is left untouched,
// so a genuine merge always satisfies this, while stale/reused-name PRs do not.
export async function isBranchMergedViaGitHubPR(
	worktreePath: string,
	project?: Pick<Project, "githubAuthHost" | "githubAuthLogin">,
): Promise<boolean> {
	const [branchResult, headShaResult] = await Promise.all([
		run(["git", "rev-parse", "--abbrev-ref", "HEAD"], worktreePath),
		run(["git", "rev-parse", "HEAD"], worktreePath),
	]);
	if (!branchResult.ok || !branchResult.stdout || !headShaResult.ok || !headShaResult.stdout) {
		return false;
	}
	// Detached HEAD has no branch name to match PRs against.
	if (branchResult.stdout === "HEAD") return false;

	const headSha = headShaResult.stdout.trim();
	try {
		const ghResult = project
			? await runGitHubRead(
				project,
				worktreePath,
				["pr", "list", "--head", branchResult.stdout, "--state", "merged", "--json", "number,headRefOid", "--limit", "1"],
			)
			: await run(
				["gh", "pr", "list", "--head", branchResult.stdout, "--state", "merged", "--json", "number,headRefOid", "--limit", "1"],
				worktreePath,
			);
		if (ghResult.ok && ghResult.stdout) {
			try {
				const prs = JSON.parse(ghResult.stdout);
				if (Array.isArray(prs) && prs.length > 0) {
					const pr = prs[0];
					if (pr?.headRefOid && pr.headRefOid === headSha) {
						log.info("isBranchMergedViaGitHubPR", { method: "github-pr", pr: pr.number, merged: true });
						return true;
					}
					log.info("isBranchMergedViaGitHubPR", {
						method: "github-pr",
						pr: pr?.number,
						headRefOid: pr?.headRefOid,
						headSha,
						merged: false,
						reason: "merged PR head does not match current HEAD",
					});
				}
			} catch { /* ignore parse errors */ }
		}
	} catch {
		// Ignore gh lookup/auth failures and report not-merged.
	}
	return false;
}

export async function canRebaseCleanly(
	worktreePath: string,
	baseBranch: string,
): Promise<boolean> {
	const result = await run(
		["git", "merge-tree", "--write-tree", `${baseBranch}`, "HEAD"],
		worktreePath,
	);
	return result.ok;
}

export async function getUnpushedCount(
	worktreePath: string,
	branchName: string,
): Promise<number> {
	if (!branchName) return 0;

	// Check if the remote tracking branch exists
	const ref = await run(
		["git", "rev-parse", "--verify", "--quiet", `origin/${branchName}`],
		worktreePath,
	);
	if (!ref.ok) return -1; // sentinel: branch was never pushed

	// Count commits in HEAD but not in origin/<branchName>
	const result = await run(
		["git", "rev-list", "--count", `origin/${branchName}..HEAD`],
		worktreePath,
	);
	if (!result.ok) return 0;
	return parseInt(result.stdout, 10) || 0;
}

/**
 * Commits that exist on no remote — the honest answer to "what would deleting
 * this worktree destroy". Same -1/0/N contract as {@link getUnpushedCount}, and
 * the same answer whenever `origin/<branch>` exists.
 *
 * The name-based check alone called preserved work lost: `git push origin
 * HEAD:other-name` leaves no `origin/<branch>`, so a branch whose every commit
 * is on the remote reported the never-pushed sentinel (issue #1545). Fall back
 * to reachability from ANY remote ref — a fork or a configured upstream counts,
 * because both are remote refs. A repo with no remote refs at all preserves
 * nothing, and there the reachability count is the whole history, so it stays
 * -1 exactly as before.
 *
 * Anything not fully preserved keeps the -1 sentinel rather than a partial
 * count: the loss warning must stay loud, and only the provably-safe case is
 * allowed to go quiet.
 *
 * Deliberately separate from {@link getUnpushedCount}: merge detection and PR
 * polling ask the name-based question on purpose, and -1 is what keeps a
 * brand-new branch out of their content-merge path.
 */
export async function getUnpreservedCount(
	worktreePath: string,
	branchName: string,
): Promise<number> {
	const named = await getUnpushedCount(worktreePath, branchName);
	if (named >= 0) return named;

	const anywhere = await run(
		["git", "rev-list", "--count", "HEAD", "--not", "--remotes"],
		worktreePath,
	);
	if (!anywhere.ok) return -1;
	return parseInt(anywhere.stdout, 10) === 0 ? 0 : -1;
}

/**
 * Bound for the reachability sweep below. Measured on a synthetic 500k-commit,
 * 35k-ref repo: 86-93ms with no commit-graph, 38ms with one. This is ~20x that
 * worst case, and stays well inside the completion dialog's own 4s confirm gate.
 */
const PRESERVATION_SWEEP_TIMEOUT_MS = 2000;

/**
 * Does any ref OTHER than this task's own branch still reach HEAD? That is the
 * real question behind "will be lost": completing a task deletes the worktree and
 * `refs/heads/<branchName>`, so commits that a local branch, a tag or a
 * remote-tracking ref also reaches survive it untouched.
 *
 * Answered from refs already on disk, never the network — this runs in front of
 * the completion dialog. Remote-tracking refs are deliberately NOT excluded:
 * `removeWorktree` deletes only the local branch, so `origin/<branch>` outlives
 * the task.
 *
 * `--exclude` takes the name with `refs/heads/` ALREADY STRIPPED and applies only
 * to the `--branches` that follows it. Spelling it `refs/heads/<branch>` matches
 * nothing, which silently leaves the branch in the negative set and makes HEAD
 * answer for itself — every branch then reads as preserved.
 *
 * False is the answer to every doubt: a failed or timed-out `git`, an unknown
 * branch name (a detached HEAD leaves nothing to exclude), and a repo with no
 * other refs all report "not preserved". This flag's only power is to make a
 * data-loss warning quieter, so unproven must never read as safe.
 */
export async function isPreservedOutsideBranch(
	worktreePath: string,
	branchName: string,
): Promise<boolean> {
	if (!branchName) return false;

	const result = await run(
		[
			"git", "rev-list", "--count", "HEAD", "--not",
			`--exclude=${branchName}`, "--branches", "--remotes", "--tags",
		],
		worktreePath,
		{ timeoutMs: PRESERVATION_SWEEP_TIMEOUT_MS },
	);
	if (!result.ok) {
		log.warn("isPreservedOutsideBranch failed — treating the branch as unpreserved", {
			worktreePath, branchName, stderr: result.stderr,
		});
		return false;
	}
	const unreachable = parseInt(result.stdout, 10);
	return unreachable === 0;
}

export async function getBehindOriginCount(
	worktreePath: string,
	branchName: string,
): Promise<number> {
	if (!branchName) return 0;

	const ref = await run(
		["git", "rev-parse", "--verify", "--quiet", `origin/${branchName}`],
		worktreePath,
	);
	if (!ref.ok) return 0;

	// Count commits in origin/<branchName> but not in HEAD
	const result = await run(
		["git", "rev-list", "--count", `HEAD..origin/${branchName}`],
		worktreePath,
	);
	if (!result.ok) return 0;
	return parseInt(result.stdout, 10) || 0;
}

/**
 * Full messages of the commits this branch adds on top of `baseRef`, oldest
 * first. Feeds the squash-merge commit message, so it reads `%B` (subject AND
 * body) and separates records with NUL — a commit body contains blank lines and
 * anything printable, so no textual delimiter is safe.
 *
 * An unresolvable `baseRef` yields `[]` rather than the whole history: the caller
 * then falls back to the task title, which is far better than pasting every
 * commit message in the repo into one subject.
 *
 * `--no-merges` drops "Merge branch 'main' into feature" — it describes an
 * integration step, never the work being landed.
 */
export async function listBranchCommitMessages(
	worktreePath: string,
	baseRef: string,
): Promise<string[]> {
	const mergeBase = await run(["git", "merge-base", baseRef, "HEAD"], worktreePath);
	if (!mergeBase.ok || !mergeBase.stdout) return [];
	const log = await run(
		["git", "log", "--reverse", "--no-merges", "--format=%B%x00", `${mergeBase.stdout}..HEAD`],
		worktreePath,
	);
	if (!log.ok) return [];
	return log.stdout.split("\0").map((m) => m.trim()).filter((m) => m.length > 0);
}

export async function getUpstreamRef(
	worktreePath: string,
): Promise<string | null> {
	const result = await run(
		["git", "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"],
		worktreePath,
	);
	return result.ok && result.stdout ? result.stdout : null;
}

/**
 * Number of commits that belong to this branch — i.e. commits reachable from
 * HEAD but not from the base branch. Used to clamp `recent` mode's `HEAD~N` so
 * it never reaches into base-branch history. Purely local: prefers the already
 * on-disk `origin/<base>` remote-tracking ref (populated at worktree creation),
 * then the local base branch, and finally the full HEAD history as a floor so a
 * detached or origin-less repo still gets a sane clamp instead of erroring.
 */
async function getBranchCommitCount(
	worktreePath: string,
	compareRef: string,
	baseBranch: string,
): Promise<number> {
	for (const ref of [compareRef, baseBranch]) {
		if (!ref) continue;
		const mergeBase = await run(["git", "merge-base", ref, "HEAD"], worktreePath);
		if (!mergeBase.ok || !mergeBase.stdout) continue;
		const count = await run(
			["git", "rev-list", "--count", `${mergeBase.stdout}..HEAD`],
			worktreePath,
		);
		if (count.ok) return parseInt(count.stdout, 10) || 0;
	}
	// No usable base ref (origin-less test repo, orphaned branch): clamp to the
	// full first-parent history so `HEAD~N` can never step before the root commit.
	const total = await run(["git", "rev-list", "--count", "HEAD"], worktreePath);
	return total.ok ? parseInt(total.stdout, 10) || 0 : 0;
}

export async function getTaskDiff(
	worktreePath: string,
	mode: TaskDiffMode,
	options: {
		baseBranch: string;
		compareRef?: string;
		compareLabel?: string;
		count?: number;
	},
): Promise<TaskDiffResponse> {
	const defaultCompareRef = options.compareRef || `origin/${options.baseBranch}`;
	const defaultCompareLabel = options.compareLabel || defaultCompareRef;

	if (mode === "recent") {
		// Requested N, floored at 1, then clamped to the branch's own commit count
		// so we never diff into base-branch history. `HEAD~effective..HEAD` is a
		// direct first-parent range, so a two-dot diff is exact here (no merge-base
		// gymnastics). effective === 0 → `HEAD~0..HEAD` is naturally empty.
		const requested = Math.max(1, Math.floor(options.count ?? 1));
		const branchCommitCount = await getBranchCommitCount(worktreePath, defaultCompareRef, options.baseBranch);
		const effective = Math.min(requested, branchCommitCount);
		const oldRef = `HEAD~${effective}`;
		const entries = await listDiffEntries(worktreePath, [oldRef, "HEAD"]);
		const [summary, numstat] = await Promise.all([
			getDiffShortStat(worktreePath, [oldRef, "HEAD"]),
			getNumstat(worktreePath, [oldRef, "HEAD"]),
		]);
		const filesResult = await buildTaskDiffFiles(
			worktreePath,
			entries,
			{ kind: "ref", ref: oldRef },
			{ kind: "ref", ref: "HEAD" },
			numstat,
		);
		return {
			mode,
			compareRef: effective > 0 ? oldRef : null,
			compareLabel: oldRef,
			fallbackReason: null,
			recentCount: effective,
			summary: {
				files: entries.length,
				insertions: summary.insertions,
				deletions: summary.deletions,
			},
			...filesResult,
		};
	}

	if (mode === "uncommitted") {
		const clean = await isWorktreeKnownClean(worktreePath);
		const [entries, untrackedEntries, summary, numstat] = clean
			? [[], [], { insertions: 0, deletions: 0 }, new Map<string, DiffStat>()]
			: await Promise.all([
				listDiffEntries(worktreePath, ["HEAD"]),
				listUntrackedEntries(worktreePath),
				countUncommittedChanges(worktreePath),
				getNumstat(worktreePath, ["HEAD"]),
			]);
		const allEntries = [...entries, ...untrackedEntries];
		const filesResult = await buildTaskDiffFiles(
			worktreePath,
			allEntries,
			{ kind: "ref", ref: "HEAD" },
			{ kind: "worktree" },
			numstat,
		);
		return {
			mode,
			compareRef: null,
			compareLabel: "Working tree",
			fallbackReason: null,
			recentCount: null,
			summary: {
				files: allEntries.length,
				insertions: summary.insertions,
				deletions: summary.deletions,
			},
			...filesResult,
		};
	}

	/**
	 * Two ways a comparison never happens, both arriving here as an empty diff —
	 * "no changes to show" for a question nobody answered. A compare ref that is
	 * not in the repo makes `git diff` fail; so does a ref that exists but shares
	 * no ancestor with HEAD (`fatal: ...: no merge base`, typically a shallow
	 * clone). Checked only when the diff came back empty, so the normal path pays
	 * nothing.
	 */
	const withMissingRefCheck = async (result: TaskDiffResponse): Promise<TaskDiffResponse> => {
		if (result.files.length > 0 || result.skippedFiles.length > 0 || result.summary.files > 0) return result;
		const empty = { files: 0, insertions: 0, deletions: 0 };
		if (!await refExists(worktreePath, defaultCompareRef)) {
			return { ...result, fallbackReason: "missing-compare-ref", summary: empty };
		}
		if (!await hasMergeBase(worktreePath, defaultCompareRef)) {
			return { ...result, fallbackReason: "no-merge-base", summary: empty };
		}
		return result;
	};

	if (mode === "unpushed") {
		const upstreamRef = await getUpstreamRef(worktreePath);
		if (upstreamRef) {
			// Compare HEAD against the merge-base with the upstream (three-dot
			// semantics), not the upstream tip directly. A two-dot
			// `upstream..HEAD` diff also surfaces commits the upstream gained
			// independently of HEAD — after a rebase, a force-push, or when the
			// upstream tracks the base branch and the base has advanced — as
			// reversed hunks, i.e. "changes that aren't mine". The merge-base
			// shows only what HEAD added. Mirrors the no-upstream fallback below.
			const mergeBaseResult = await run(
				["git", "merge-base", upstreamRef, "HEAD"],
				worktreePath,
			);
			const oldRef = mergeBaseResult.ok && mergeBaseResult.stdout
				? mergeBaseResult.stdout
				: upstreamRef;
			const entries = await listDiffEntries(worktreePath, [oldRef, "HEAD"]);
			const [summary, numstat] = await Promise.all([
				getDiffShortStat(worktreePath, [oldRef, "HEAD"]),
				getNumstat(worktreePath, [oldRef, "HEAD"]),
			]);
			const filesResult = await buildTaskDiffFiles(
				worktreePath,
				entries,
				{ kind: "ref", ref: oldRef },
				{ kind: "ref", ref: "HEAD" },
				numstat,
			);
			return {
				mode,
				compareRef: upstreamRef,
				compareLabel: upstreamRef,
				fallbackReason: null,
				recentCount: null,
				summary: {
					...summary,
					files: entries.length,
				},
				...filesResult,
			};
		}

		const branchEntries = await listDiffEntries(worktreePath, [`${defaultCompareRef}...HEAD`]);
		const [summary, numstat] = await Promise.all([
			getBranchDiffStats(worktreePath, defaultCompareRef),
			getNumstat(worktreePath, [`${defaultCompareRef}...HEAD`]),
		]);
		const filesResult = await buildTaskDiffFiles(
			worktreePath,
			branchEntries,
			{ kind: "ref", ref: defaultCompareRef },
			{ kind: "ref", ref: "HEAD" },
			numstat,
		);
		return withMissingRefCheck({
			mode,
			compareRef: defaultCompareRef,
			compareLabel: defaultCompareLabel,
			fallbackReason: "no-upstream",
			recentCount: null,
			summary: {
				files: branchEntries.length,
				insertions: summary.insertions,
				deletions: summary.deletions,
			},
			...filesResult,
		});
	}

	const branchEntries = await listDiffEntries(worktreePath, [`${defaultCompareRef}...HEAD`]);
	const [summary, numstat] = await Promise.all([
		getBranchDiffStats(worktreePath, defaultCompareRef),
		getNumstat(worktreePath, [`${defaultCompareRef}...HEAD`]),
	]);
	const filesResult = await buildTaskDiffFiles(
		worktreePath,
		branchEntries,
		{ kind: "ref", ref: defaultCompareRef },
		{ kind: "ref", ref: "HEAD" },
		numstat,
	);
	return withMissingRefCheck({
		mode,
		compareRef: defaultCompareRef,
		compareLabel: defaultCompareLabel,
		fallbackReason: null,
		recentCount: null,
		summary: {
			files: branchEntries.length,
			insertions: summary.insertions,
			deletions: summary.deletions,
		},
		...filesResult,
	});
}

/** How many output lines a clone progress update carries to the UI. */
const CLONE_PROGRESS_LINES = 4;

export async function cloneRepo(
	url: string,
	targetDir: string,
	onProgress?: (lines: string[]) => void,
): Promise<{ ok: boolean; path: string; error?: string }> {
	if (!gitInstalled()) return { ok: false, path: targetDir, error: GIT_MISSING_ERROR };
	log.info("Cloning repository", { url, targetDir });
	// `run()` buffers output until exit, so it can't surface live progress.
	// `--progress` forces git to emit progress even though stderr is a pipe
	// (it normally requires a TTY).
	// `--`: the URL can come from an agent, and one starting with "-" must not be read as an option.
	const proc = spawn(["git", "clone", "--progress", "--", url, targetDir], {
		cwd: process.cwd(),
		stdout: "pipe",
		stderr: "pipe",
	});
	const parser = new CloneProgressParser();
	const stdoutPromise = new Response(proc.stdout).text().catch(() => "");
	const stderrPromise = (async () => {
		const decoder = new TextDecoder();
		for await (const chunk of proc.stderr as unknown as AsyncIterable<Uint8Array>) {
			parser.feed(decoder.decode(chunk, { stream: true }));
			onProgress?.(parser.lines(CLONE_PROGRESS_LINES));
		}
		parser.feed(decoder.decode());
	})().catch(() => {});
	const [code] = await Promise.all([proc.exited, stderrPromise, stdoutPromise]);
	if (code !== 0) {
		// The raw stderr is `\r`-rewrite spam; report the terminal-style tail.
		const error = parser.lines(8).join("\n") || `git clone exited with code ${code}`;
		log.error("Clone failed", { url, stderr: error });
		return { ok: false, path: targetDir, error };
	}
	log.info("Repository cloned successfully", { url, targetDir });
	return { ok: true, path: targetDir };
}

const MAX_DIFF_SNAPSHOTS = 50;
const MAX_DIFF_SIZE_BYTES = 1_000_000; // 1 MB

export async function saveDiffSnapshot(
	project: Project,
	task: Task,
	ref: string,
): Promise<void> {
	const dir = `${taskDir(project, task)}/diffs`;
	mkdirSync(dir, { recursive: true });

	// Pre-check: use --stat to estimate diff size before buffering the full diff.
	// The shortstat line reports total insertions+deletions; if that exceeds our
	// byte limit (assuming ~80 chars per line), skip the expensive full diff.
	const statResult = await run(
		["git", "diff", "--no-ext-diff", "--shortstat", `${ref}...HEAD`],
		task.worktreePath!,
	);
	if (!statResult.ok || !statResult.stdout.trim()) {
		log.debug("saveDiffSnapshot: no diff (shortstat empty), skipping");
		return;
	}
	const lineMatch = statResult.stdout.match(/(\d+) insertion|\d+ deletion/g);
	const estimatedLines = lineMatch
		? lineMatch.reduce((sum, m) => sum + Number(m.match(/\d+/)?.[0] ?? 0), 0)
		: 0;
	const estimatedBytes = estimatedLines * 80;
	if (estimatedBytes > MAX_DIFF_SIZE_BYTES) {
		log.info("saveDiffSnapshot: estimated diff too large, skipping", { estimatedLines, estimatedBytes });
		return;
	}

	// Get full diff (text only — skip binary content to avoid memory bloat)
	const result = await run(["git", "diff", "--no-ext-diff", `${ref}...HEAD`], task.worktreePath!);
	const diff = result.ok ? result.stdout : "";

	// Skip if empty (no changes)
	if (!diff.trim()) {
		log.debug("saveDiffSnapshot: no diff, skipping");
		return;
	}

	// Final size check (the estimate above is a heuristic — verify the actual size)
	if (Buffer.byteLength(diff, "utf-8") > MAX_DIFF_SIZE_BYTES) {
		log.info("saveDiffSnapshot: diff too large, skipping", { bytes: Buffer.byteLength(diff, "utf-8") });
		return;
	}

	// Check if identical to the latest snapshot
	const existing = listDiffSnapshots(dir);
	if (existing.length > 0) {
		try {
			if (readDiffSnapshot(`${dir}/${existing[existing.length - 1]}`) === diff) {
				log.debug("saveDiffSnapshot: unchanged, skipping");
				return;
			}
		} catch { /* file read error — proceed with saving */ }
	}

	// Save with timestamp
	const now = new Date();
	const ts = now.toISOString().replace(/[:.]/g, "-").slice(0, 19);
	const filename = writeDiffSnapshot(dir, ts, diff);
	log.info("saveDiffSnapshot: saved", { file: filename, size: diff.length });

	// Prune old snapshots beyond the limit
	const allFiles = listDiffSnapshots(dir);
	if (allFiles.length > MAX_DIFF_SNAPSHOTS) {
		const toRemove = allFiles.slice(0, allFiles.length - MAX_DIFF_SNAPSHOTS);
		for (const f of toRemove) {
			unlinkSync(`${dir}/${f}`);
		}
		log.info("saveDiffSnapshot: pruned old snapshots", { removed: toRemove.length });
	}
}

/**
 * `git worktree remove` failures that mean "there is no working tree here any
 * more" — not "removal refused". Two shapes, both unrecoverable by retrying:
 * git never knew the path (metadata pruned, repo re-cloned, admin dir wiped),
 * or the registration survived while the checkout's `.git` link did not, which
 * git reports as a validation failure and refuses forever, `--force` included.
 * A locked or dirty worktree is a different message and still rejects.
 */
const LEFTOVER_REMOVE_ATTEMPTS = 5;

/** Retried because whatever made git fail may still be writing into the tree. */
async function removeLeftoverWorktreeOrReport(path: string): Promise<void> {
	for (let attempt = 1; ; attempt++) {
		try {
			await rm(path, { recursive: true, force: true });
			return;
		} catch (err) {
			if (attempt >= LEFTOVER_REMOVE_ATTEMPTS) {
				throw new WorktreeHalfRemovedError(path, err instanceof Error ? err.message : String(err));
			}
			await new Promise((resolve) => setTimeout(resolve, 100 * attempt));
		}
	}
}

function isUnregisteredWorktreeError(stderr: string): boolean {
	return /is not a working tree|is not a worktree|not a valid path/i.test(stderr)
		|| /cannot remove working tree:.*does not exist/i.test(stderr);
}

/** A branch the reset path looked at, and why it survived when it did. */
export interface RemoveWorktreeBranchOutcome {
	deleted: Array<{ name: string; sha: string }>;
	kept: Array<{ name: string; reason: "not-owned" | "variant-unproven" | "unique-commits" | "note-failed" | "delete-failed" | "missing" }>;
}

export interface OwnedBranchInfo {
	name: string;
	sha: string;
	/** Commits reachable from this branch and from no other branch, remote ref or tag; null when git could not count them. */
	commitsOnlyHere: number | null;
}

export interface RemoveWorktreeOptions {
	/**
	 * `legacy` (default): today's completion/cancellation rule. `task-owned`: a
	 * branch is deleted only when dev3 provably created it for THIS task (the To Do
	 * reset), judged separately for the live and the recorded branch.
	 * `unique-kept` (preparation-failure cleanup, and any teardown in a project
	 * with the git workflow off): the legacy rule, but a branch holding commits
	 * reachable from it alone is kept, and the delete is a compare-and-swap on the
	 * tip that was judged.
	 */
	branchPolicy?: "legacy" | "task-owned" | "unique-kept";
	/** Runs before each owned branch is deleted; a throw keeps that branch. */
	beforeBranchDelete?: (branch: OwnedBranchInfo) => Promise<void>;
}

/**
 * Did dev3 create this branch for this task? True for `dev3/task-<id>` and for a
 * branch whose reflog shows it was renamed from it (agents rename it at the start
 * of a run). Variant names (`<existing>-vN`) do NOT count: createWorktree adopts
 * a user's branch of that name, so the name proves nothing. A disabled or expired
 * reflog fails toward keeping the branch.
 */
export async function isTaskOwnedBranch(projectPath: string, task: Task, name: string): Promise<boolean> {
	const own = `dev3/task-${shortId(task.id)}`;
	if (name === own) return true;
	const reflog = await run(["git", "reflog", "show", "--format=%gs", `refs/heads/${name}`, "--"], projectPath);
	if (!reflog.ok) return false;
	return reflog.stdout.split("\n").some((line) => line.includes(`renamed refs/heads/${own} to `));
}

/**
 * Is this the fresh variant branch createWorktree made for this task —
 * `<existing>-v<N>`, or `<existing>-v<N>-<k>` when that name was taken? A branch
 * that was renamed is judged by its ORIGINAL name from the reflog, so a user's
 * branch renamed to `<existing>-something` (or even `<existing>-v1`) is never one.
 */
export async function isTaskVariantBranch(projectPath: string, task: Task, name: string): Promise<boolean> {
	const existing = task.existingBranch?.replace(/^origin\//, "");
	if (!existing || name === existing) return false;
	const index = task.variantIndex != null ? String(task.variantIndex) : "\\d+";
	const variantName = new RegExp(`^${escapeRegExp(existing)}-v${index}(?:-\\d+)?$`);
	const reflog = await run(["git", "reflog", "show", "--format=%gs", `refs/heads/${name}`, "--"], projectPath);
	const renamedFrom = reflog.ok
		? reflog.stdout.split("\n").map((line) => /renamed refs\/heads\/(.+) to refs\/heads\//.exec(line)?.[1]).filter((from): from is string => !!from)
		: [];
	return variantName.test(renamedFrom[renamedFrom.length - 1] ?? name);
}

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function ownedBranchInfo(projectPath: string, name: string): Promise<OwnedBranchInfo | null> {
	const tip = await run(["git", "rev-parse", "--verify", "--quiet", `refs/heads/${name}^{commit}`], projectPath);
	if (!tip.ok || !tip.stdout.trim()) return null;
	const sha = tip.stdout.trim();
	const commitsOnlyHere = await commitsReachableOnlyFrom(projectPath, sha, name);
	return { name, sha, commitsOnlyHere };
}

async function deleteTaskOwnedBranches(
	project: Project,
	task: Task,
	candidates: string[],
	beforeBranchDelete: RemoveWorktreeOptions["beforeBranchDelete"],
): Promise<RemoveWorktreeBranchOutcome> {
	const outcome: RemoveWorktreeBranchOutcome = { deleted: [], kept: [] };
	for (const name of [...new Set(candidates)]) {
		if (!await isTaskOwnedBranch(project.path, task, name)) {
			log.info("Preserving branch not created by dev3 for this task", { branch: name });
			const existing = task.existingBranch?.replace(/^origin\//, "");
			const variantName = existing && task.variantIndex != null ? `${existing}-v${task.variantIndex}` : null;
			const variantLike = !!variantName && (name === variantName || name.startsWith(`${variantName}-`));
			outcome.kept.push({ name, reason: variantLike ? "variant-unproven" : "not-owned" });
			continue;
		}
		const info = await ownedBranchInfo(project.path, name);
		if (!info) {
			outcome.kept.push({ name, reason: "missing" });
			continue;
		}
		try {
			await beforeBranchDelete?.(info);
		} catch (err) {
			log.warn("Keeping branch — its recovery note could not be written", { branch: name, error: String(err) });
			outcome.kept.push({ name, reason: "note-failed" });
			continue;
		}
		const deleted = await run(["git", "branch", "-D", name], project.path);
		if (deleted.ok) {
			log.info("Deleting branch", { branch: name });
			outcome.deleted.push({ name, sha: info.sha });
		} else {
			log.warn("Keeping branch — git refused to delete it", { branch: name, stderr: deleted.stderr });
			outcome.kept.push({ name, reason: "delete-failed" });
		}
	}
	return outcome;
}

export async function removeWorktree(
	project: Project,
	task: Task,
	options: RemoveWorktreeOptions = {},
): Promise<RemoveWorktreeBranchOutcome> {
	const none: RemoveWorktreeBranchOutcome = { deleted: [], kept: [] };
	if (!task.worktreePath) return none;

	log.info("Removing worktree", { path: task.worktreePath, taskId: task.id });

	const targetPath = task.worktreePath;
	// The project's own checkout is never a task worktree: removing it would take
	// the user's folder and its branch with it.
	if (canonicalWorktreePath(targetPath) === canonicalWorktreePath(project.path)) {
		log.warn("Refusing to remove the project folder as a worktree", { path: targetPath, taskId: task.id });
		return none;
	}
	const worktreeDirPresent = existsSync(targetPath);
	const registration = (await listWorktreeRegistrations(project.path))
		.find((candidate) => canonicalWorktreePath(candidate.path) === canonicalWorktreePath(targetPath));
	const lockedInitializing = registration?.lockedReason === GIT_ADD_LOCK_REASON;
	const doubleForce = lockedInitializing || isTaskWorktreeLock(registration?.lockedReason);

	// Read live branch name before removing — it may differ from task.branchName
	// if the agent renamed the branch (e.g. `git branch -m dev3/task-xxx dev3/fix-login`).
	// Skip if the directory is already gone; spawning git with a missing cwd would
	// throw ENOENT and leave the branch undeleted.
	const liveBranch = worktreeDirPresent ? await getCurrentBranch(targetPath) : null;
	const branchToDelete = liveBranch ?? task.branchName;

	if (worktreeDirPresent || lockedInitializing) {
		const removeArgs = doubleForce
			? ["git", "worktree", "remove", "--force", "--force", targetPath]
			: ["git", "worktree", "remove", "--force", targetPath];
		const removeResult = await run(
			removeArgs,
			project.path,
		);
		if (!removeResult.ok) {
			const detail = removeResult.stderr.trim() || "git worktree remove exited unsuccessfully";
			if (isUnregisteredWorktreeError(removeResult.stderr)) {
				// Nothing git would call a working tree is left here — only a directory
				// plus, at most, a prunable registration. Blocking teardown strands the
				// task forever (nothing can ever make git accept the path again).
				log.warn("Git has no working tree at this path, treating as already removed", {
					path: targetPath,
					taskId: task.id,
					stderr: removeResult.stderr,
				});
				if (isManagedTaskWorktreePath(project, targetPath)) {
					await removeLeftoverWorktreeOrReport(targetPath);
				}
				await run(["git", "worktree", "prune"], project.path);
			} else if (isHalfRemovedWorktree(targetPath)) {
				log.warn("Git dropped the worktree link but left files behind", {
					path: targetPath,
					taskId: task.id,
					stderr: removeResult.stderr,
				});
				if (!isManagedTaskWorktreePath(project, targetPath)) throw new WorktreeHalfRemovedError(targetPath, detail);
				await removeLeftoverWorktreeOrReport(targetPath);
				await run(["git", "worktree", "prune"], project.path);
			} else {
				log.error("Failed to remove worktree", {
					path: targetPath,
					taskId: task.id,
					stderr: removeResult.stderr,
				});
				throw new Error(`Failed to remove worktree at ${targetPath}: ${detail}`);
			}
		}
	} else {
		log.info("Worktree directory already missing, pruning git metadata", {
			path: targetPath,
			taskId: task.id,
		});
		// `prune` skips locked entries, so our own lock goes first.
		if (doubleForce) await run(["git", "worktree", "unlock", targetPath], project.path);
		await run(["git", "worktree", "prune"], project.path);
	}

	if (options.branchPolicy === "task-owned") {
		const candidates = [liveBranch, task.branchName].filter((name): name is string => !!name);
		return deleteTaskOwnedBranches(project, task, candidates, options.beforeBranchDelete);
	}

	if (branchToDelete) {
		// Delete branches that dev3 created. Agents rename `dev3/task-<id>` and branch-sync
		// then overwrites task.branchName with the new name, so a renamed branch is proven
		// ours by its reflog (#2278), not by the stored name.
		const isDevBranch = task.branchName?.startsWith("dev3/task-") || branchToDelete.startsWith("dev3/")
			|| await isTaskOwnedBranch(project.path, task, branchToDelete);
		const isVariantBranch = !isDevBranch && await isTaskVariantBranch(project.path, task, branchToDelete);
		if ((isDevBranch || isVariantBranch) && options.branchPolicy === "unique-kept") {
			const tip = await run(["git", "rev-parse", "--verify", "--quiet", `refs/heads/${branchToDelete}^{commit}`], project.path);
			const sha = tip.ok ? tip.stdout.trim() : "";
			const onlyHere = sha ? await commitsReachableOnlyFrom(project.path, sha, branchToDelete) : null;
			if (sha && onlyHere === 0) {
				log.info("Deleting branch", { branch: branchToDelete });
				await run(["git", "update-ref", "-d", `refs/heads/${branchToDelete}`, sha], project.path);
			} else if (sha) {
				log.warn("Keeping branch — it holds commits found nowhere else", { branch: branchToDelete, commits: onlyHere });
				return { deleted: [], kept: [{ name: branchToDelete, reason: "unique-commits" }] };
			}
		} else if (isDevBranch || isVariantBranch) {
			log.info("Deleting branch", { branch: branchToDelete });
			await run(
				["git", "branch", "-D", branchToDelete],
				project.path,
			);
		} else {
			log.info("Preserving user branch", { branch: branchToDelete });
		}
	}
	return none;
}
