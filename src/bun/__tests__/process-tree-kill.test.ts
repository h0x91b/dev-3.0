import { describe, it, expect } from "vitest";
import { killProcessTree, type ProcessTreeKillDeps } from "../process-tree-kill";

function fakeDeps(trees: Array<Map<number, number[]> | Error>): ProcessTreeKillDeps & { signals: Array<[string, number[]]> } {
	const signals: Array<[string, number[]]> = [];
	let snapshot = 0;
	return {
		signals,
		async signal(signal, pids) {
			signals.push([signal, [...pids]]);
		},
		async processTree() {
			const tree = trees[Math.min(snapshot++, trees.length - 1)];
			if (tree instanceof Error) throw tree;
			return tree;
		},
	};
}

describe("killProcessTree", () => {
	it("freezes the root, then every child it finds, before one SIGKILL takes them all", async () => {
		// A grandchild forked after the first snapshot is caught by the next one.
		const deps = fakeDeps([
			new Map([[10, [11]]]),
			new Map([[10, [11]], [11, [12]]]),
		]);

		expect(await killProcessTree(10, deps)).toEqual([10, 11, 12]);
		expect(deps.signals).toEqual([
			["STOP", [10]],
			["STOP", [11]],
			["STOP", [12]],
			["9", [10, 11, 12]],
		]);
	});

	it("still kills the root when the process table cannot be read", async () => {
		const deps = fakeDeps([new Error("ps failed")]);

		await expect(killProcessTree(10, deps)).rejects.toThrow("ps failed");
		expect(deps.signals[deps.signals.length - 1]).toEqual(["9", [10]]);
	});

	it("never touches a process outside the root's tree", async () => {
		const deps = fakeDeps([new Map([[10, []], [20, [21]]])]);

		expect(await killProcessTree(10, deps)).toEqual([10]);
		expect(deps.signals).toEqual([["STOP", [10]], ["9", [10]]]);
	});
});
