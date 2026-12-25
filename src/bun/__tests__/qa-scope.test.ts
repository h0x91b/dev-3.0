import { describe, expect, it, vi } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { qaScopeEnv, qaTmuxSocketDir, seedQaScope, stopQaScopeTmux } from "../../../scripts/qa-scope";
import { defaultAccountPaths } from "../agent-accounts";
import { testScopedPath } from "../../../test-scoped-path";

describe("QA scope selection", () => {
	it("redirects every path a user file is found through into the scope, HOME included", () => {
		const scope = qaScopeEnv("/tmp/scope");
		for (const [key, value] of Object.entries(scope)) expect(value.startsWith("/tmp/scope/"), key).toBe(true);
		for (const key of ["HOME", "USERPROFILE", "CFFIXED_USER_HOME", "TMPDIR", "XDG_CONFIG_HOME", "APPDATA", "DEV3_TEST_ROOT"]) expect(scope).toHaveProperty(key);
		// Agents fall back to their folder in HOME, so the data root must sit where that HOME says.
		expect(scope.DEV3_HOME).toBe(`${scope.HOME}/.dev3.0`);
		vi.stubEnv("DEV3_PI_AGENT_HOME", scope.DEV3_PI_AGENT_HOME);
		try {
			expect(defaultAccountPaths().piAgentHome).toBe("/tmp/scope/pi-agent");
		} finally {
			vi.unstubAllEnvs();
		}
		// Its own tmux server, so its panes never join the real app's.
		expect(scope.TMUX_TMPDIR).toBe("/tmp/scope/t");
	});
});

describe("QA scope tmux lifecycle", () => {
	it("does nothing before any server started or on Windows, then kills every server in the scoped socket dir, and only there", () => {
		const env = seedQaScope(testScopedPath("qa-tmux-stop"), "virgin");
		const idle: string[][] = [];
		expect(stopQaScopeTmux(env, (command) => idle.push(command), "darwin")).toEqual([]);
		expect(stopQaScopeTmux(env, (command) => idle.push(command), "win32")).toEqual([]);
		expect(idle).toEqual([]);
		const dir = qaTmuxSocketDir(env);
		mkdirSync(dir, { recursive: true });
		for (const name of ["dev3", "dev3-live-test-1"]) writeFileSync(join(dir, name), "");
		const calls: string[][] = [];
		expect(stopQaScopeTmux(env, (command) => calls.push(command), "darwin").sort()).toEqual(["dev3", "dev3-live-test-1"]);
		expect(calls.map((command) => command.slice(1)).sort()).toEqual([
			["-S", join(dir, "dev3"), "kill-server"],
			["-S", join(dir, "dev3-live-test-1"), "kill-server"],
		]);
	});
});
