import { describe, expect, it, vi } from "vitest";
import type { HarnessCommandNote } from "../protocol";
import { inRun, watchWorkerCommands } from "../worker-command-watch";
import { WorkerCommands, type WorkerCommandsDeps } from "../worker-commands";

function commands(platform: NodeJS.Platform, processes: [number, number][] = [], leads: (pid: number) => boolean = () => true) {
	const signals: string[] = [];
	const trees: number[] = [];
	const deps: WorkerCommandsDeps = {
		platform,
		kill: (pid, signal) => {
			if (pid < 0 && !leads(-pid)) throw new Error("ESRCH");
			signals.push(`${signal} ${pid}`);
		},
		processes: async () => processes,
		killTree: async (pid) => { trees.push(pid); },
	};
	return { live: new WorkerCommands(deps), signals, trees };
}

describe("WorkerCommands", () => {
	it.each(["darwin", "linux"] as const)("%s: freezes a command before it kills it and all it started", async (platform) => {
		const { live, signals } = commands(platform, [[11, 10], [12, 11], [30, 1]]);
		live.note({ pid: 10, state: "started", runId: "a" });
		live.note({ pid: 20, state: "started", runId: "b" });
		expect(await live.end("a")).toBe(1);
		expect(signals).toEqual(["SIGSTOP -10", "SIGKILL -10", "SIGKILL -11", "SIGKILL -12"]);
		expect(await live.end("a")).toBe(0);
		expect(await live.end()).toBe(1);
	});

	it("falls back to the process itself when it leads no group", async () => {
		const { live, signals } = commands("linux", [], () => false);
		live.note({ pid: 10, state: "started" });
		await live.end();
		expect(signals).toEqual(["SIGSTOP 10", "SIGKILL 10"]);
	});

	it("never signals the bare pid of a command that has exited: another process may own it", async () => {
		const { live, signals } = commands("linux", [], () => false);
		live.note({ pid: 10, state: "started" });
		live.note({ pid: 10, state: "exited" });
		await live.end();
		expect(signals).toEqual([]);
	});

	it("forgets a command once its output closed", async () => {
		const { live, signals } = commands("darwin");
		live.note({ pid: 10, state: "started" });
		live.note({ pid: 10, state: "closed" });
		expect(await live.end()).toBe(0);
		expect(signals).toEqual([]);
	});

	it("Windows: ends each tree by its root, and forgets a root that exited", async () => {
		const { live, signals, trees } = commands("win32");
		live.note({ pid: 10, state: "started" });
		live.note({ pid: 20, state: "started" });
		live.note({ pid: 20, state: "exited" });
		expect(await live.end()).toBe(1);
		expect(trees).toEqual([10]);
		expect(signals).toEqual([]);
	});

	it("does not wait for a process list that never comes", async () => {
		vi.useFakeTimers();
		try {
			const { live, signals } = commands("darwin");
			(live as unknown as { deps: WorkerCommandsDeps }).deps.processes = () => new Promise(() => {});
			live.note({ pid: 10, state: "started" });
			const ending = live.end();
			await vi.advanceTimersByTimeAsync(3_000);
			expect(await ending).toBe(1);
			expect(signals).toEqual(["SIGSTOP -10", "SIGKILL -10"]);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("watchWorkerCommands", () => {
	function watched() {
		const notes: HarnessCommandNote[] = [];
		const listeners: Record<string, () => void> = {};
		let bunCalls = 0;
		const bun = { spawn: (() => { bunCalls++; return { pid: 7, exited: Promise.resolve(0) }; }) as unknown };
		class ChildProcess {
			pid?: number;
			// As Bun's own: Node's spawn goes through `Bun.spawn`.
			spawn() {
				this.pid = (bun.spawn as () => { pid: number })().pid;
				return 0;
			}
			once(event: string, listener: () => void) { listeners[event] = listener; }
		}
		watchWorkerCommands({ childProcess: { ChildProcess: ChildProcess as unknown as { prototype: Record<string, unknown> } }, bun }, (note) => notes.push(note));
		return { notes, listeners, bun, ChildProcess, bunCalls: () => bunCalls };
	}

	it("tells of a Node child once, with its run and both ends", () => {
		const { notes, listeners, ChildProcess } = watched();
		inRun({ runId: "a" }, () => new ChildProcess().spawn());
		inRun({ runId: "a" }, () => { listeners.exit(); listeners.close(); });
		expect(notes).toEqual([{ pid: 7, state: "started", runId: "a" }, { pid: 7, state: "exited", runId: "a" }, { pid: 7, state: "closed", runId: "a" }]);
	});

	it("tells of a Bun child, and of one outside any run", async () => {
		const { notes, bun } = watched();
		(bun.spawn as () => unknown)();
		await vi.waitFor(() => expect(notes).toEqual([{ pid: 7, state: "started" }, { pid: 7, state: "closed" }]));
	});

	it("starts nothing for a run the host has ended", () => {
		const { notes, bun, ChildProcess, bunCalls } = watched();
		const ended = new Int32Array(new SharedArrayBuffer(4));
		inRun({ runId: "a", ended }, () => {
			Atomics.store(ended, 0, 1);
			expect(() => new ChildProcess().spawn()).toThrow("This turn was stopped");
			expect(() => (bun.spawn as () => unknown)()).toThrow("This turn was stopped");
		});
		expect(bunCalls()).toBe(0);
		expect(notes).toEqual([]);
	});
});
