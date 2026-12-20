import { describe, expect, it } from "vitest";
import { BATCHED_LAUNCH_ABANDONED, _batchedLaunchQueueSize, inBatchedLaunchQueue } from "../cli-socket/batched-launch-queue";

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

	it("moves on after a request that threw", async () => {
		const first = inBatchedLaunchQueue("batch-b", undefined, async () => { throw new Error("declined"); });
		const second = inBatchedLaunchQueue("batch-b", undefined, async () => "asked");
		await expect(first).rejects.toThrow("declined");
		await expect(second).resolves.toBe("asked");
	});

	it("never queues requests of different batches, or with no batch, behind each other", async () => {
		const held = deferred();
		const blocking = inBatchedLaunchQueue("batch-c", undefined, () => held.promise);
		await expect(inBatchedLaunchQueue("batch-d", undefined, async () => "other batch")).resolves.toBe("other batch");
		await expect(inBatchedLaunchQueue(null, undefined, async () => "no batch")).resolves.toBe("no batch");
		held.resolve();
		await blocking;
	});

	it("drops a waiting request whose CLI disconnected without asking, and the queue goes on", async () => {
		const held = deferred();
		const asked: string[] = [];
		const first = inBatchedLaunchQueue("batch-e", undefined, async () => { asked.push("first"); await held.promise; });
		const abort = new AbortController();
		const second = inBatchedLaunchQueue("batch-e", abort.signal, async () => { asked.push("second"); });
		const third = inBatchedLaunchQueue("batch-e", undefined, async () => { asked.push("third"); });
		abort.abort();
		await expect(second).rejects.toThrow(BATCHED_LAUNCH_ABANDONED);
		await tick();
		expect(asked).toEqual(["first"]);
		held.resolve();
		await first;
		await third;
		expect(asked).toEqual(["first", "third"]);
	});
});
