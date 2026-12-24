import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

describe("disableAppNap", () => {
	let nap: typeof import("../app-nap");
	beforeEach(async () => {
		vi.resetModules();
		nap = await import("../app-nap");
	});

	it("blocks the partial nap too, which caps a hidden window below agents' work", () => {
		const latencyCritical = 0xff00000000n;
		expect(nap.ACTIVITY_OPTIONS & latencyCritical).toBe(latencyCritical);
	});

	it("holds one activity that still lets the Mac sleep", async () => {
		const begin = vi.fn(async () => 1);
		await nap.disableAppNap("darwin", begin);
		await nap.disableAppNap("darwin", begin);
		expect(begin).toHaveBeenCalledTimes(1);
		const idleSystemSleepDisabled = 1n << 20n;
		expect(nap.ACTIVITY_OPTIONS & idleSystemSleepDisabled).toBe(0n);
		expect(nap.ACTIVITY_OPTIONS & 0x00ffffffn).toBe(0x00efffffn);
	});

	it.each(["linux", "win32"] as const)("does nothing on %s", async (platform) => {
		const begin = vi.fn(async () => 1);
		await nap.disableAppNap(platform, begin);
		expect(begin).not.toHaveBeenCalled();
	});

	it("never breaks startup, and a failed attempt can be repeated", async () => {
		await nap.disableAppNap("darwin", async () => { throw new Error("dlopen failed"); });
		await nap.disableAppNap("darwin", async () => null);
		const begin = vi.fn(async () => 1);
		await nap.disableAppNap("darwin", begin);
		expect(begin).toHaveBeenCalledTimes(1);
	});

	it("is called by the desktop entry", () => {
		expect(readFileSync(resolve(__dirname, "../index.ts"), "utf8")).toMatch(/^void disableAppNap\(\);$/m);
	});
});
