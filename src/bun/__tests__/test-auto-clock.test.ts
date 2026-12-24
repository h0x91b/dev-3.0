import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { startAutoClock, startManualClock } from "../../../test-auto-clock";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const realNow = performance.now.bind(performance);
const realImmediate = setImmediate;
const turns = async (count: number) => {
	for (let i = 0; i < count; i++) await new Promise((resolve) => realImmediate(resolve));
};

describe("test clocks", () => {
	it("jumps over long waits in the order of their delays", async () => {
		startAutoClock();
		const began = realNow();
		const start = Date.now();
		const order: string[] = [];
		await Promise.all([sleep(60_000).then(() => order.push("minute")), sleep(5).then(() => order.push("short")), sleep(3_000).then(() => order.push("pause"))]);
		expect(order).toEqual(["short", "pause", "minute"]);
		expect(Date.now() - start).toBe(60_000);
		expect(realNow() - began).toBeLessThan(2_000);
	});

	it("holds time while a file call is pending, so a short wait still sees its effect", async () => {
		const dir = mkdtempSync(join(tmpdir(), "auto-clock-"));
		const file = join(dir, "big");
		writeFileSync(file, Buffer.alloc(4 << 20));
		startAutoClock();
		let reads = 0;
		void (async () => {
			for (let i = 0; i < 5; i++) {
				await readFile(file);
				reads++;
			}
		})();
		await sleep(1);
		rmSync(dir, { recursive: true });
		expect(reads).toBe(5);
	});

	it("lets go of the time once the test installs its own fake timers", async () => {
		startAutoClock();
		vi.useFakeTimers();
		let fired = false;
		setTimeout(() => (fired = true), 10);
		await turns(20);
		expect(fired).toBe(false);
		await vi.advanceTimersByTimeAsync(10);
		expect(fired).toBe(true);
	});

	it("moves the manual clock only when the test steps it", async () => {
		startAutoClock();
		startManualClock();
		let fired = false;
		setTimeout(() => (fired = true), 10);
		await turns(20);
		expect(fired).toBe(false);
		await vi.advanceTimersByTimeAsync(10);
		expect(fired).toBe(true);
	});
});
