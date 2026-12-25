import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { qaSyntheticAgents, writeQaAgents } from "../../../scripts/qa-scope";
import { testScopedPath } from "../../../test-scoped-path";
import { assertQaScopeAgent } from "../../shared/qa-scope";

const posix = process.platform !== "win32";

function executable(path: string, body = "echo synthetic \"$@\""): string {
	writeFileSync(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
	return path;
}

function scoped(name: string): { env: Record<string, string>; bin: string; dir: string } {
	const root = testScopedPath(name);
	const [bin, dir] = [join(root, "bin"), join(root, "stand-ins")];
	mkdirSync(dir, { recursive: true });
	return { bin, dir, env: { DEV3_QA_SCOPE: "seeded", DEV3_QA_AGENTS_BIN: bin, DEV3_QA_AGENTS_DIR: dir } };
}

afterEach(() => vi.unstubAllEnvs());

describe.skipIf(!posix)("agent programs in a QA scope", () => {
	it("refuses every agent by default and runs a stand-in with its arguments", () => {
		const { bin, dir, env } = scoped("qa-refusal");
		executable(join(dir, "claude"));
		writeQaAgents(bin, qaSyntheticAgents(dir, "/usr/bin"));
		expect(execFileSync(join(bin, "claude"), ["a b", "'c'"], { encoding: "utf-8" })).toBe("synthetic a b 'c'\n");
		const refused = spawnSync(join(bin, "codex"), ["exec"], { encoding: "utf-8" });
		expect(refused).toMatchObject({ status: 126, stdout: "" });
		expect(refused.stderr).toContain("DEV3_QA_AGENTS_DIR");
		expect(() => assertQaScopeAgent("claude", env)).not.toThrow();
		expect(() => assertQaScopeAgent("codex", env)).toThrow(/"codex" was not started/);
		// A stand-in removed from the folder is refused again on the next start.
		writeQaAgents(bin, new Map());
		expect(() => assertQaScopeAgent("claude", env)).toThrow();
	});
});
