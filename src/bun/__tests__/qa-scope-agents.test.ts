import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { qaSyntheticAgents, writeQaAgents } from "../../../scripts/qa-scope";
import { testScopedPath } from "../../../test-scoped-path";
import { assertQaScopeAgent, qaAgentsFirst, qaScopedCommand } from "../../shared/qa-scope";
import { resolveAccountHome } from "../../shared/user-home";
import { spawn } from "../spawn";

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

	it("allows a launch only when it runs a file of the stand-in folder", () => {
		const { bin, dir, env } = scoped("qa-allowlist");
		const custom = executable(join(dir, "my-fake"));
		writeQaAgents(bin, qaSyntheticAgents(dir, ""));
		for (const command of ["bash", "my-fake", custom, `env A=1 ${custom} --x`]) expect(() => assertQaScopeAgent(command, env), command).not.toThrow();
		symlinkSync("/bin/ls", join(dir, "linked"));
		for (const command of ["/opt/homebrew/bin/claude", "/tmp/renamed-claude", "npx claude", "bash /tmp/x.sh", "$(which claude)", join(dir, "linked"), join(bin, "claude")]) {
			expect(() => assertQaScopeAgent(command, env), command).toThrow(/never runs a real agent program/);
		}
		// Without the generated folder nothing can be proved synthetic.
		expect(() => assertQaScopeAgent("claude", { DEV3_QA_SCOPE: "seeded" })).toThrow();
		expect(() => assertQaScopeAgent("/opt/homebrew/bin/claude", {})).not.toThrow();
		expect(() => assertQaScopeAgent("/opt/homebrew/bin/claude", { ...env, DEV3_QA_SCOPE: "0" })).not.toThrow();
	});

	it("refuses a stand-in folder that could hold a real agent", () => {
		const { dir } = scoped("qa-folder");
		expect(() => qaSyntheticAgents(dir, `/usr/bin${delimiter}${dir}`)).toThrow(/is on PATH/);
		expect(() => qaSyntheticAgents("stand-ins", "")).toThrow(/absolute folder/);
		symlinkSync("/bin/ls", join(dir, "claude"));
		expect(() => qaSyntheticAgents(dir, "")).toThrow(/link out of its folder/);
	});

	it("swaps an agent program at the spawn seam and keeps the stand-ins first on PATH", () => {
		const { bin, dir, env } = scoped("qa-spawn");
		expect(qaScopedCommand(["/opt/homebrew/bin/codex", "app-server"], env)).toEqual([join(bin, "codex"), "app-server"]);
		expect(qaScopedCommand(["git", "status"], env)).toEqual(["git", "status"]);
		expect(qaScopedCommand([executable(join(dir, "claude"))], env)).toEqual([join(dir, "claude")]);
		expect(qaScopedCommand(["codex"], {})).toEqual(["codex"]);
		expect(() => qaScopedCommand(["codex"], { DEV3_QA_SCOPE: "seeded" })).toThrow();
		expect(qaAgentsFirst(["/a", bin, "/b"].join(delimiter), env)).toBe([bin, "/a", "/b"].join(delimiter));

		for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
		const start = vi.spyOn(Bun, "spawn");
		spawn(["claude", "--version"], { env: { PATH: "/real/bin" } });
		const [cmd, opts] = start.mock.calls[0] as unknown as [string[], { env: Record<string, string> }];
		expect(cmd).toEqual([join(bin, "claude"), "--version"]);
		expect(opts.env.PATH).toBe(`${bin}${delimiter}/real/bin`);
		start.mockRestore();
	});

	it("answers for the account's own home with the scope's, which the account database cannot know", () => {
		vi.stubEnv("HOME", "/tmp/scope/home");
		vi.stubEnv("DEV3_QA_SCOPE", "seeded");
		expect(resolveAccountHome(() => "/Users/me")).toBe("/tmp/scope/home");
		vi.stubEnv("DEV3_QA_SCOPE", "0");
		expect(resolveAccountHome(() => "/Users/me")).toBe("/Users/me");
	});
});
