import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import type { ApprovalBatch, ApprovalQueuePosition } from "../shared/approval-batch";
import { MAX_APPROVAL_BATCH_SIZE } from "../shared/approval-batch";
import {
	CLI_EXIT_CODE_APP_NOT_RUNNING,
	CLI_EXIT_CODE_BULK_PARTIAL_FAILURE,
	CLI_EXIT_CODE_COMMAND_FAILED,
	CLI_EXIT_CODE_SUCCESS,
} from "../shared/cli-exit-codes";
import type { ParsedArgs } from "./args";
import { exitUsage } from "./output";
import { readStdin } from "./stdin";

/**
 * Bulk commands run the single-task command once per task, in this process.
 * The single path stays the only implementation, so a bulk call can never skip
 * a check a single call makes. Each run happens inside a row scope: its output
 * is captured and its `process.exit` becomes a {@link RowExit} instead of ending
 * the whole CLI. See `decisions/2026/12/16/batch-agent-approvals.md`.
 */

interface RowScope {
	batch: ApprovalBatch | null;
	/** Set when rows ask one at a time, each in its own dialog: "2 of 5". */
	queuePosition: ApprovalQueuePosition | null;
	/** Shared by every row of one call, asking or not: the app chimes once for the call. */
	soundBatchId: string;
	stdout: string[];
	stderr: string[];
}

const rowScope = new AsyncLocalStorage<RowScope>();

class RowExit extends Error {
	constructor(readonly code: number) {
		super(`exit ${code}`);
		this.name = "RowExit";
	}
}

/** The batch marker for the request a single path is about to send; empty outside a bulk approval. */
export function currentApprovalBatch(): { batch?: ApprovalBatch } {
	const batch = rowScope.getStore()?.batch;
	return batch ? { batch } : {};
}

/** This row's place in a bulk call that asks one task at a time; empty otherwise. */
export function currentQueuePosition(): { queuePosition?: ApprovalQueuePosition } {
	const queuePosition = rowScope.getStore()?.queuePosition;
	return queuePosition ? { queuePosition } : {};
}

/** The sound batch a single move path sends; empty outside a bulk call. */
export function currentSoundBatch(): { soundBatchId?: string } {
	const soundBatchId = rowScope.getStore()?.soundBatchId;
	return soundBatchId ? { soundBatchId } : {};
}

/** True while a bulk command runs a task: single paths use it to refuse what only works once per call. */
export function inBulkRow(): boolean {
	return rowScope.getStore() !== undefined;
}

export const TASKS_FROM_FLAG = "tasks-from";
export const DRY_RUN_FLAG = "dry-run";
/** Flags the bulk layer owns; a command that supports bulk accepts them. */
export const BULK_FLAGS = [TASKS_FROM_FLAG, DRY_RUN_FLAG] as const;

/** Split, trim and de-duplicate refs, keeping the order they were given in. */
export function parseTaskRefList(values: readonly string[]): string[] {
	const out: string[] = [];
	for (const value of values) {
		for (const line of value.split(/[\n,]/)) {
			const ref = line.replace(/#.*$/, "").trim();
			if (ref && !out.includes(ref)) out.push(ref);
		}
	}
	return out;
}

/** The one task a single command acts on when no list is given: a positional id, `--task-id`, or the caller. */
export function implicitTaskRef(args: ParsedArgs, context: { taskId?: string } | null, positionalIsId: boolean): string | null {
	const taskId = args.flags["task-id"];
	return (positionalIsId ? args.positional[0] : undefined) ?? (taskId && taskId !== "true" ? taskId : undefined) ?? context?.taskId ?? null;
}

/**
 * Every task a command names: each `--task` (repeatable, comma-separated) plus
 * `--tasks-from <file|->` (one per line, `#` comments). Null when the command
 * names at most one task and no list file — the single-task path, unchanged.
 */
export async function readBulkTaskRefs(
	args: ParsedArgs,
	readInput: () => Promise<string> = readStdin,
	/** The task the single command would act on (positional id or the caller's own): what a bare `--dry-run` previews. */
	implicit?: string | null,
): Promise<string[] | null> {
	const flagValues = (args.repeated?.task ?? (args.flags.task !== undefined ? [args.flags.task] : []))
		.filter((v) => v !== "true");
	const from = args.flags[TASKS_FROM_FLAG];
	// `--dry-run` previews even one task, through the same runner.
	if (from === undefined && !(DRY_RUN_FLAG in args.flags) && parseTaskRefList(flagValues).length < 2) return null;
	if (from === "true" || from === "") exitUsage(`--${TASKS_FROM_FLAG} needs a file path, or - for stdin (one task per line).`);
	let listed = "";
	if (from !== undefined) {
		try {
			listed = from === "-" ? await readInput() : readFileSync(from, "utf-8");
		} catch (err) {
			exitUsage(`--${TASKS_FROM_FLAG}: cannot read ${from}: ${err instanceof Error ? err.message : String(err)}`);
		}
	}
	const refs = parseTaskRefList([...flagValues, listed]);
	if (refs.length === 0 && from === undefined && implicit) return [implicit];
	if (refs.length === 0) exitUsage(`No tasks named: pass --task <id> (repeatable, or a,b,c) or --${TASKS_FROM_FLAG} <file|->.`);
	if (refs.length > MAX_APPROVAL_BATCH_SIZE) exitUsage(`A bulk command takes at most ${MAX_APPROVAL_BATCH_SIZE} tasks (got ${refs.length}).`);
	return refs;
}

export interface BulkRowResult {
	task: string;
	ok: boolean;
	exitCode: number;
	/** One line: the command's own success line, or its error. */
	message: string;
	stdout: string;
	stderr: string;
	/** dev3 closed while this row waited, so what became of it is not known here. */
	cutOff?: true;
	/** The row's own `--json` output, parsed, when the command printed one. */
	data?: unknown;
}

export interface BulkOptions {
	/** Shown in the summary, e.g. "task move". */
	command: string;
	args: ParsedArgs;
	refs: string[];
	/** The single-task command, run once per ref with `--task <ref>`. */
	run: (rowArgs: ParsedArgs) => Promise<void>;
	/** The command's first positional is the task id: bulk takes ids only through --task. */
	positionalIsId?: boolean;
	/** The single command has its own `--json`: pass it through and parse each row's output. */
	rowJson?: boolean;
	/**
	 * Rows may ask the user. `batch`: all run at once and land in one checklist dialog.
	 * `one-by-one`: each row asks in its own ordinary dialog, the next only after the
	 * previous is answered — anything that launches an agent goes this way.
	 */
	approval?: "batch" | "one-by-one";
	/** Printed once before the rows start, when they may ask the user. */
	approvalNotice?: string;
	/** Rows that never ask run at most this many at a time. */
	concurrency?: number;
	/** `--dry-run`: how one resolved task would be changed. */
	describe: (task: DryRunTask) => string;
	/** Resolves a ref for `--dry-run`; injected by tests. */
	resolve: (ref: string) => Promise<DryRunTask>;
}

export interface DryRunTask {
	id: string;
	seq: number;
	title: string;
	status: string;
}

const DEFAULT_CONCURRENCY = 6;
const HEARTBEAT_MS = 60_000;

/** The ParsedArgs one row runs with: exactly one task, none of the bulk-only flags. */
export function rowArgsFor(args: ParsedArgs, ref: string, opts: { positionalIsId?: boolean; rowJson?: boolean } = {}): ParsedArgs {
	const flags: Record<string, string> = { ...args.flags, task: ref };
	const repeated: Record<string, string[]> = { ...(args.repeated ?? {}), task: [ref] };
	const drop = [...BULK_FLAGS, "task-id", "id", ...(opts.rowJson ? [] : ["json"])];
	for (const key of drop) {
		delete flags[key];
		delete repeated[key];
	}
	return {
		flags,
		repeated,
		positional: opts.positionalIsId ? [] : [...args.positional],
		...(args.passthrough ? { passthrough: args.passthrough } : {}),
	};
}

function firstLine(text: string): string {
	return text.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
}

function errorLine(stderr: string): string {
	const line = stderr.split("\n").find((l) => l.startsWith("error: "));
	return line ? line.slice("error: ".length).trim() : firstLine(stderr);
}

function rowResult(ref: string, scope: RowScope, exitCode: number, rowJson: boolean): BulkRowResult {
	const stdout = scope.stdout.join("");
	const stderr = scope.stderr.join("");
	const ok = exitCode === CLI_EXIT_CODE_SUCCESS;
	const result: BulkRowResult = {
		task: ref, ok, exitCode, stdout, stderr,
		message: ok ? firstLine(stdout) || "done" : errorLine(stderr) || `failed with exit code ${exitCode}`,
	};
	if (rowJson && stdout.trim().startsWith("{")) {
		try {
			result.data = JSON.parse(stdout.slice(0, stdout.lastIndexOf("}") + 1));
		} catch {
			// Not JSON after all: the raw text is already in `stdout`.
		}
	}
	return result;
}

/** What one thrown value means as an exit code, the way `main.ts` would have exited. */
function codeOfThrown(err: unknown, scope: RowScope): number {
	if (err instanceof RowExit) return err.code;
	const message = err instanceof Error ? err.message : String(err);
	if (message === "APP_NOT_RUNNING") {
		scope.stderr.push("error: app not running\n");
		return CLI_EXIT_CODE_APP_NOT_RUNNING;
	}
	scope.stderr.push(`error: ${message}\n`);
	return CLI_EXIT_CODE_COMMAND_FAILED;
}

type Write = typeof process.stdout.write;

/** Route writes and exits of code running in a row scope into that row; everything else passes through. */
function captureRows(): () => void {
	const out = process.stdout.write;
	const err = process.stderr.write;
	const exit = process.exit;
	const route = (original: Write, stream: NodeJS.WriteStream, key: "stdout" | "stderr"): Write => (
		function write(this: unknown, chunk: unknown, encoding?: unknown, cb?: unknown): boolean {
			const scope = rowScope.getStore();
			if (!scope) return (original as (...a: unknown[]) => boolean).call(stream, chunk, encoding, cb);
			scope[key].push(typeof chunk === "string" ? chunk : Buffer.from(chunk as Uint8Array).toString("utf-8"));
			const done = typeof encoding === "function" ? encoding : cb;
			if (typeof done === "function") queueMicrotask(() => (done as () => void)());
			return true;
		}
	) as Write;
	process.stdout.write = route(out, process.stdout, "stdout");
	process.stderr.write = route(err, process.stderr, "stderr");
	process.exit = ((code?: number | string | null) => {
		if (rowScope.getStore()) throw new RowExit(Number(code ?? 0));
		return exit.call(process, code as number);
	}) as typeof process.exit;
	return () => {
		process.stdout.write = out;
		process.stderr.write = err;
		process.exit = exit;
	};
}

async function runPool<T>(items: T[], limit: number, worker: (item: T, index: number) => Promise<void>): Promise<void> {
	let next = 0;
	const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
		while (next < items.length) {
			const index = next++;
			await worker(items[index]!, index);
		}
	});
	await Promise.all(lanes);
}

/** Exit code of a whole bulk call: success, the shared code of a uniform failure, or partial failure. */
export function bulkExitCode(results: readonly BulkRowResult[]): number {
	const failed = results.filter((r) => !r.ok);
	if (failed.length === 0) return CLI_EXIT_CODE_SUCCESS;
	const codes = new Set(failed.map((r) => r.exitCode));
	if (failed.length === results.length && codes.size === 1) return failed[0]!.exitCode;
	return CLI_EXIT_CODE_BULK_PARTIAL_FAILURE;
}

/** Run every row and collect results; never exits. */
export async function runBulkRows(opts: BulkOptions, rowRun: (ref: string, index: number) => Promise<void>): Promise<BulkRowResult[]> {
	const { refs } = opts;
	const results: BulkRowResult[] = new Array(refs.length);
	const batchId = opts.approval === "batch" ? crypto.randomUUID() : null;
	const soundBatchId = batchId ?? crypto.randomUUID();
	const restore = captureRows();
	let answered = 0;
	let appGone = false;
	const heartbeat = opts.approval
		? setInterval(() => process.stderr.write(`Still waiting for the user's answer in the dev-3.0 app: ${answered} of ${refs.length} settled...\n`), HEARTBEAT_MS)
		: null;
	try {
		const lanes = opts.approval === "batch" ? refs.length : opts.approval === "one-by-one" ? 1 : (opts.concurrency ?? DEFAULT_CONCURRENCY);
		await runPool(refs, lanes, async (ref, index) => {
			const scope: RowScope = {
				batch: batchId ? { id: batchId, size: refs.length, index } : null,
				queuePosition: opts.approval === "one-by-one" ? { index, size: refs.length, rest: refs.slice(index + 1) } : null,
				soundBatchId,
				stdout: [],
				stderr: [],
			};
			let code = CLI_EXIT_CODE_SUCCESS;
			let cutOff = false;
			// dev3 is gone, so this row would only fail the same way; after an approved start it asks about these itself.
			if (appGone) scope.stderr.push("error: not asked: dev3 closed\n");
			try {
				if (appGone) throw new RowExit(CLI_EXIT_CODE_APP_NOT_RUNNING);
				await rowScope.run(scope, () => rowRun(ref, index));
			} catch (err) {
				code = codeOfThrown(err, scope);
			}
			if (opts.approval === "one-by-one" && code === CLI_EXIT_CODE_APP_NOT_RUNNING) {
				cutOff = !appGone;
				appGone = true;
			}
			const result = { ...rowResult(ref, scope, code, !!opts.rowJson), ...(cutOff ? { cutOff: true as const } : {}) };
			results[index] = result;
			answered++;
			// A one-by-one queue can run for an hour: each answer is reported the moment it lands.
			if (opts.approval === "one-by-one") process.stderr.write(`[${answered}/${refs.length}] ${rowLine(result)}\n`);
		});
	} finally {
		if (heartbeat) clearInterval(heartbeat);
		restore();
	}
	return results;
}

function rowLine(r: BulkRowResult): string {
	return `${r.ok ? "ok    " : "failed"}  ${r.task}  ${r.message}${r.ok ? "" : `  [exit ${r.exitCode}]`}`;
}

function summaryLine(total: number, failed: number, dryRun: boolean, cutOff: boolean): string {
	if (dryRun) {
		return failed === 0
			? `all ${total} tasks resolved; dry run, nothing was changed.`
			: `${failed} of ${total} tasks could not be resolved; dry run, nothing was changed.`;
	}
	if (failed === 0) return `all ${total} tasks succeeded.`;
	if (cutOff) return `dev3 closed before all ${total} tasks were done. Read the row it closed on: an approved start goes on when dev3 opens again.`;
	if (failed === total) return `all ${total} tasks failed; each was left as it was.`;
	return `${total - failed} of ${total} succeeded, ${failed} failed. The failed tasks were left as they were; the rest went ahead.`;
}

function printResults(command: string, results: BulkRowResult[], json: boolean, extra: Record<string, unknown> = {}): number {
	const exitCode = bulkExitCode(results);
	const failed = results.filter((r) => !r.ok).length;
	if (json) {
		process.stdout.write(`${JSON.stringify({ command, total: results.length, succeeded: results.length - failed, failed, exitCode, ...extra, results }, null, 2)}\n`);
		return exitCode;
	}
	const width = Math.max(...results.map((r) => r.task.length));
	for (const r of results) {
		process.stdout.write(`${r.ok ? "ok    " : "failed"}  ${r.task.padEnd(width)}  ${r.message}${r.ok ? "" : `  [exit ${r.exitCode}]`}\n`);
	}
	process.stdout.write(`${command}: ${summaryLine(results.length, failed, extra.dryRun === true, results.some((r) => r.cutOff))}\n`);
	return exitCode;
}

/**
 * Run a bulk command to the end and exit with its combined code. One failing
 * task never stops the others: each row gets its own result line.
 */
export async function runBulk(opts: BulkOptions): Promise<never> {
	const { args } = opts;
	// A bare `--dry-run` on a positional id previews that one id; anything else next to a list is ambiguous.
	const previewsPositional = opts.refs.length === 1 && opts.refs[0] === args.positional[0];
	if (opts.positionalIsId && args.positional.length > 0 && !previewsPositional) {
		exitUsage(`dev3 ${opts.command} with several tasks takes the ids through --task (repeatable or a,b,c) or --${TASKS_FROM_FLAG}, not as a positional ("${args.positional[0]}").`);
	}
	const json = "json" in args.flags;
	const dryRun = DRY_RUN_FLAG in args.flags;
	if (dryRun) {
		// Without --dry-run, one task outside a list uses the single command's JSON rules.
		if (json && !opts.rowJson && opts.refs.length === 1 && !(TASKS_FROM_FLAG in args.flags)) {
			exitUsage(`--json applies to a bulk ${opts.command} (several --task ids or --${TASKS_FROM_FLAG}).`);
		}
		const results = await runBulkRows(opts, async (ref) => {
			const task = await opts.resolve(ref);
			process.stdout.write(`${opts.describe(task)}\n`);
		});
		process.exit(printResults(opts.command, results, json, { dryRun: true }));
	}
	if (opts.approval && opts.approvalNotice) process.stderr.write(`${opts.approvalNotice}\n`);
	const results = await runBulkRows(opts, (ref) => opts.run(rowArgsFor(args, ref, opts)));
	process.exit(printResults(opts.command, results, json));
}
