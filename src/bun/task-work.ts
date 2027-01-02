import type { ProcessCounters } from "./process-facts";
import { deriveDisplayName } from "./system-memory";

export interface TaskProcess { pid: number; ppid: number; cmdline: string; rss: number }

export type BackgroundWork = { state: "quiet" } | { state: "unknown" } | { state: "busy"; program: string };

/**
 * Measured on idle Claude and Codex sessions: a waiting agent uses about 300 ms of CPU a minute, its MCP
 * servers about 1 ms, and none of them writes to disk. decisions/2026/12/31/hibernate-on-memory-pressure.md
 */
const BUSY_CPU_MS_PER_MINUTE = 1_000;
const BUSY_WRITTEN_PER_MINUTE = 1024 * 1024;
const WINDOW_MS = 90_000;
const MIN_SPAN_MS = 20_000;
/** An MCP server starts with its agent; a command the agent runs comes later. */
const LATE_START_MS = 120_000;

const SHELL = /^(?:\S*\/)?-?(?:ba|z|da|k)?sh(?:\s|$)/;
const SHELL_COMMAND = /^(?:\S*\/)?(?:ba|z|da|k)?sh\s+(?:-\w+\s+)*-\w*c\b/;

type Reading = { at: number; counters: Map<number, ProcessCounters> };

/** Tells a waiting task that still runs a job from one that does nothing, by what its processes used lately. */
export class TaskWorkTracker {
	private readings: Reading[] = [];
	private tasks: ReadonlyMap<string, TaskProcess[]> = new Map();

	record(at: number, tasks: ReadonlyMap<string, TaskProcess[]>, read: (pid: number) => ProcessCounters | null): void {
		const counters = new Map<number, ProcessCounters>();
		for (const { pid } of [...tasks.values()].flat()) {
			const now = read(pid);
			if (now) counters.set(pid, now);
		}
		this.tasks = tasks;
		this.readings.push({ at, counters });
		while (this.readings.length > 2 && at - this.readings[1].at >= WINDOW_MS) this.readings.shift();
	}

	clear(): void {
		this.readings = [];
		this.tasks = new Map();
	}

	of(shortId: string): BackgroundWork {
		const first = this.readings[0];
		const last = this.readings[this.readings.length - 1];
		const processes = this.tasks.get(shortId);
		if (!first || !last || !processes || last.at - first.at < MIN_SPAN_MS) return { state: "unknown" };
		const byPid = new Map(processes.map((process) => [process.pid, process]));
		const minutes = (last.at - first.at) / 60_000;
		let read = false;
		for (const process of processes) {
			const now = last.counters.get(process.pid);
			// Exited since the process table was taken, or another user's: the shell that runs a `sudo` job is judged below.
			if (!now) continue;
			read = true;
			const earlier = first.counters.get(process.pid);
			// A reused pid has another start; a process younger than the window did all its work inside it.
			const before = earlier && earlier.startedMs === now.startedMs ? earlier : { cpuMs: 0, writtenBytes: 0 };
			if ((now.cpuMs - before.cpuMs) / minutes >= BUSY_CPU_MS_PER_MINUTE
				|| (now.writtenBytes - before.writtenBytes) / minutes >= BUSY_WRITTEN_PER_MINUTE) {
				return { state: "busy", program: deriveDisplayName(process.cmdline).name };
			}
			// A job can wait on the network or a timer and use nothing at all.
			const parent = byPid.get(process.ppid);
			const parentStarted = last.counters.get(process.ppid)?.startedMs;
			if (parent && parentStarted !== undefined && SHELL_COMMAND.test(process.cmdline) && !SHELL.test(parent.cmdline)
				&& now.startedMs - parentStarted >= LATE_START_MS) {
				const job = processes.find(({ ppid }) => ppid === process.pid) ?? process;
				return { state: "busy", program: deriveDisplayName(job.cmdline).name };
			}
		}
		return { state: read ? "quiet" : "unknown" };
	}
}
