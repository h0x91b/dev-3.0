import { type ChildProcess, spawn } from "node:child_process";
import { killTree } from "./fixtures/process-tree";

/** The programs one test file starts. A failure or the file's end stops all of them, with what they started. */
export class TestPrograms {
	private readonly running = new Map<ChildProcess, Promise<unknown>>();
	private stopped = false;

	run(command: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): Promise<{ code: number | null; stderr: string }> {
		if (this.stopped) return Promise.reject(new Error("the test programs were stopped"));
		const child = spawn(command, args, { ...options, stdio: ["ignore", "ignore", "pipe"] });
		const ended = new Promise<{ code: number | null; stderr: string }>((done, fail) => {
			let stderr = "";
			child.stderr.on("data", (chunk) => {
				stderr += String(chunk);
			});
			child.on("error", fail);
			child.on("close", (code) => done({ code, stderr }));
		}).finally(() => this.running.delete(child));
		this.running.set(child, ended.catch(() => {}));
		return ended;
	}

	/** Resolves once every program is gone, so their folder can be deleted; later runs are refused. */
	async stop(): Promise<void> {
		this.stopped = true;
		for (const { pid } of this.running.keys()) if (pid) killTree(pid);
		await Promise.all(this.running.values());
	}
}
