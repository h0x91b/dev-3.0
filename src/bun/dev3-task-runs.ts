/**
 * A dev3 task's dev servers and scripts, run without a terminal: a dev3 task has no pane to run them in, and must not
 * start a tmux server. Each run is a process group with its output in a log file (stripped and capped by the same
 * sink the tmux dev server's pipe uses), its state in `<task folder>/runs/`. A Windows dev server belongs to an
 * app-owned Job Object. On POSIX the run outlives the app, as a tmux dev
 * server does, and is found again by its pid and working directory. See decisions/2026/12/12/dev3-task-runs.md.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import type { Dev3RunKind, Dev3RunLog, Dev3RunLogCursor, Dev3RunView } from "../shared/dev3-task-runs";
import { DEV_SERVER_LOG_FLOOD_BYTES, DEV_SERVER_LOG_SINK_VERB } from "../shared/dev-server-log";
import { launchDialectId } from "../shared/platform-launch";
import { readDevServerLogFrom, resetDevServerLog } from "./dev-server-log";
import { createLogger } from "./logger";
import { getPidCwd, isPidAlive, ownProcessGroup, terminateProcessGroup } from "./process-reaper";
import { spawn } from "./spawn";
import { prepareWindowsDevServer } from "./windows-dev-server";
import { dev3CliExecutable } from "./task-pane-runs";

const log = createLogger("dev3-task-runs");

/** What a run's state file holds. */
interface RunRecord {
	kind: Dev3RunKind;
	name: string;
	pid: number;
	cwd: string;
	startedAt: string;
	logPath: string;
	/** A small copy of the log with its colours. Missing with a CLI too old to write one. */
	colourLogPath?: string;
	restarted?: boolean;
	stoppedAt?: string;
}

export interface Dev3RunStart {
	/** The task's own folder (`git.taskDir`): it outlives the worktree, and its `logs/` holds the output. */
	taskRoot: string;
	kind: Dev3RunKind;
	name: string;
	/** One bash command line on POSIX; the generated PowerShell script path on Windows. */
	command: string;
	cwd: string;
	env: Record<string, string>;
	logPath: string;
	/** The caller already stopped the running one to start it again. */
	restarted?: boolean;
}

/** Processes this app started, by run key: authoritative while it runs; a run from an earlier app is checked by pid. */
const children = new Map<string, { pid: number; exited: boolean; stop?: () => Promise<void> }>();
/** Runs of an earlier app whose pid was checked against their folder once. */
const adopted = new Map<string, boolean>();
/** One start or stop at a time per run: two starts at once would both spawn, and the first group could never be stopped. */
const runLocks = new Map<string, Promise<unknown>>();
/** How long a stopped run gets to clean up after SIGTERM before SIGKILL, like a closed terminal's HUP. */
export const DEV3_RUN_STOP_GRACE_MS = 3000;

function withRunLock<T>(taskRoot: string, kind: Dev3RunKind, name: string, work: () => Promise<T>): Promise<T> {
	const key = `${taskRoot}\0${runFileKey(kind, name)}`;
	const next = (runLocks.get(key) ?? Promise.resolve()).then(work, work);
	const settled = next.then(
		() => {},
		() => {},
	);
	runLocks.set(key, settled);
	void settled.then(() => {
		if (runLocks.get(key) === settled) runLocks.delete(key);
	});
	return next;
}

export class Dev3RunsUnavailableError extends Error {}

/** Refuses in words where there is no POSIX shell to run the pipeline in. */
export function assertDev3RunsAvailable(what: string, platform: NodeJS.Platform = process.platform): void {
	if (launchDialectId(platform) !== "posix-shell") {
		throw new Dev3RunsUnavailableError(`${what} of a dev3 task is not available on Windows yet: it has no terminal to run in.`);
	}
}

function runsDir(taskRoot: string): string {
	return `${taskRoot}/runs`;
}

/** A file-safe key that keeps two names apart even when they sanitize alike (`test:unit` and `test_unit`). */
function runFileKey(kind: Dev3RunKind, name: string): string {
	const safe = name.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 60);
	const hash = createHash("sha256").update(name).digest("hex").slice(0, 8);
	return `${kind}-${safe}-${hash}`;
}

function recordPath(taskRoot: string, kind: Dev3RunKind, name: string): string {
	return `${runsDir(taskRoot)}/${runFileKey(kind, name)}.json`;
}

function exitPath(taskRoot: string, kind: Dev3RunKind, name: string): string {
	return `${runsDir(taskRoot)}/${runFileKey(kind, name)}.exit`;
}

/** The log of a script run; a dev server's is `devServerLogPath`, which `dev3 dev-server logs` reads. */
export function dev3ScriptLogPath(taskRoot: string, scriptName: string): string {
	return `${taskRoot}/logs/${runFileKey("script", scriptName)}.log`;
}

function posixQuote(value: string): string {
	return `'${value.replaceAll("'", "'\\''")}'`;
}

function readRecord(path: string): RunRecord | null {
	try {
		const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<RunRecord>;
		if ((raw.kind !== "dev-server" && raw.kind !== "script") || typeof raw.name !== "string" || typeof raw.pid !== "number") return null;
		if (typeof raw.cwd !== "string" || typeof raw.startedAt !== "string" || typeof raw.logPath !== "string") return null;
		return raw as RunRecord;
	} catch {
		return null;
	}
}

function readExitCode(path: string): number | null {
	try {
		const code = Number.parseInt(readFileSync(path, "utf8").trim(), 10);
		return Number.isFinite(code) ? code : null;
	} catch {
		return null;
	}
}

/** Status shows failures only; Output also reports successful completion. */
export function dev3ServerFailure(taskRoot: string, name: string): number | null {
	return readExitCode(exitPath(taskRoot, "dev-server", name)) || null;
}

async function isRunning(taskRoot: string, record: RunRecord): Promise<boolean> {
	if (record.stoppedAt) return false;
	const key = `${taskRoot}\0${runFileKey(record.kind, record.name)}`;
	const child = children.get(key);
	if (child && child.pid === record.pid) return !child.exited;
	// The Windows job dies with its owner. A pid on disk alone never authorizes a stop.
	if (process.platform === "win32" || !isPidAlive(record.pid)) return false;
	// A pid from an earlier app may have been reused: it is ours only while it still works in the run's folder.
	const cached = adopted.get(`${key}\0${record.pid}`);
	if (cached !== undefined) return cached && isPidAlive(record.pid);
	const ours = await worksIn(record);
	adopted.set(`${key}\0${record.pid}`, ours);
	return ours;
}

/** An unreadable cwd is not proof: only a pid seen working in the run's folder is treated as the run. */
async function worksIn(record: RunRecord): Promise<boolean> {
	const cwd = await getPidCwd(record.pid);
	if (cwd === null) return false;
	if (cwd === record.cwd) return true;
	try {
		return cwd === realpathSync(record.cwd);
	} catch {
		return false;
	}
}

async function viewOf(taskRoot: string, record: RunRecord): Promise<Dev3RunView> {
	const running = await isRunning(taskRoot, record);
	return {
		kind: record.kind,
		name: record.name,
		running,
		exitCode: running ? null : readExitCode(exitPath(taskRoot, record.kind, record.name)),
		stopped: !!record.stoppedAt,
		startedAt: record.startedAt,
		restarted: record.restarted === true,
		logPath: record.logPath,
	};
}

/** Whether a run may be told to print colours: only dev3's own sink takes them out of the plain log again. */
export function dev3RunsKeepColour(): boolean {
	return existsSync(dev3CliExecutable());
}

/**
 * dev3's own CLI strips and caps the log. Without it a pipe into a missing binary would kill the command with SIGPIPE
 * before it printed a line, so the output goes to the log as is instead.
 */
function logSink(logPath: string, colourLogPath: string): string {
	const cli = dev3CliExecutable();
	if (dev3RunsKeepColour()) return `${posixQuote(cli)} ${DEV_SERVER_LOG_SINK_VERB} ${posixQuote(logPath)} ${posixQuote(colourLogPath)}`;
	log.warn("dev3 CLI not found; a dev3 task run logs its output unstripped and uncapped", { cli });
	return `cat >> ${posixQuote(logPath)}`;
}

/** Starts a run, stopping the one of the same kind and name first: one run's log is that run's output. */
export function startDev3Run(start: Dev3RunStart): Promise<Dev3RunView> {
	if (start.kind === "script") assertDev3RunsAvailable("Running a script");
	return withRunLock(start.taskRoot, start.kind, start.name, () => startUnlocked(start));
}

async function startUnlocked(start: Dev3RunStart): Promise<Dev3RunView> {
	const replaced = await stopUnlocked(start.taskRoot, start.kind, start.name);
	mkdirSync(runsDir(start.taskRoot), { recursive: true });
	resetDevServerLog(start.logPath);
	const exitFile = exitPath(start.taskRoot, start.kind, start.name);
	rmSync(exitFile, { force: true });
	const colourLogPath = `${runsDir(start.taskRoot)}/${runFileKey(start.kind, start.name)}.colour.log`;
	resetDevServerLog(colourLogPath);
	const proc = process.platform === "win32"
		? await prepareWindowsDevServer(start, colourLogPath, exitFile)
		: startPosixRun(start, colourLogPath, exitFile);
	const record: RunRecord = { kind: start.kind, name: start.name, pid: proc.pid, cwd: start.cwd, startedAt: new Date().toISOString(), logPath: start.logPath, colourLogPath, restarted: replaced || start.restarted === true };
	const key = `${start.taskRoot}\0${runFileKey(start.kind, start.name)}`;
	const child = { pid: proc.pid, exited: false, stop: proc.stop };
	try {
		writeFileSync(recordPath(start.taskRoot, start.kind, start.name), `${JSON.stringify(record)}\n`, { mode: 0o600 });
		children.set(key, child);
		await proc.start?.();
	} catch (error) {
		await proc.stop?.();
		children.delete(key);
		throw error;
	}
	const finished = () => {
		child.exited = true;
		if (child.stop && children.get(key) === child) children.delete(key);
	};
	void proc.exited.then(finished, finished);
	log.info("Started a dev3 task run", { kind: start.kind, name: start.name, pid: proc.pid });
	return viewOf(start.taskRoot, record);
}

function startPosixRun(start: Dev3RunStart, colourLogPath: string, exitFile: string) {
	const sink = logSink(start.logPath, colourLogPath);
	// bash for PIPESTATUS: the command's own exit code, not the sink's.
	const pipeline = `{ ${start.command}\n} 2>&1 </dev/null | ${sink}; printf '%s' "\${PIPESTATUS[0]}" > ${posixQuote(exitFile)}`;
	const proc = spawn(["bash", "-c", pipeline], {
		cwd: start.cwd,
		env: start.env,
		stdin: "ignore",
		stdout: "ignore",
		stderr: "ignore",
		...ownProcessGroup(),
	});
	return { pid: proc.pid, exited: proc.exited, start: undefined, stop: undefined };
}

/** Stops the Windows job or POSIX group; false when nothing of that kind and name was running. */
export function stopDev3Run(taskRoot: string, kind: Dev3RunKind, name: string): Promise<boolean> {
	return withRunLock(taskRoot, kind, name, () => stopUnlocked(taskRoot, kind, name));
}

async function stopUnlocked(taskRoot: string, kind: Dev3RunKind, name: string): Promise<boolean> {
	const path = recordPath(taskRoot, kind, name);
	const record = readRecord(path);
	if (!record || !(await isRunning(taskRoot, record))) return false;
	const child = children.get(`${taskRoot}\0${runFileKey(kind, name)}`);
	// A run from an earlier app is checked again right before the signal: its pid may have been reused since.
	if ((!child || child.pid !== record.pid) && !(await worksIn(record))) return false;
	if (child?.stop) await child.stop();
	else await terminateProcessGroup(record.pid, DEV3_RUN_STOP_GRACE_MS);
	writeFileSync(path, `${JSON.stringify({ ...record, stoppedAt: new Date().toISOString() })}\n`, { mode: 0o600 });
	log.info("Stopped a dev3 task run", { kind, name, pid: record.pid });
	return true;
}

/** Every run the task has a record of, newest first. */
export async function listDev3Runs(taskRoot: string, kind?: Dev3RunKind): Promise<Dev3RunView[]> {
	const dir = runsDir(taskRoot);
	if (!existsSync(dir)) return [];
	const records = readdirSync(dir)
		.filter((file) => file.endsWith(".json"))
		.map((file) => readRecord(`${dir}/${file}`))
		.filter((record): record is RunRecord => !!record && (!kind || record.kind === kind));
	const views = await Promise.all(records.map((record) => viewOf(taskRoot, record)));
	return views.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

export async function dev3RunRunning(taskRoot: string, kind: Dev3RunKind, name: string): Promise<boolean> {
	const record = readRecord(recordPath(taskRoot, kind, name));
	return !!record && (await isRunning(taskRoot, record));
}

/** The pid of a running run's process group, for the dev server's port bookkeeping. */
export async function dev3RunPid(taskRoot: string, kind: Dev3RunKind, name: string): Promise<number | null> {
	const record = readRecord(recordPath(taskRoot, kind, name));
	return record && (await isRunning(taskRoot, record)) ? record.pid : null;
}

/** The run's output after `after`, or the end of its log without one. */
export function readDev3RunLog(taskRoot: string, kind: Dev3RunKind, name: string, after: Dev3RunLogCursor | null, flood = false): Dev3RunLog {
	const record = readRecord(recordPath(taskRoot, kind, name));
	if (!record) return { text: "", cursor: null, reset: false, skipped: false };
	const coloured = !!record.colourLogPath && existsSync(record.colourLogPath);
	const same = after?.startedAt === record.startedAt && after.coloured === coloured;
	const chunk = readDevServerLogFrom(coloured ? record.colourLogPath! : record.logPath, same ? after.offset : null, flood ? DEV_SERVER_LOG_FLOOD_BYTES : undefined);
	return { text: chunk.text, cursor: { startedAt: record.startedAt, offset: chunk.offset, coloured }, reset: !!after && !same, skipped: chunk.skipped };
}

/** Teardown: stops every run of the task, dev servers and scripts alike. */
export async function stopAllDev3Runs(taskRoot: string): Promise<void> {
	for (const run of await listDev3Runs(taskRoot)) {
		if (run.running) await stopDev3Run(taskRoot, run.kind, run.name);
	}
}

export function resetDev3RunsForTests(): void {
	children.clear();
	adopted.clear();
	runLocks.clear();
}
