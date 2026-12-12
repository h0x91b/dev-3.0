import { collectDescendants, collectProcessInfo } from "./port-scanner";
import { spawn } from "./spawn";

/** Passes looking for children forked after the previous freeze; a git tree settles in one or two. */
const FREEZE_ROUNDS = 4;

export interface ProcessTreeKillDeps {
	signal(signal: "STOP" | "9", pids: number[]): Promise<void>;
	processTree(): Promise<Map<number, number[]>>;
}

const systemDeps: ProcessTreeKillDeps = {
	async signal(signal, pids) {
		await spawn(["kill", `-${signal}`, ...pids.map(String)], { stdout: "pipe", stderr: "pipe" }).exited;
	},
	// A fresh `ps` table: a cached one predates the children forked since.
	processTree: async () => (await collectProcessInfo({ maxAgeMs: 0 })).tree,
};

/**
 * SIGKILL `pid` and every process under it, returning the pids signalled.
 * Killing the root alone orphans its children: a killed `git worktree add` left
 * its `git reset --hard` checking out for another minute and a half. The tree is
 * frozen first, so nothing forks between the `ps` snapshot and the kill.
 */
export async function killProcessTree(pid: number, deps: ProcessTreeKillDeps = systemDeps): Promise<number[]> {
	const frozen = [pid];
	try {
		await deps.signal("STOP", [pid]);
		for (let round = 0; round < FREEZE_ROUNDS; round++) {
			const known = new Set(frozen);
			const fresh = collectDescendants(pid, await deps.processTree()).filter((child) => !known.has(child));
			if (fresh.length === 0) break;
			await deps.signal("STOP", fresh);
			frozen.push(...fresh);
		}
	} finally {
		// Whatever the discovery managed, everything found (the root at least) dies.
		await deps.signal("9", frozen);
	}
	return frozen;
}
