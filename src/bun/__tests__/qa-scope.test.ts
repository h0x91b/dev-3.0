import { describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { qaFixtureProject, qaLaunchEnv, qaScopeEnv, qaScopeResetHint, qaScopeRoot, qaTmuxSocketDir, seedQaScope, stopQaScopeTmux } from "../../../scripts/qa-scope";
import { defaultAccountPaths } from "../agent-accounts";
import { DEFAULT_TMUX_SOCKET } from "../tmux/constants";
import { devProcessEnv, devShell, qaScopeMode } from "../../../scripts/dev";
import { testScopedPath } from "../../../test-scoped-path";

describe("QA scope selection", () => {
	it("stays off unless asked, accepts the flag and the env var in both modes, and refuses an unknown mode", () => {
		expect(qaScopeMode([], {})).toBeNull();
		expect(qaScopeMode(["--start"], {})).toBeNull();
		expect(qaScopeMode([], { DEV3_QA_SCOPE: "0" })).toBeNull();
		expect(qaScopeMode(["--qa"], {})).toBe("seeded");
		expect(qaScopeMode(["--qa=seeded"], {})).toBe("seeded");
		expect(qaScopeMode(["--qa=virgin"], {})).toBe("virgin");
		expect(qaScopeMode([], { DEV3_QA_SCOPE: "1" })).toBe("seeded");
		expect(qaScopeMode([], { DEV3_QA_SCOPE: "virgin" })).toBe("virgin");
		// Never silently pick a mode.
		expect(() => qaScopeMode(["--qa=readonly"], {})).toThrow(/unknown QA scope mode/);
	});

	it("gives seeded and virgin separate roots, so a fixture cannot leak into a first-run", () => {
		const seeded = qaScopeRoot("/repo/worktree", "seeded", "/tmp");
		const virgin = qaScopeRoot("/repo/worktree", "virgin", "/tmp");
		expect(seeded).not.toBe(virgin);
		expect(qaScopeRoot("/repo/other", "seeded", "/tmp")).not.toBe(seeded);
		// Stable across calls: a restart must reuse the same board.
		expect(qaScopeRoot("/repo/worktree", "seeded", "/tmp")).toBe(seeded);
	});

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

	it("starts a scoped app from a clean environment for both entry points, and leaves an unscoped run alone", () => {
		const parent = {
			PATH: "/usr/bin", HOME: "/Users/me", LANG: "en_US.UTF-8", DEV3_PORT0: "1234", DEV3_CLI_SOCKET: "/real.sock", TMUX: "/tmp/tmux-501/dev3,1,0",
			CLAUDE_CONFIG_DIR: "/Users/me/.claude", CODEX_HOME: "/Users/me/.codex", OPENAI_API_KEY: "sk", SSH_AUTH_SOCK: "/s", ZDOTDIR: "/Users/me/z", XDG_RUNTIME_DIR: "/run/me", BUN_INSTALL: "/Users/me/.bun",
		};
		const scope = qaScopeEnv("/tmp/scope");
		for (const mode of ["dev", "start"] as const) {
			const env = devProcessEnv(mode, "desktop", { root: "/repo", staticCode: null, parent, qaScope: scope });
			expect(env, mode).toMatchObject({ ...scope, LANG: "en_US.UTF-8", PATH: `/tmp/scope/agents${delimiter}/usr/bin` });
			expect(JSON.stringify(env), mode).not.toMatch(/Users\/me|real\.sock|"sk"|run\/me|SSH_AUTH_SOCK|"TMUX"/);
		}
		expect(devProcessEnv("dev", "desktop", { root: "/repo", staticCode: null, parent })).toMatchObject(parent);
	});

	it("keeps what Windows needs to start a process and nothing that names the user's profile", () => {
		const env = qaLaunchEnv(qaScopeEnv("/tmp/scope"), { Path: "C:\\bin", SystemRoot: "C:\\Windows", USERPROFILE: "C:\\Users\\me", APPDATA: "C:\\Users\\me\\x", CLAUDE_CONFIG_DIR: "C:\\Users\\me\\y" }, "win32");
		expect(env).toMatchObject({ SystemRoot: "C:\\Windows", Path: `/tmp/scope/agents${delimiter}C:\\bin` });
		expect(JSON.stringify(env)).not.toContain("Users");
	});

	it("opens no window for a scoped run unless asked", () => {
		expect(devShell([], {}, "darwin", () => true, true)).toEqual({ shell: "headless", reason: "QA scope" });
		expect(devShell([], { DEV3_DEV_HEADLESS: "0" }, "darwin", () => true, true).shell).toBe("desktop");
		expect(devShell([], {}, "darwin", () => true, false).shell).toBe("desktop");
	});

	it("keeps the scoped tmux socket path under the macOS limit", () => {
		// A typical macOS os.tmpdir(), a five-digit uid and the app's own socket name.
		const root = qaScopeRoot("/repo/worktree", "seeded", "/var/folders/zz/zyxvpxvq6csfxvn_n0000000000000/T");
		const env = qaScopeEnv(root);
		expect(`${qaTmuxSocketDir(env, 99999)}/${DEFAULT_TMUX_SOCKET}`.length).toBeLessThan(104);
	});
});

describe("QA scope seeding", () => {
	it("virgin mode creates the root and leaves it genuinely empty", () => {
		const root = testScopedPath("qa-virgin");
		const env = seedQaScope(root, "virgin");
		expect(existsSync(env.DEV3_HOME)).toBe(true);
		// The app learns it runs scoped even when `--qa` asked for it, not the env var.
		expect(env.DEV3_QA_SCOPE).toBe("virgin");
		expect(devProcessEnv("dev", "headless", { root: "/repo", staticCode: null, parent: {}, qaScope: env }).DEV3_QA_SCOPE).toBe("virgin");
		// tmux creates only its own `tmux-<uid>` dir and needs TMUX_TMPDIR to exist.
		expect(existsSync(env.TMUX_TMPDIR)).toBe(true);
		expect(existsSync(join(env.DEV3_HOME, "projects.json"))).toBe(false);
		expect(existsSync(join(root, "fixture-repo"))).toBe(false);
	});

	it("seeded mode writes one throwaway project and no tasks", () => {
		const root = testScopedPath("qa-seeded");
		const commands: string[][] = [];
		const env = seedQaScope(root, "seeded", "2026-08-21T00:00:00.000Z", (command) => commands.push(command));
		const projects = JSON.parse(readFileSync(join(env.DEV3_HOME, "projects.json"), "utf-8"));
		expect(projects).toHaveLength(1);
		expect(projects[0].path).toBe(join(root, "fixture-repo"));
		// No tasks file at all — nothing to raise a completion dialog about.
		expect(existsSync(join(env.DEV3_HOME, "data"))).toBe(false);
		// The fixture repo is a real git repo, initialised on `main` and committed to,
		// so the project's defaultBaseBranch resolves.
		expect(commands[0]).toEqual(["git", "init", "--initial-branch=main"]);
		expect(commands[commands.length - 1]).toEqual(["git", "commit", "-m", "QA fixture"]);
	});

	it("is idempotent: a second run keeps the board that is already there", () => {
		const root = testScopedPath("qa-idempotent");
		const env = seedQaScope(root, "seeded");
		const projectsFile = join(env.DEV3_HOME, "projects.json");
		const edited = JSON.parse(readFileSync(projectsFile, "utf-8"));
		edited[0].name = "renamed by the user";
		writeFileSync(projectsFile, JSON.stringify(edited));

		seedQaScope(root, "seeded");
		expect(JSON.parse(readFileSync(projectsFile, "utf-8"))[0].name).toBe("renamed by the user");
	});

	it("names a project the app can actually load", () => {
		const project = qaFixtureProject("/tmp/repo", "2026-08-21T00:00:00.000Z");
		expect(project.id).toMatch(/^[0-9a-f-]{36}$/);
		expect(project.defaultBaseBranch).toBe("main");
		// No dev script: a QA fixture must not be able to spawn a second app instance.
		expect(project.devScript).toBe("");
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

	it("uses the scoped app's tmux shim when it wrote one, so client and server versions match", () => {
		const env = seedQaScope(testScopedPath("qa-tmux-shim"), "virgin");
		mkdirSync(qaTmuxSocketDir(env), { recursive: true });
		writeFileSync(join(qaTmuxSocketDir(env), "dev3"), "");
		const calls: string[][] = [];
		stopQaScopeTmux(env, (command) => calls.push(command), "darwin");
		expect(calls[0][0]).toBe("tmux");
		mkdirSync(join(env.DEV3_HOME, "bin"), { recursive: true });
		writeFileSync(join(env.DEV3_HOME, "bin", "tmux"), "");
		calls.length = 0;
		stopQaScopeTmux(env, (command) => calls.push(command), "darwin");
		expect(calls[0][0]).toBe(join(env.DEV3_HOME, "bin", "tmux"));
	});

	it("puts kill-server before rm -rf in the reset hint", () => {
		const env = qaScopeEnv("/tmp/scope");
		const hint = qaScopeResetHint("/tmp/scope", env);
		expect(hint).toMatch(/-S \/tmp\/scope\/t\/tmux-\d+\/dev3 kill-server; rm -rf \/tmp\/scope$/);
	});
});
