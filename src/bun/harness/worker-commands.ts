/**
 * The commands an account worker's turns run, as the host knows them. Ending a worker's thread leaves its children
 * running, so whoever ends a turn from outside ends its commands here first: nothing goes on unseen, and a retry cannot
 * run the same command beside it. decisions/2026/12/24/harness-worker-silence-limit.md
 */
import type { HarnessCommandNote } from "./protocol";

/** A stuck `ps` or `taskkill` must not hold a dead turn open: past this, what is known is ended and the turn goes on. */
const STEP_LIMIT_MS = 3_000;

interface Command {
	pid: number;
	runId?: string;
	/** Its own process has exited; what it started may still hold its output, as a group. */
	left?: true;
}

export interface WorkerCommandsDeps {
	platform: NodeJS.Platform;
	kill: (pid: number, signal: NodeJS.Signals) => void;
	/** Every process as `[pid, parent pid]`. */
	processes: () => Promise<[number, number][]>;
	killTree: (pid: number) => Promise<void>;
}

/** Not `port-scanner.ts`, which brings tmux and settings along. Loaded on use: a sign-in host must not touch dev3's home. */
async function listProcesses(): Promise<[number, number][]> {
	const { runProbeText } = await import("../probe-spawn");
	const text = await runProbeText(["ps", "-eo", "pid=,ppid="], STEP_LIMIT_MS);
	return text.split("\n").flatMap((line) => {
		const [pid, parent] = line.trim().split(/\s+/).map(Number);
		return pid && parent ? [[pid, parent] as [number, number]] : [];
	});
}

/** Everything below `roots`, without them. */
function descendantsOf(roots: number[], processes: [number, number][]): number[] {
	const children = new Map<number, number[]>();
	for (const [pid, parent] of processes) children.set(parent, [...(children.get(parent) ?? []), pid]);
	const found = new Set(roots);
	for (const pid of found) for (const child of children.get(pid) ?? []) found.add(child);
	return [...found].slice(new Set(roots).size);
}

const defaultDeps: WorkerCommandsDeps = {
	platform: process.platform,
	kill: (pid, signal) => void process.kill(pid, signal),
	processes: listProcesses,
	killTree: async (pid) => (await import("../process-reaper")).killProcessTree(pid),
};

function within<T>(work: Promise<T>, fallback: T): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const limit = new Promise<T>((resolve) => {
		timer = setTimeout(() => resolve(fallback), STEP_LIMIT_MS);
	});
	return Promise.race([work.catch(() => fallback), limit]).finally(() => clearTimeout(timer));
}

export class WorkerCommands {
	private readonly live = new Map<number, Command>();

	constructor(private readonly deps: WorkerCommandsDeps = defaultDeps) {}

	note({ pid, state, runId }: HarnessCommandNote): void {
		if (state === "started") this.live.set(pid, { pid, ...(runId ? { runId } : {}) });
		// Windows finds a tree only through its root, and hands a free pid out again soon.
		else if (state === "closed" || this.deps.platform === "win32") this.live.delete(pid);
		else {
			const command = this.live.get(pid);
			if (command) command.left = true;
		}
	}

	/** Ends every command of `runId`, or of the whole worker, with all they started. Resolves to how many there were. */
	async end(runId?: string): Promise<number> {
		const ending = [...this.live.values()].filter((command) => runId === undefined || command.runId === runId);
		for (const { pid } of ending) this.live.delete(pid);
		if (ending.length === 0) return 0;
		if (this.deps.platform === "win32") {
			await within(Promise.all(ending.map(({ pid }) => this.deps.killTree(pid))).then(() => undefined), undefined);
			return ending.length;
		}
		// Frozen first: killing a child wakes its waiting shell, which would start the next command of `a; b`.
		for (const { pid, left } of ending) this.signal(pid, "SIGSTOP", left);
		const roots = ending.flatMap(({ pid, left }) => (left ? [] : [pid]));
		const processes = roots.length ? await within(this.deps.processes(), []) : [];
		// Not every command leads a group (an extension's own spawn), and a shell with job control starts groups of its own.
		const started = descendantsOf(roots, processes);
		for (const { pid, left } of ending) this.signal(pid, "SIGKILL", left);
		for (const pid of started) this.signal(pid, "SIGKILL");
		return ending.length;
	}

	/** To the group `pid` leads, else to `pid` alone; never to a bare pid that has already exited. */
	private signal(pid: number, signal: NodeJS.Signals, groupOnly = false): void {
		try {
			this.deps.kill(-pid, signal);
		} catch {
			if (groupOnly) return;
			try {
				this.deps.kill(pid, signal);
			} catch {
				// Already gone.
			}
		}
	}
}
