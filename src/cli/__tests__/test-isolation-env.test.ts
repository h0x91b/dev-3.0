import { afterEach, describe, expect, it, vi } from "vitest";
import { AGENT_STORE_ENV } from "../../../test-isolation";

const FILE_HOME = process.env.HOME;

afterEach(() => {
	process.env.HOME = FILE_HOME;
});

// The Vitest config sandboxes the whole run; `test-setup.ts` then gives each file its own HOME.
describe("CLI test isolation", () => {
	it("starts workers without any agent-store redirect from the launching shell", () => {
		for (const key of AGENT_STORE_ENV) expect(process.env[key]).toBeUndefined();
	});

	it("runs this file in a HOME made by the setup file, not the run's shared one", () => {
		expect(FILE_HOME).toMatch(/[\\/]home-[^\\/]+$/);
	});

	it("makes a different HOME every time the setup file runs", async () => {
		vi.resetModules();
		await import("../test-setup");
		expect(process.env.HOME).not.toBe(FILE_HOME);
	});
});
