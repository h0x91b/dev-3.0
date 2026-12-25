import { afterEach, describe, expect, it } from "vitest";

const FILE_HOME = process.env.HOME;

afterEach(() => {
	process.env.HOME = FILE_HOME;
});

// The Vitest config sandboxes the whole run; `test-setup.ts` then gives each file its own HOME.
describe("CLI test isolation", () => {
	it("runs this file in a HOME made by the setup file, not the run's shared one", () => {
		expect(FILE_HOME).toMatch(/[\\/]home-[^\\/]+$/);
	});
});
