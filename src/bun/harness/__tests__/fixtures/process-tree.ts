/** Stops a test program and everything it started, whichever process group each is in. */
import { spawnSync } from "node:child_process";

const posix = process.platform !== "win32";

function kill(pid: number, signal: NodeJS.Signals): void {
	try {
		process.kill(pid, signal);
	} catch {
		// It is gone already.
	}
}

/** Every process below `root`, from one look at the process table. */
export function descendantsOf(root: number): number[] {
	if (!posix) return [];
	const children = new Map<number, number[]>();
	for (const line of spawnSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" }).stdout.split("\n")) {
		const [pid, parent] = line.trim().split(/\s+/).map(Number);
		if (pid && parent) children.set(parent, [...(children.get(parent) ?? []), pid]);
	}
	const found: number[] = [];
	for (const queue = [root]; queue.length; ) {
		const below = children.get(queue.pop() as number) ?? [];
		found.push(...below);
		queue.push(...below);
	}
	return found;
}

/** SIGKILL at once: proper-lockfile answers SIGTERM on the event loop, so a program stuck in a loop never does. */
export function killTree(pid: number): void {
	// Stopped first, or it starts another one while its tree is read. The caller's own process has to go on until it is done.
	if (posix && pid !== process.pid) kill(pid, "SIGSTOP");
	for (const below of descendantsOf(pid)) kill(below, "SIGKILL");
	kill(pid, "SIGKILL");
}
