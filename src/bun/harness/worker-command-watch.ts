/**
 * The worker's side of `worker-commands.ts`: tells the host of every process a turn starts, while the thread can still
 * talk. Node's async calls (spawn, exec, execFile, fork) all go through `ChildProcess.prototype.spawn`, and `Bun.spawn`
 * is patched beside it. `Bun.$` is not seen.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { HarnessCommandNote } from "./protocol";

export interface WatchedRun {
	runId: string;
	/** The host ended this run itself and holds its result: it starts nothing more. */
	ended?: Int32Array;
}

type AnyFn = (this: unknown, ...args: unknown[]) => unknown;
interface Child {
	pid?: number;
	once(event: "exit" | "close", listener: () => void): unknown;
}

export interface CommandTargets {
	childProcess: { ChildProcess?: { prototype: Record<string, unknown> } };
	bun: { spawn: unknown } | undefined;
}

const running = new AsyncLocalStorage<WatchedRun>();

/** Runs `start` so that every process begun under it, however late, counts as `run`'s. */
export const inRun = <T>(run: WatchedRun, start: () => T): T => running.run(run, start);

export const runEnded = (ended: Int32Array | undefined): boolean => !!ended && Atomics.load(ended, 0) !== 0;

function assertGoesOn(): void {
	if (runEnded(running.getStore()?.ended)) throw new Error("This turn was stopped: it starts no command");
}

export function watchWorkerCommands(targets: CommandTargets, tell: (note: HarnessCommandNote) => void): void {
	const note = (pid: number, state: HarnessCommandNote["state"]) => {
		const runId = running.getStore()?.runId;
		tell({ pid, state, ...(runId ? { runId } : {}) });
	};
	let inNode = false;
	const prototype = targets.childProcess.ChildProcess?.prototype;
	const nodeSpawn = prototype?.spawn as AnyFn | undefined;
	if (prototype && nodeSpawn) {
		prototype.spawn = function (this: Child, ...args: unknown[]) {
			assertGoesOn();
			inNode = true;
			let result: unknown;
			try {
				result = nodeSpawn.apply(this, args);
			} finally {
				inNode = false;
			}
			const { pid } = this;
			if (pid) {
				note(pid, "started");
				this.once("exit", () => note(pid, "exited"));
				this.once("close", () => note(pid, "closed"));
			}
			return result;
		};
	}
	const bun = targets.bun;
	if (!bun) return;
	const bunSpawn = bun.spawn as AnyFn;
	bun.spawn = function (this: unknown, ...args: unknown[]) {
		// Node's own spawn goes through here too, and is told above.
		if (inNode) return bunSpawn.apply(this, args);
		assertGoesOn();
		const child = bunSpawn.apply(this, args) as { pid: number; exited: Promise<unknown> };
		note(child.pid, "started");
		const closed = () => note(child.pid, "closed");
		void child.exited.then(closed, closed);
		return child;
	};
}
