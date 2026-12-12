import { collectDescendants, collectProcessInfo } from "./port-scanner";

/** Passes looking for children forked after the previous freeze; a process tree settles in one or two. */
const FREEZE_ROUNDS = 4;
/** One `ps` table read; the root waits frozen meanwhile, so a wedged `ps` must not stall Cancel. */
const PROCESS_TABLE_WAIT_MS = 2_000;

export interface ProcessTreeKillDeps {
	/** Process groups exist (not Windows). */
	groups: boolean;
	/** false: no such process or group, or the signal could not be sent. */
	signal(pid: number, signal: "SIGSTOP" | "SIGKILL"): boolean;
	processTree(): Promise<Map<number, number[]>>;
}

const systemDeps: ProcessTreeKillDeps = {
	groups: process.platform !== "win32",
	signal(pid, signal) {
		try {
			process.kill(pid, signal);
			return true;
		} catch {
			return false;
		}
	},
	// A fresh table: a cached one predates the children forked since.
	async processTree() {
		let timeoutId: ReturnType<typeof setTimeout> | undefined;
		try {
			return await Promise.race([
				collectProcessInfo({ maxAgeMs: 0 }).then((info) => info.tree),
				new Promise<Map<number, number[]>>((resolve) => {
					timeoutId = setTimeout(() => resolve(new Map()), PROCESS_TABLE_WAIT_MS);
				}),
			]);
		} finally {
			if (timeoutId) clearTimeout(timeoutId);
		}
	},
};

/**
 * SIGKILL `pid` and every process under it; returns what was signalled (`-pid`
 * for a whole process group). Killing the root alone orphans its children: a
 * killed `git worktree add` left its `git reset --hard` checking out for another
 * minute and a half. See decisions/2026/12/12/reclaim-unfinished-worktree-checkout.md.
 */
export async function killProcessTree(pid: number, deps: ProcessTreeKillDeps = systemDeps): Promise<number[]> {
	// Every git dev3 runs leads its own group (`run` in git.ts): one signal takes all it spawned, with no `ps` and no window.
	if (deps.groups && deps.signal(-pid, "SIGKILL")) return [-pid];
	// Anything else: freeze the tree so nothing forks between the `ps` snapshot and the kill.
	const frozen = [pid];
	try {
		deps.signal(pid, "SIGSTOP");
		for (let round = 0; round < FREEZE_ROUNDS; round++) {
			const known = new Set(frozen);
			const fresh = collectDescendants(pid, await deps.processTree()).filter((child) => !known.has(child));
			if (fresh.length === 0) break;
			for (const child of fresh) deps.signal(child, "SIGSTOP");
			frozen.push(...fresh);
		}
	} finally {
		for (const target of frozen) deps.signal(target, "SIGKILL");
	}
	return frozen;
}
