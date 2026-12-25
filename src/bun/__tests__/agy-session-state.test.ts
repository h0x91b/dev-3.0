import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { forgetAgyTask } from "../agy-session-state";

let home: string;

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "dev3-agy-session-state-"));
});

afterEach(() => {
	rmSync(home, { recursive: true, force: true });
});

describe("forgetAgyTask", () => {
	it("never follows a task id that is not a plain path segment", () => {
		const outside = join(home, "data", "keep");
		mkdirSync(outside, { recursive: true });
		forgetAgyTask("../keep", home);
		expect(existsSync(outside)).toBe(true);
	});
});

