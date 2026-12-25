import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { missingOmpDefaults } from "../omp-launch-defaults";

let root: string;
let agentDir: string;
let worktree: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "omp-defaults-"));
	agentDir = join(root, "agent");
	worktree = join(root, "wt");
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(worktree, { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("omp launch defaults", () => {
	it("leaves the user's own choice in config.yml alone", () => {
		writeFileSync(join(agentDir, "config.yml"), "theme: dark\nsymbolPreset: ascii\n");
		expect(missingOmpDefaults(agentDir, worktree)).toEqual({});
	});
});
