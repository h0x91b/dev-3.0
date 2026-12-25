import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { spawnMock, spawnSyncMock } = vi.hoisted(() => ({
	spawnMock: vi.fn(),
	spawnSyncMock: vi.fn(),
}));

vi.mock("../spawn", () => ({
	spawn: spawnMock,
	spawnSync: spawnSyncMock,
}));

// Every shell these tests name is "installed": the resolver probes the real
// filesystem, and a `$SHELL` that does not exist on the test machine would be
// discarded before the code under test ever sees it.
vi.mock("../executable", () => ({ isExecutableFile: () => true }));

// The preference comes from the user's own settings.json; these tests are about
// auto-detection, so they answer with an empty settings record.
vi.mock("../settings", () => ({ loadSettingsSync: () => ({}) }));

function fakeProc(stdout: string, stderr = "", exitCode = 0) {
	const encoder = new TextEncoder();
	return {
		exited: Promise.resolve(exitCode),
		stdout: new ReadableStream({
			start(controller) {
				controller.enqueue(encoder.encode(stdout));
				controller.close();
			},
		}),
		stderr: new ReadableStream({
			start(controller) {
				controller.enqueue(encoder.encode(stderr));
				controller.close();
			},
		}),
	};
}

describe("shell environment bootstrap", () => {
	let originalShell: string | undefined;
	let originalPlatform: string;

	beforeEach(() => {
		originalShell = process.env.SHELL;
		originalPlatform = process.platform;
		vi.resetModules();
		spawnMock.mockReset();
		spawnSyncMock.mockReset();
	});

	afterEach(() => {
		process.env.SHELL = originalShell;
		Object.defineProperty(process, "platform", { value: originalPlatform });
	});

	// awk output: sentinel + null-delimited KEY=VALUE\0 pairs.
	// The sentinel lets parseNullDelimitedEnv discard login-shell startup noise.
	function nullEnv(vars: Record<string, string>): string {
		return "\x01\x01DEV3ENV\x01\x01" + Object.entries(vars).map(([k, v]) => `${k}=${v}\0`).join("");
	}

	it("captures typed config vars plus the full exported env from the login shell", async () => {
		process.env.SHELL = "/bin/zsh";
		spawnMock.mockReturnValue(fakeProc(nullEnv({
			PATH: "/opt/homebrew/bin:/usr/bin:/bin",
			LANG: "en_US.UTF-8",
			XDG_CONFIG_HOME: "/Users/tester/.config-xdg",
			GH_CONFIG_DIR: "/Users/tester/.config-gh",
			SSH_AUTH_SOCK: "/private/tmp/com.apple.launchd.abc/Listeners",
			MDB_MCP_CONNECTION_STRING: "mongodb://user:pass@host/db",
			DD_API_KEY: "secret-key",
		})));

		const { resolveShellEnv } = await import("../shell-env");
		const result = await resolveShellEnv();

		expect(result.path).toBe("/opt/homebrew/bin:/usr/bin:/bin");
		expect(result.lang).toBe("en_US.UTF-8");
		expect(result.xdgConfigHome).toBe("/Users/tester/.config-xdg");
		expect(result.ghConfigDir).toBe("/Users/tester/.config-gh");
		expect(result.sshAuthSock).toBe("/private/tmp/com.apple.launchd.abc/Listeners");
		// User-exported credentials flow through fullEnv...
		expect(result.fullEnv).toEqual({
			MDB_MCP_CONNECTION_STRING: "mongodb://user:pass@host/db",
			DD_API_KEY: "secret-key",
		});
		// ...but the typed vars are NOT duplicated into fullEnv (owned by bootstrap).
		expect(result.fullEnv).not.toHaveProperty("PATH");
		expect(result.fullEnv).not.toHaveProperty("LANG");
		expect(result.fullEnv).not.toHaveProperty("SSH_AUTH_SOCK");
	});

	it("after a dev3 pane reset, the login shell runs without the pane's values and restores the user's own", async () => {
		const snapshot = { ...process.env };
		try {
			Object.assign(process.env, {
				SHELL: "/bin/zsh",
				DEV3_TASK_ID: "task-a",
				CLAUDE_CONFIG_DIR: "/projects/a/.claude",
				AWS_PROFILE: "project-a",
			});
			let seenAtSpawn: Record<string, string | undefined> = {};
			spawnMock.mockImplementation(() => {
				// The real spawn wrapper merges process.env at this moment, so this is the login shell's env.
				seenAtSpawn = { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, AWS_PROFILE: process.env.AWS_PROFILE };
				return fakeProc(nullEnv({ CLAUDE_CONFIG_DIR: "/Users/me/.claude-work" }));
			});
			const { resetEnvFromDev3Pane } = await import("../pane-launch-env");
			const { applyFullShellEnvToProcess, resolveShellEnv } = await import("../shell-env");

			resetEnvFromDev3Pane(process.env, "darwin");
			applyFullShellEnvToProcess(await resolveShellEnv(), true);

			expect(seenAtSpawn).toEqual({ CLAUDE_CONFIG_DIR: undefined, AWS_PROFILE: undefined });
			expect(process.env.CLAUDE_CONFIG_DIR).toBe("/Users/me/.claude-work");
			expect(process.env.AWS_PROFILE).toBeUndefined();
		} finally {
			for (const key of Object.keys(process.env)) if (!(key in snapshot)) delete process.env[key];
			Object.assign(process.env, snapshot);
		}
	});

	it("excludes runtime/internal and neutralized vars from fullEnv (denylist + prefixes)", async () => {
		process.env.SHELL = "/bin/zsh";
		spawnMock.mockReturnValue(fakeProc(nullEnv({
			MY_TOKEN: "keep-me",
			SHLVL: "3",
			PWD: "/somewhere",
			OLDPWD: "/elsewhere",
			_: "/usr/bin/awk",
			SHELL: "/bin/zsh",
			TERM: "xterm-256color",
			TMPDIR: "/var/folders/xx/T/",
			DEV3_TASK_ID: "abc123",
			DEV3_DEBUG: "1",
			BUN_INSTALL: "/Users/tester/.bun",
			// Breaks copy inside dev3's tmux panes; must never ride in via the login shell.
			CLAUDE_CODE_DISABLE_MOUSE_CLICKS: "1",
		})));

		const { resolveShellEnv } = await import("../shell-env");
		const result = await resolveShellEnv();

		// Every DEV3_* variable is internal wiring, with no carve-out: the freeze
		// collector is a saved setting now, not a shell-profile export.
		expect(result.fullEnv).toEqual({ MY_TOKEN: "keep-me" });
	});

	it("preserves multiline and '=' containing env values and strips pre-sentinel noise", async () => {
		process.env.SHELL = "/bin/zsh";
		spawnMock.mockReturnValue(fakeProc(nullEnv({
			MULTILINE_KEY: "-----BEGIN-----\nline2\nline3\n-----END-----",
			URL_WITH_EQUALS: "https://x.test/?a=1&b=2",
		})));

		const { resolveShellEnv } = await import("../shell-env");
		const result = await resolveShellEnv();

		expect(result.fullEnv?.MULTILINE_KEY).toBe("-----BEGIN-----\nline2\nline3\n-----END-----");
		expect(result.fullEnv?.URL_WITH_EQUALS).toBe("https://x.test/?a=1&b=2");

		// Login-shell startup noise before the awk sentinel is discarded.
		spawnMock.mockReturnValue(fakeProc("Welcome!\nsome=junk\n" + nullEnv({ MY_API_KEY: "secret" })));
		const noisy = await resolveShellEnv();
		expect(noisy.fullEnv).toEqual({ MY_API_KEY: "secret" });
	});

	it("disables job control (+m) so the login shell never steals the tty foreground group", async () => {
		// Under `bun run dev` the app has a controlling terminal. An interactive
		// zsh with job control (monitor) tcsetpgrp's itself (and its rc-file
		// jobs) onto that tty and, once it exits, leaves the foreground process
		// group pointing at a dead pgid — Ctrl+C then delivers SIGINT to nobody.
		process.env.SHELL = "/bin/zsh";
		spawnMock.mockReturnValue(fakeProc(nullEnv({ PATH: "/usr/bin" })));

		const { resolveShellEnv } = await import("../shell-env");
		await resolveShellEnv();

		const args = spawnMock.mock.calls[0][0] as string[];
		expect(args.slice(0, 3)).toEqual(["/bin/zsh", "+m", "-ilc"]);
	});

	describe("getShellRcFiles", () => {
		const home = "/Users/tester";

		it("appends to an existing bash login profile instead of shadowing it", async () => {
			const { getShellRcFiles } = await import("../shell-env");
			// User has only ~/.profile — creating a fresh .bash_profile would
			// stop login bash from sourcing it, so we must reuse .profile.
			const onlyProfile = (p: string) => p === `${home}/.profile`;
			const files = getShellRcFiles("/bin/bash", home, onlyProfile);
			expect(files).toEqual([`${home}/.profile`, `${home}/.bashrc`]);
			// With several present, .bash_profile wins over .bash_login and .profile.
			expect(getShellRcFiles("/bin/bash", home, () => true)).toEqual([`${home}/.bash_profile`, `${home}/.bashrc`]);
		});
	});
});
