import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pollWaitForFaster, TEST_WAIT_FOR_INTERVAL_MS } from "../../../test-wait-for";

const repoRoot = join(import.meta.dirname, "..", "..", "..");

describe("faster vi.waitFor polling", () => {
	it("defaults the interval and keeps whatever the caller passed", () => {
		const seen: unknown[] = [];
		const fakeVi = { waitFor: (_callback: unknown, options: unknown) => seen.push(options) } as never;
		pollWaitForFaster(fakeVi);
		const { waitFor } = fakeVi as { waitFor: (callback: () => void, options?: unknown) => void };

		waitFor(() => {});
		waitFor(() => {}, 2000);
		waitFor(() => {}, { timeout: 100 });
		waitFor(() => {}, { interval: 200 });

		expect(seen).toEqual([
			{ interval: TEST_WAIT_FOR_INTERVAL_MS },
			{ timeout: 2000, interval: TEST_WAIT_FOR_INTERVAL_MS },
			{ interval: TEST_WAIT_FOR_INTERVAL_MS, timeout: 100 },
			{ interval: 200 },
		]);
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
