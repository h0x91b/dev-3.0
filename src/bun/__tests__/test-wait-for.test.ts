import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pollWaitForFaster, TEST_WAIT_FOR_INTERVAL_MS } from "../../../test-wait-for";

const repoRoot = join(import.meta.dirname, "..", "..", "..");

describe("faster vi.waitFor polling", () => {
	const never = () => {
		throw new Error("not yet");
	};

	it("defaults the interval and keeps whatever the caller passed", async () => {
		const seen: unknown[] = [];
		const fakeVi = { waitFor: (_callback: unknown, options: unknown) => seen.push(options) } as never;
		pollWaitForFaster(fakeVi);
		const { waitFor } = fakeVi as { waitFor: (callback: () => void, options?: unknown) => Promise<void> };

		await waitFor(never);
		await waitFor(never, 2000);
		await waitFor(never, { timeout: 100 });
		await waitFor(never, { interval: 200 });

		expect(seen).toEqual([
			{ interval: TEST_WAIT_FOR_INTERVAL_MS },
			{ timeout: 2000, interval: TEST_WAIT_FOR_INTERVAL_MS },
			{ interval: TEST_WAIT_FOR_INTERVAL_MS, timeout: 100 },
			{ interval: 200 },
		]);
	});

	it("returns without a pause once queued work makes the condition true", async () => {
		let pauses = 0;
		const fakeVi = { waitFor: () => void pauses++ } as never;
		pollWaitForFaster(fakeVi);
		const { waitFor } = fakeVi as { waitFor: <T>(callback: () => T) => Promise<T> };
		let done = false;
		setImmediate(() => setImmediate(() => (done = true)));
		expect(await waitFor(() => (done ? "ready" : never()))).toBe("ready");
		expect(pauses).toBe(0);
	});

	it("still fails with the last error, sync or async, and calls an async check once at a time", async () => {
		await expect(vi.waitFor(never, 30)).rejects.toThrow("not yet");
		let live = 0;
		let most = 0;
		const slow = async () => {
			most = Math.max(most, ++live);
			await new Promise((resolve) => setTimeout(resolve, 15));
			live--;
			never();
		};
		await expect(vi.waitFor(slow, 60)).rejects.toThrow("not yet");
		await expect(vi.waitFor(() => new Promise(() => {}), 30)).rejects.toThrow("Timed out in waitFor!");
		expect(most).toBe(1);
	});

	it("wraps only once", () => {
		const seen: unknown[] = [];
		const fakeVi = { waitFor: (_callback: unknown, options: unknown) => seen.push(options) } as never;
		pollWaitForFaster(fakeVi);
		const once = (fakeVi as { waitFor: unknown }).waitFor;
		pollWaitForFaster(fakeVi);
		expect((fakeVi as { waitFor: unknown }).waitFor).toBe(once);
	});

	it("is installed by the backend and renderer setup files", () => {
		for (const setup of ["src/bun/test-setup.ts", "src/mainview/test-setup.ts"]) {
			expect(readFileSync(join(repoRoot, setup), "utf8")).toContain("pollWaitForFaster(vi);");
		}
	});
});
