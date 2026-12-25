import { describe, expect, it } from "vitest";
import { _batchedLaunchQueueSize, inBatchedLaunchQueue } from "../cli-socket/batched-launch-queue";

function deferred() {
	let resolve!: () => void;
	const promise = new Promise<void>((r) => { resolve = r; });
	return { promise, resolve };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

describe("inBatchedLaunchQueue", () => {
	it("asks requests of one batch one at a time, in arrival order", async () => {
		const asked: number[] = [];
		const gates = [deferred(), deferred(), deferred()];
		const runs = gates.map((gate, i) => inBatchedLaunchQueue("batch-a", undefined, async () => {
			asked.push(i);
			await gate.promise;
			return i;
		}));
		await tick();
		expect(asked).toEqual([0]);
		gates[0]!.resolve();
		await tick();
		expect(asked).toEqual([0, 1]);
		gates[1]!.resolve();
		gates[2]!.resolve();
		expect(await Promise.all(runs)).toEqual([0, 1, 2]);
		await tick();
		expect(_batchedLaunchQueueSize()).toBe(0);
	});
});
