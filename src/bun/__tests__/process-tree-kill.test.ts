import { describe, it, expect, vi } from "vitest";
import { spawn as cpSpawn } from "child_process";
import { killProcessTree, type ProcessTreeKillDeps } from "../process-tree-kill";

function fakeDeps(
	trees: Array<Map<number, number[]> | Error>,
	opts: { groups?: boolean; liveGroups?: number[] } = {},
): ProcessTreeKillDeps & { signals: Array<[number, string]> } {
	const signals: Array<[number, string]> = [];
	let snapshot = 0;
	return {
		groups: opts.groups ?? true,
		signals,
		signal(pid, signal) {
			signals.push([pid, signal]);
			return pid > 0 || (opts.liveGroups ?? []).includes(-pid);
		},
		async processTree() {
			const tree = trees[Math.min(snapshot++, trees.length - 1)];
			if (tree instanceof Error) throw tree;
			return tree;
		},
	};
}

describe("killProcessTree", () => {
	it("kills a process-group leader's whole group with one signal and reads no process table", async () => {
		const deps = fakeDeps([new Error("ps must not run")], { liveGroups: [10] });

		expect(await killProcessTree(10, deps)).toEqual([-10]);
		expect(deps.signals).toEqual([[-10, "SIGKILL"]]);
	});

	it("falls back to freezing the tree, then one SIGKILL each, when the process leads no group", async () => {
		// A grandchild forked after the first snapshot is caught by the next one.
		const deps = fakeDeps([
			new Map([[10, [11]]]),
			new Map([[10, [11]], [11, [12]]]),
		]);

		expect(await killProcessTree(10, deps)).toEqual([10, 11, 12]);
		expect(deps.signals).toEqual([
			[-10, "SIGKILL"],
			[10, "SIGSTOP"],
			[11, "SIGSTOP"],
			[12, "SIGSTOP"],
			[10, "SIGKILL"],
			[11, "SIGKILL"],
			[12, "SIGKILL"],
		]);
	});

	it("never signals a group where there are none (Windows)", async () => {
		const deps = fakeDeps([new Map()], { groups: false });

		expect(await killProcessTree(10, deps)).toEqual([10]);
		expect(deps.signals).toEqual([[10, "SIGSTOP"], [10, "SIGKILL"]]);
	});

	it("still kills the root when the process table cannot be read", async () => {
		const deps = fakeDeps([new Error("ps failed")]);

		await expect(killProcessTree(10, deps)).rejects.toThrow("ps failed");
		expect(deps.signals[deps.signals.length - 1]).toEqual([10, "SIGKILL"]);
	});

	it("never touches a process outside the root's tree", async () => {
		const deps = fakeDeps([new Map([[10, []], [20, [21]]])]);

		expect(await killProcessTree(10, deps)).toEqual([10]);
		expect(deps.signals.map(([pid]) => pid)).not.toContain(20);
	});
});

describe.skipIf(process.platform === "win32")("killProcessTree on real processes", () => {
	function exitOf(child: ReturnType<typeof cpSpawn>): Promise<NodeJS.Signals | null> {
		return new Promise((resolve) => child.on("exit", (_code, signal) => resolve(signal)));
	}

	it("takes a detached shell and the sleep it forked as one group", async () => {
		const shell = cpSpawn("sh", ["-c", "sleep 30 & echo $!; wait"], { detached: true, stdio: ["ignore", "pipe", "ignore"] });
		const sleeper = Number(await new Promise<string>((resolve) => shell.stdout!.once("data", (chunk) => resolve(String(chunk)))));
		const exited = exitOf(shell);

		expect(await killProcessTree(shell.pid!)).toEqual([-shell.pid!]);

		expect(await exited).toBe("SIGKILL");
		// Orphaned by the kill, the sleep is reaped by init a moment later.
		await vi.waitFor(() => expect(() => process.kill(sleeper, 0)).toThrow(), { timeout: 5_000 });
	});
});
