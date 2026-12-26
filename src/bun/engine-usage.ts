/**
 * How much of dev3's own process is the dev3 Agent engine. What of it runs there is threads, not processes, so no process
 * table shows it (the harness process is counted whole, `engineProcesses`); the OS counts the CPU time of each named thread.
 */
import type { ProcessFacts } from "./process-facts";

/** The names the workers are started with (`account-worker.ts`, `process-link.ts`, `command-thread.ts`). */
const ENGINE_THREADS: ReadonlySet<string> = new Set(["dev3-harness", "dev3-harness-link", "dev3-commands"]);

export class EngineShare {
	private last: Map<string, number> | null = null;

	/** The engine's part of the CPU this process used since the last call, 0..1. Null when no engine thread can be told apart. */
	read(facts: ProcessFacts): number | null {
		const threads = facts.threads();
		const last = this.last;
		this.last = new Map(threads.map(({ id, cpuMs }) => [id, cpuMs]));
		if (!last || !threads.some(({ name }) => ENGINE_THREADS.has(name))) return null;
		let engine = 0;
		let all = 0;
		for (const { id, name, cpuMs } of threads) {
			const spent = Math.max(0, cpuMs - (last.get(id) ?? 0));
			all += spent;
			if (ENGINE_THREADS.has(name)) engine += spent;
		}
		return all > 0 ? engine / all : 0;
	}
}
