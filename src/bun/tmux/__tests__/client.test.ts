import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import { TmuxClient, TmuxMissingCwdError } from "../client";
import { TmuxError, TmuxSpawnError, isTmuxError, isTmuxSpawnError, isTmuxTimeoutError } from "../errors";
import {
	PANE_ID_FORMAT,
	PANE_IN_MODE_FORMAT,
	SESSION_OVERVIEW_FORMAT,
	WINDOW_SWITCHER_FORMAT,
	STATUS_GEOMETRY_FORMAT,
} from "../formats";
import { activeTmuxConfigPath } from "../config";
import { tmuxSocketPath } from "../socket-files";
import { DEV3_HOME } from "../../paths";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// The client is constructed with an INJECTED fake spawn — the only seam its
// own tests use. Assertions target external behavior: the argv handed to
// spawn and the typed structures returned.

function makeProc(overrides: Partial<Record<string, unknown>> = {}) {
	return {
		pid: 42,
		kill: vi.fn(),
		stdout: "",
		stderr: "",
		exited: Promise.resolve(0),
		terminal: { close: vi.fn(), resize: vi.fn(), write: vi.fn() },
		...overrides,
	};
}

function makeClient(result: Partial<Record<string, unknown>> = {}) {
	const spawnFn = vi.fn().mockReturnValue(makeProc(result));
	const client = new TmuxClient({ cwdExists: () => true, spawn: spawnFn as never });
	return { client, spawnFn };
}

function argvOf(spawnFn: ReturnType<typeof vi.fn>, call = 0): string[] {
	return spawnFn.mock.calls[call][0] as string[];
}

beforeEach(() => {
	vi.clearAllMocks();
});

describe("argv construction", () => {
	it("targets the per-call socket, else the constructor socket (default dev3), and pipes stdio", async () => {
		const { client, spawnFn } = makeClient();
		await client.hasSession("dev3-abc12345", { socket: "my-sock" });
		expect(argvOf(spawnFn)).toEqual(["tmux", "-L", "my-sock", "has-session", "-t", "dev3-abc12345"]);
		expect(spawnFn.mock.calls[0][1]).toEqual({ stdout: "pipe", stderr: "pipe" });
		await client.hasSession("dev3-abc12345");
		expect(argvOf(spawnFn, 1).slice(0, 3)).toEqual(["tmux", "-L", "dev3"]);

		const customSpawn = vi.fn().mockReturnValue(makeProc());
		const custom = new TmuxClient({ cwdExists: () => true, spawn: customSpawn as never, socket: "custom" });
		await custom.killSession("s");
		expect(argvOf(customSpawn).slice(0, 3)).toEqual(["tmux", "-L", "custom"]);
	});

	it("killServer kills the server AND unlinks the socket file, even when there is no server to kill", async () => {
		const root = mkdtempSync(join(tmpdir(), "dev3-socket-file-"));
		const previous = process.env.TMUX_TMPDIR;
		process.env.TMUX_TMPDIR = root;
		try {
			for (const [socket, result] of [
				["dev3-live-test-42", {}],
				["dev3-live-test-43", { exited: Promise.resolve(1), stderr: "no server running" }],
			] as const) {
				const socketPath = tmuxSocketPath(socket);
				mkdirSync(dirname(socketPath), { recursive: true });
				writeFileSync(socketPath, "");
				const { client, spawnFn } = makeClient(result);
				await expect(client.killServer({ socket }), socket).resolves.toBeUndefined();
				expect(argvOf(spawnFn), socket).toEqual(["tmux", "-L", socket, "kill-server"]);
				expect(existsSync(socketPath), socket).toBe(false);
			}
		} finally {
			if (previous === undefined) delete process.env.TMUX_TMPDIR;
			else process.env.TMUX_TMPDIR = previous;
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("stopServer throws on a refused kill-server (keeping the socket file) but counts no server as stopped", async () => {
		const root = mkdtempSync(join(tmpdir(), "dev3-socket-file-"));
		const previous = process.env.TMUX_TMPDIR;
		process.env.TMUX_TMPDIR = root;
		try {
			const refusedPath = tmuxSocketPath("dev3-live-test-44");
			mkdirSync(dirname(refusedPath), { recursive: true });
			writeFileSync(refusedPath, "");
			const { client: refused } = makeClient({ exited: Promise.resolve(1), stderr: "server exited unexpectedly" });
			await expect(refused.stopServer({ socket: "dev3-live-test-44" })).rejects.toThrow(/kill-server failed/);
			expect(existsSync(refusedPath)).toBe(true);

			const gonePath = tmuxSocketPath("dev3-live-test-45");
			writeFileSync(gonePath, "");
			const { client, spawnFn } = makeClient({ exited: Promise.resolve(1), stderr: "no server running on /tmp/x" });
			await expect(client.stopServer({ socket: "dev3-live-test-45" })).resolves.toBeUndefined();
			expect(argvOf(spawnFn)).toEqual(["tmux", "-L", "dev3-live-test-45", "kill-server"]);
			expect(existsSync(gonePath)).toBe(false);
		} finally {
			if (previous === undefined) delete process.env.TMUX_TMPDIR;
			else process.env.TMUX_TMPDIR = previous;
			rmSync(root, { recursive: true, force: true });
		}
	});
});

describe("hasSession", () => {
	it("maps exit 0 to true and non-zero to false (no throw)", async () => {
		const { client } = makeClient({ exited: Promise.resolve(0) });
		expect(await client.hasSession("s")).toBe(true);
		const { client: gone } = makeClient({ exited: Promise.resolve(1) });
		expect(await gone.hasSession("s")).toBe(false);
	});

	it("propagates a launch failure as TmuxSpawnError that keeps its cause", async () => {
		const cause = new Error("posix_spawn ENOENT");
		const spawnFn = vi.fn(() => { throw cause; });
		const client = new TmuxClient({ cwdExists: () => true, spawn: spawnFn as never });
		const err = await client.hasSession("s").catch((e: unknown) => e);
		expect(isTmuxSpawnError(err)).toBe(true);
		expect((err as TmuxSpawnError).cause).toBe(cause);
	});
});

describe("error model", () => {
	it("wraps a non-zero exit in TmuxError with args/exitCode/stderr", async () => {
		const { client } = makeClient({ exited: Promise.resolve(1), stderr: "can't find session: x\n" });
		let caught: unknown;
		try {
			await client.killSession("x");
		} catch (err) {
			caught = err;
		}
		expect(isTmuxError(caught)).toBe(true);
		const err = caught as TmuxError;
		expect(err.exitCode).toBe(1);
		expect(err.stderr).toBe("can't find session: x");
		expect(err.args[0]).toBe("kill-session");
	});

	it("bestEffort swallows TmuxError but not launch failures", async () => {
		const { client } = makeClient({ exited: Promise.resolve(1), stderr: "nope" });
		await expect(client.killSession("x", { bestEffort: true })).resolves.toBeUndefined();

		const spawnFn = vi.fn(() => { throw new Error("EACCES"); });
		const broken = new TmuxClient({ cwdExists: () => true, spawn: spawnFn as never });
		await expect(broken.killSession("x", { bestEffort: true })).rejects.toBeInstanceOf(TmuxSpawnError);
	});

	it("tailors the launch-failure hint per platform", () => {
		const mac = new TmuxSpawnError("/opt/homebrew/bin/tmux", new Error("ENOENT"), "darwin", () => true);
		expect(mac.message).toContain("Full Disk Access");

		// A deleted Linux binary is gone; do not send the user to Full Disk Access.
		const binary = "/home/linuxbrew/.linuxbrew/opt/tmux@3.6/bin/tmux";
		const linux = new TmuxSpawnError(binary, new Error("ENOENT"), "linux", () => false);
		expect(linux.message).not.toContain("Full Disk Access");
		expect(linux.message).not.toContain("path resolves");
		expect(linux.message).toContain("No tmux binary exists at that path");
		expect(linux.message).toContain("brew install h0x91b/dev3/tmux@3.6");
		expect(linux.message).toContain("reload dev3");

		const bare = new TmuxSpawnError("tmux", new Error("ENOENT"), "linux", () => true);
		expect(bare.message).toContain("No tmux binary exists on PATH");

		const win = new TmuxSpawnError("tmux", new Error("not found"), "win32");
		expect(win.message).not.toContain("Full Disk Access");
		expect(win.message).toContain("POSIX-only");
	});

	it("checks the real file system for a Linux binary by default", () => {
		const dir = mkdtempSync(join(tmpdir(), "tmux-spawn-hint-"));
		try {
			const binary = join(dir, "tmux");
			expect(new TmuxSpawnError(binary, new Error("ENOENT"), "linux").message).toContain("No tmux binary exists");
			writeFileSync(binary, "");
			expect(new TmuxSpawnError(binary, new Error("EACCES"), "linux").message).toContain("exists but could not be executed");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("list/parse methods", () => {
	it("listPanes parses rows through the format declaration", async () => {
		const { client, spawnFn } = makeClient({ stdout: "%1\n%2\n" });
		const rows = await client.listPanes(PANE_ID_FORMAT, { target: "dev3-abc" });
		expect(rows).toEqual([{ paneId: "%1" }, { paneId: "%2" }]);
		expect(argvOf(spawnFn)).toEqual(["tmux", "-L", "dev3", "list-panes", "-t", "dev3-abc", "-F", "#{pane_id}"]);

		const { client: session, spawnFn: sessionSpawn } = makeClient({ stdout: "%1\t1\n" });
		await session.listPanes(PANE_IN_MODE_FORMAT, { target: "dev3-abc", scope: "session" });
		expect(argvOf(sessionSpawn)).toContain("-s");

		const { client: server, spawnFn: serverSpawn } = makeClient({ stdout: "" });
		await server.listPanes(PANE_ID_FORMAT, { scope: "server" });
		expect(argvOf(serverSpawn)).toContain("-a");
		expect(argvOf(serverSpawn)).not.toContain("-t");

		await expect(client.listPanes(PANE_ID_FORMAT, {})).rejects.toThrow(/target is required/);
	});

	it("listWindows and listSessions pass the format string", async () => {
		// The pane title is the free-text tail: a TAB inside it must not shift the columns.
		const { client, spawnFn } = makeClient({ stdout: "@1\t0\t1\t2\t1700\t0\tbox\tbox.local\tmain\tBuilder\tb25d,80x24,0,0,1\tFix\tauth\n" });
		const windows = await client.listWindows(WINDOW_SWITCHER_FORMAT, { target: "dev3-abc" });
		expect(windows).toEqual([{ windowId: "@1", index: 0, active: true, panes: 2, activity: 1700, bell: false, hostShort: "box", host: "box.local", name: "main", customName: "Builder", layout: "b25d,80x24,0,0,1", title: "Fix\tauth" }]);
		expect(argvOf(spawnFn)).toContain(WINDOW_SWITCHER_FORMAT.formatString);

		const { client: sessions, spawnFn: sessionsSpawn } = makeClient({ stdout: "dev3-a\t1\t123\t/tmp\n" });
		const rows = await sessions.listSessions(SESSION_OVERVIEW_FORMAT);
		expect(rows[0]).toMatchObject({ name: "dev3-a", windowCount: 1, createdAt: 123, cwd: "/tmp" });
		expect(argvOf(sessionsSpawn)[3]).toBe("list-sessions");
	});

	it("displayMessage returns the first parsed row or null", async () => {
		const { client, spawnFn } = makeClient({ stdout: "51\t50\ton\tbottom\n" });
		const row = await client.displayMessage(STATUS_GEOMETRY_FORMAT, { target: "dev3-abc" });
		expect(row).toEqual({ clientHeight: 51, windowHeight: 50, status: "on", statusPosition: "bottom" });
		expect(argvOf(spawnFn)).toEqual([
			"tmux", "-L", "dev3", "display-message", "-p", "-t", "dev3-abc", STATUS_GEOMETRY_FORMAT.formatString,
		]);

		const { client: empty } = makeClient({ stdout: "" });
		expect(await empty.displayMessage(STATUS_GEOMETRY_FORMAT, { target: "x" })).toBeNull();

		const { client: active } = makeClient({ stdout: "%7\n" });
		expect(await active.activePaneId("dev3-abc")).toBe("%7");
		const { client: blank } = makeClient({ stdout: "\n" });
		expect(await blank.activePaneId("dev3-abc")).toBeNull();
	});
});

describe("splitWindow / newWindow", () => {
	it("builds the full flag set in canonical order and returns the pane id", async () => {
		const { client, spawnFn } = makeClient({ stdout: "%9\n", stderr: "warn\n" });
		const result = await client.splitWindow({
			target: "dev3-abc",
			orientation: "horizontal",
			size: "40%",
			printPaneId: true,
			env: { A: "1", B: "2" },
			cwd: "/wt",
			command: "zsh",
			socket: "s1",
		});
		expect(result).toEqual({ paneId: "%9", stderr: "warn\n" });
		expect(argvOf(spawnFn)).toEqual([
			"tmux", "-L", "s1", "split-window", "-d", "-h",
			"-l", "40%",
			"-P", "-F", "#{pane_id}",
			"-e", "A=1", "-e", "B=2",
			"-t", "dev3-abc", "-c", "/wt", "zsh",
		]);
	});

	it("vertical orientation maps to -v, before to -b, no -P without printPaneId", async () => {
		const { client, spawnFn } = makeClient({ stdout: "" });
		const result = await client.splitWindow({ target: "t", orientation: "vertical", before: true });
		expect(result.paneId).toBeNull();
		const argv = argvOf(spawnFn);
		expect(argv).toContain("-v");
		expect(argv).toContain("-b");
		expect(argv).not.toContain("-P");

		const { client: failing } = makeClient({ exited: Promise.resolve(1), stderr: "pane too small" });
		await expect(failing.splitWindow({ target: "t", orientation: "vertical" })).rejects.toBeInstanceOf(TmuxError);
	});

	it("splits across the whole window with -f, ahead of -l and the target", async () => {
		const { client, spawnFn } = makeClient({ stdout: "%4\n" });
		await client.splitWindow({ target: "%2", orientation: "horizontal", full: true, printPaneId: true });
		expect(argvOf(spawnFn)).toEqual(["tmux", "-L", "dev3", "split-window", "-d", "-h", "-f", "-P", "-F", "#{pane_id}", "-t", "%2"]);
	});

	it("newWindow passes -n name and returns the pane id", async () => {
		const { client, spawnFn } = makeClient({ stdout: "%3\n" });
		const result = await client.newWindow({ target: "dev3-abc:", name: "make:test", printPaneId: true, cwd: "/wt", command: "cmd" });
		expect(result.paneId).toBe("%3");
		expect(argvOf(spawnFn)).toEqual([
			"tmux", "-L", "dev3", "new-window", "-n", "make:test",
			"-P", "-F", "#{pane_id}", "-t", "dev3-abc:", "-c", "/wt", "cmd",
		]);

		await client.newWindow({ target: "dev3-abc:", name: "Runs", detached: true, printPaneId: true, env: { DEV3_TASK_SEQ: "7" }, command: "cmd" });
		expect(argvOf(spawnFn, 1)).toEqual([
			"tmux", "-L", "dev3", "new-window", "-d", "-n", "Runs",
			"-P", "-F", "#{pane_id}", "-e", "DEV3_TASK_SEQ=7", "-t", "dev3-abc:", "cmd",
		]);
	});
});

describe("splitWindow focus", () => {
	it("splits in the background; only an explicit user action selects exactly the pane it created", async () => {
		const { client: quiet, spawnFn: quietSpawn } = makeClient({ stdout: "" });
		await quiet.splitWindow({ target: "dev3-abc", orientation: "vertical" });
		expect(quietSpawn).toHaveBeenCalledTimes(1);
		expect(argvOf(quietSpawn, 0)).toEqual(["tmux", "-L", "dev3", "split-window", "-d", "-v", "-t", "dev3-abc"]);

		const { client, spawnFn } = makeClient({ stdout: "%14\n" });
		const result = await client.splitWindow({ target: "dev3-abc", orientation: "horizontal", focus: true });
		expect(argvOf(spawnFn, 0)).toEqual(["tmux", "-L", "dev3", "split-window", "-d", "-h", "-P", "-F", "#{pane_id}", "-t", "dev3-abc"]);
		expect(argvOf(spawnFn, 1)).toEqual(["tmux", "-L", "dev3", "select-pane", "-t", "%14"]);
		expect(result.paneId).toBe("%14");
	});
});

describe("newWindow focus", () => {
	it("an explicit user action creates the window, then selects exactly the pane it got", async () => {
		const { client, spawnFn } = makeClient({ stdout: "%12\n" });
		const result = await client.newWindow({ target: "dev3-abc:", cwd: "/wt", focus: true });
		expect(argvOf(spawnFn, 0)).toEqual(["tmux", "-L", "dev3", "new-window", "-P", "-F", "#{pane_id}", "-t", "dev3-abc:", "-c", "/wt"]);
		expect(argvOf(spawnFn, 1)).toEqual(["tmux", "-L", "dev3", "select-window", "-t", "%12"]);
		// The caller did not ask for the pane id, so the contract stays "null".
		expect(result.paneId).toBeNull();

		// Without focus nothing is selected — the window stays in the background.
		const { client: quiet, spawnFn: quietSpawn } = makeClient({ stdout: "" });
		await quiet.newWindow({ target: "dev3-abc:" });
		expect(quietSpawn).toHaveBeenCalledTimes(1);
	});
});

describe("newSessionDetached", () => {
	it("starts detached with -f, env flags, and pins the client cwd to DEV3_HOME", async () => {
		const { client, spawnFn } = makeClient({ stderr: "" });
		const { stderr } = await client.newSessionDetached({
			sessionName: "dev3-dev-abc",
			cwd: "/wt",
			env: { DEV3_TASK_ID: "t1" },
			command: "bash dev.sh",
		});
		expect(stderr).toBe("");
		expect(argvOf(spawnFn)).toEqual([
			"tmux", "-L", "dev3", "-f", activeTmuxConfigPath(), "new-session", "-d",
			"-e", "DEV3_TASK_ID=t1",
			"-s", "dev3-dev-abc", "-c", "/wt", "bash dev.sh",
		]);
		// Decision 103: a tmux server started by this client must never inherit
		// a mortal worktree cwd.
		expect(spawnFn.mock.calls[0][1]).toMatchObject({ cwd: DEV3_HOME });

		const { client: dup } = makeClient({ exited: Promise.resolve(1), stderr: "duplicate session" });
		await expect(dup.newSessionDetached({ sessionName: "s", cwd: "/wt" })).rejects.toMatchObject({
			name: "TmuxError",
			stderr: "duplicate session",
		});
	});

	it("chains pipe-pane onto the SAME invocation, after the command", async () => {
		const { client, spawnFn } = makeClient({ stderr: "" });
		await client.newSessionDetached({
			sessionName: "dev3-dev-abc",
			cwd: "/wt",
			command: "bash dev.sh",
			pipeTo: "'/bin/dev3' __dev-server-log '/tasks/abc/logs/dev-server.log'",
		});
		// One invocation is the whole point: a pipe-pane sent as a second tmux
		// command attaches after the pane has already printed (measured: 4 runs in
		// 5 lost the first line), which is the output that explains a crash.
		expect(argvOf(spawnFn)).toEqual([
			"tmux", "-L", "dev3", "-f", activeTmuxConfigPath(), "new-session", "-d",
			"-s", "dev3-dev-abc", "-c", "/wt", "bash dev.sh",
			";", "pipe-pane", "-o", "-t", "dev3-dev-abc",
			"'/bin/dev3' __dev-server-log '/tasks/abc/logs/dev-server.log'",
		]);
	});

});

describe("spawnAttachedSession", () => {
	it("builds -f config new-session [-A] -c cwd -e… -s name cmd and pins client cwd", () => {
		const { client, spawnFn } = makeClient();
		const terminal = { cols: 220, rows: 50, data: vi.fn() };
		const proc = client.spawnAttachedSession({
			socket: "s1",
			sessionName: "dev3-abc12345",
			configFile: "/tmp/conf",
			cwd: "/wt",
			attachIfExists: true,
			envFlags: { K: "v" },
			command: "zsh",
			terminal,
		});
		expect(proc).toBeDefined();
		expect(argvOf(spawnFn)).toEqual([
			"tmux", "-L", "s1", "-f", "/tmp/conf", "new-session", "-A",
			"-c", "/wt", "-e", "K=v", "-s", "dev3-abc12345", "zsh",
		]);
		expect(spawnFn.mock.calls[0][1]).toMatchObject({
			terminal,
			env: { TERM: "xterm-256color" },
			cwd: DEV3_HOME,
		});

		// Without attachIfExists there is no -A, and a launch failure is wrapped.
		client.spawnAttachedSession({
			sessionName: "dev3-cl-abc",
			configFile: "/tmp/conf",
			cwd: "/wt",
			terminal: { cols: 1, rows: 1, data: vi.fn() },
		});
		expect(argvOf(spawnFn, 1)).not.toContain("-A");

		const throwing = vi.fn(() => { throw new Error("ENOENT"); });
		const broken = new TmuxClient({ cwdExists: () => true, spawn: throwing as never });
		expect(() => broken.spawnAttachedSession({
			sessionName: "s", configFile: "/c", cwd: "/w",
			terminal: { cols: 1, rows: 1, data: vi.fn() },
		})).toThrow(TmuxSpawnError);
	});

	it("gives the client TERM, LANG and HOME even when the app env has none of them", () => {
		const saved = { TERM: process.env.TERM, LANG: process.env.LANG, HOME: process.env.HOME };
		delete process.env.TERM;
		delete process.env.LANG;
		delete process.env.HOME;
		try {
			const { client, spawnFn } = makeClient();
			client.spawnAttachedSession({
				sessionName: "dev3-cl-abc",
				configFile: "/tmp/conf",
				cwd: "/wt",
				terminal: { cols: 1, rows: 1, data: vi.fn() },
			});
			expect(spawnFn.mock.calls[0][1]).toMatchObject({
				env: { TERM: "xterm-256color", LANG: "en_US.UTF-8", HOME: "/" },
			});
		} finally {
			for (const [key, value] of Object.entries(saved)) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
		}
	});
});

describe("command methods build the documented argv", () => {
	const CASES: Array<[string, (c: TmuxClient) => Promise<void>, string[]]> = [
		["selectPane", (c) => c.selectPane("%1"), ["select-pane", "-t", "%1"]],
		["selectPane with title", (c) => c.selectPane("%1", { title: "Shell" }), ["select-pane", "-t", "%1", "-T", "Shell"]],
		["selectWindow", (c) => c.selectWindow("dev3-a:+"), ["select-window", "-t", "dev3-a:+"]],
		["selectLayout", (c) => c.selectLayout("dev3-a", "tiled"), ["select-layout", "-t", "dev3-a", "tiled"]],
		["selectLayout (custom layout)", (c) => c.selectLayout("@2", "af2e,332x93,0,0{166x93,0,0,0,165x93,167,0,1}"), ["select-layout", "-t", "@2", "af2e,332x93,0,0{166x93,0,0,0,165x93,167,0,1}"]],
		["nextLayout", (c) => c.nextLayout("dev3-a"), ["next-layout", "-t", "dev3-a"]],
		["resizePane height", (c) => c.resizePane("%4", { height: 12 }), ["resize-pane", "-t", "%4", "-y", "12"]],
		["resizePane both", (c) => c.resizePane("%4", { width: 80, height: 12 }), ["resize-pane", "-t", "%4", "-x", "80", "-y", "12"]],
		["toggleZoom", (c) => c.toggleZoom("dev3-a"), ["resize-pane", "-Z", "-t", "dev3-a"]],
		// -D/-U and no -d: exactly what tmux's own `}` / `{` run, so focus follows the pane.
		["swapPaneStep next", (c) => c.swapPaneStep("dev3-a", "next"), ["swap-pane", "-D", "-t", "dev3-a"]],
		["swapPaneStep prev", (c) => c.swapPaneStep("dev3-a", "prev"), ["swap-pane", "-U", "-t", "dev3-a"]],
		["swapPanes", (c) => c.swapPanes("%3", "%0"), ["swap-pane", "-d", "-s", "%3", "-t", "%0"]],
		["killPane", (c) => c.killPane("%4"), ["kill-pane", "-t", "%4"]],
		["killWindow", (c) => c.killWindow("@3"), ["kill-window", "-t", "@3"]],
		["sendKeys", (c) => c.sendKeys("%4", ["Left", "Left"]), ["send-keys", "-t", "%4", "Left", "Left"]],
		["sendKeys literal", (c) => c.sendKeys("%4", ["echo hi\r"], { literal: true }), ["send-keys", "-l", "-t", "%4", "echo hi\r"]],
		["resizeWindow", (c) => c.resizeWindow({ target: "dev3-a", cols: 120, rows: 40 }), ["resize-window", "-t", "dev3-a", "-x", "120", "-y", "40"]],
		["exitCopyMode", (c) => c.exitCopyMode("%4"), ["send-keys", "-t", "%4", "-X", "cancel"]],
		["enterCopyMode", (c) => c.enterCopyMode("%4"), ["copy-mode", "-t", "%4"]],
		["copyModeHistoryBottom", (c) => c.copyModeHistoryBottom("%4"), ["send-keys", "-t", "%4", "-X", "history-bottom"]],
		["copyModeSearchBackwardText", (c) => c.copyModeSearchBackwardText("%4", "needle [x]"), ["send-keys", "-t", "%4", "-X", "search-backward-text", "needle [x]"]],
		["copyModeSearchStep older", (c) => c.copyModeSearchStep("%4", "older"), ["send-keys", "-t", "%4", "-X", "search-again"]],
		["copyModeSearchStep newer", (c) => c.copyModeSearchStep("%4", "newer"), ["send-keys", "-t", "%4", "-X", "search-reverse"]],
		["setOption", (c) => c.setOption("dev3-a", "pane-border-status", "top"), ["set-option", "-t", "dev3-a", "pane-border-status", "top"]],
		["unsetOption", (c) => c.unsetOption("=dev3-a:", "status"), ["set-option", "-u", "-t", "=dev3-a:", "status"]],
		["setPaneOption", (c) => c.setPaneOption("%1", "@dev3_agent", "1"), ["set-option", "-p", "-t", "%1", "@dev3_agent", "1"]],
		["setWindowOption", (c) => c.setWindowOption("@3", "@dev3_window_name", "logs"), ["set-option", "-w", "-t", "@3", "@dev3_window_name", "logs"]],
		["unsetWindowOption", (c) => c.unsetWindowOption("@3", "@dev3_window_name"), ["set-option", "-w", "-u", "-t", "@3", "@dev3_window_name"]],
		["setGlobalOption", (c) => c.setGlobalOption("@dev3_pane_dimming", "off"), ["set-option", "-g", "@dev3_pane_dimming", "off"]],
		["setSessionHook", (c) => c.setSessionHook("dev3-a", "window-linked", "set-hook -w x y"), ["set-hook", "-t", "dev3-a", "window-linked", "set-hook -w x y"]],
		["setWindowHook", (c) => c.setWindowHook("dev3-a", "pane-exited", "run-shell x"), ["set-hook", "-wt", "dev3-a", "pane-exited", "run-shell x"]],
		["setEnvironment", (c) => c.setEnvironment("dev3-a", "K", "v"), ["set-environment", "-t", "dev3-a", "K", "v"]],
		["removeEnvironment", (c) => c.removeEnvironment("dev3-a", "K"), ["set-environment", "-r", "-t", "dev3-a", "K"]],
		["sourceFile", (c) => c.sourceFile("/tmp/conf"), ["source-file", "/tmp/conf"]],
	];

	it("every command method", async () => {
		for (const [name, run, expected] of CASES) {
			const { client, spawnFn } = makeClient();
			await run(client);
			expect(argvOf(spawnFn), name).toEqual(["tmux", "-L", "dev3", ...expected]);
		}
	});
});

describe("showHooks", () => {
	it("returns the session's hook lines as printed", async () => {
		const line = `window-linked[0] set-hook -w pane-exited "run-shell \\"curl -s 'http://127.0.0.1:61806/pane-exited?session=dev3-a&pane=#{hook_pane}' || true\\""\n`;
		const { client } = makeClient({ stdout: line });
		expect(await client.showHooks("dev3-a")).toBe(line);
	});
});

describe("showHooks window scope", () => {
	it("passes -w for a window target", async () => {
		const { client, spawnFn } = makeClient({ stdout: "" });
		await client.showHooks("@3", { window: true });
		expect(argvOf(spawnFn)).toEqual(expect.arrayContaining(["show-hooks", "-w", "-t", "@3"]));
	});
});

describe("showOption", () => {
	it("reads one value with -v -q and trims the trailing newline", async () => {
		const { client, spawnFn } = makeClient({ stdout: "%3\n" });
		expect(await client.showOption("dev3-a", "@dev3_last_agent_pane")).toBe("%3");
		expect(argvOf(spawnFn)).toEqual([
			"tmux", "-L", "dev3", "show-options", "-v", "-q", "-t", "dev3-a", "@dev3_last_agent_pane",
		]);

		const { client: unset } = makeClient({ stdout: "" });
		expect(await unset.showOption("dev3-a", "@dev3_last_agent_pane")).toBe("");
	});
});

describe("capturePane", () => {
	it("captures with -p, optional -e escapes and -S/-E line bounds", async () => {
		const { client, spawnFn } = makeClient({ stdout: "line\n" });
		const out = await client.capturePane({ target: "%1", escapes: true, startLine: 5, endLine: 5 });
		expect(out).toBe("line\n");
		expect(argvOf(spawnFn)).toEqual([
			"tmux", "-L", "dev3", "capture-pane", "-p", "-e", "-t", "%1", "-S", "5", "-E", "5",
		]);

		await client.capturePane({ target: "dev3-abc" });
		expect(argvOf(spawnFn, 1)).toEqual(["tmux", "-L", "dev3", "capture-pane", "-p", "-t", "dev3-abc"]);
		await client.capturePane({ target: "%1", joinWrapped: true });
		expect(argvOf(spawnFn, 2)).toEqual(["tmux", "-L", "dev3", "capture-pane", "-p", "-J", "-t", "%1"]);
	});
});

// capture-pane is the highest-frequency command in the app (one per pane poll).
// Unbounded, a server that stops answering turned those polls into a pile of
// ~250 spinning clients per minute — 1323 of them in one field incident, which
// saturated the machine and froze the app. The bound is what caps the pile.
describe("the default command bound", () => {
	/** Never resolves — a client whose server stopped answering. */
	function wedgedProc() {
		return makeProc({ stdout: "", stderr: "", exited: new Promise<number>(() => undefined), kill: vi.fn() });
	}

	// Asserting the DEFAULT is the point: an injected 5ms would stay green even if
	// the production default were dropped entirely.
	it("reaps a capture-pane that never answers, after 10s and not before", async () => {
		const proc = wedgedProc();
		const client = new TmuxClient({ cwdExists: () => true, spawn: vi.fn().mockReturnValue(proc) as never });
		vi.useFakeTimers();
		try {
			const failure = client.capturePane({ target: "dev3-abc" }).catch((err: unknown) => err);
			await vi.advanceTimersByTimeAsync(9_999);
			expect(proc.kill).not.toHaveBeenCalled(); // still within budget
			await vi.advanceTimersByTimeAsync(2);
			expect(proc.kill).toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(1_100);
			expect(await failure).toSatisfy(isTmuxTimeoutError);
		} finally {
			vi.useRealTimers();
		}
	});

	it("bounds a plain query too — a wedged list-sessions cannot hang its caller", async () => {
		const proc = wedgedProc();
		const client = new TmuxClient({ cwdExists: () => true, spawn: vi.fn().mockReturnValue(proc) as never });
		vi.useFakeTimers();
		try {
			const failure = client.hasSession("dev3-abc").catch((err: unknown) => err);
			await vi.advanceTimersByTimeAsync(12_000);
			expect(await failure).toSatisfy(isTmuxTimeoutError);
			expect(proc.kill).toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("sendKeysGuarded — one server command list, no check/send window", () => {
	const GUARDED = { pane: "%3", serverToken: "srv-token-1", session: "dev3-task-abc12345" };

	/** The if-shell call, which is the last one a successful send makes. */
	function guardedArgv(spawnFn: ReturnType<typeof vi.fn>): string[] {
		const calls = spawnFn.mock.calls.map((call) => call[0] as string[]);
		return calls.find((argv) => argv.includes("if-shell")) ?? [];
	}

	/** Every `set-buffer` call, in order, as [buffer-name, text] pairs. */
	function loadedBuffers(spawnFn: ReturnType<typeof vi.fn>): [string, string][] {
		return spawnFn.mock.calls
			.map((call) => call[0] as string[])
			.filter((argv) => argv[3] === "set-buffer")
			.map((argv) => [argv[5] as string, argv[7] as string]);
	}

	it("puts the guard and the sends in ONE if-shell command", async () => {
		const { client, spawnFn } = makeClient({ stdout: "dev3-pane-input-sent\n" });
		const result = await client.sendKeysGuarded({ ...GUARDED, chunks: [{ literal: "hi" }], socket: "s" });

		const argv = guardedArgv(spawnFn);
		expect(argv.slice(3, 7)).toEqual([
			"if-shell",
			"-t",
			"%3",
			"-F",
		]);
		// Token, session, liveness AND copy mode, all inside the one guard. The behavioural
		// proof of this conjunction is the live e2e: each condition alone refuses a send.
		expect(argv[7]).toBe(
			"#{&&:#{==:#{@dev3_server_token},srv-token-1}," +
				"#{&&:#{==:#{session_name},dev3-task-abc12345}," +
				"#{&&:#{==:#{pane_dead},0},#{==:#{pane_in_mode},0}}}}",
		);
		const [[name, text]] = loadedBuffers(spawnFn);
		expect(text).toBe("hi");
		expect(argv[8]).toBe(`paste-buffer -d -p -r -b ${name} -t %3 ; display-message -p dev3-pane-input-sent`);
		// The else branch: 1 only when copy mode was the one condition that failed.
		expect(argv[9]).toBe(
			"display-message -p -t %3 'dev3-pane-input-in-mode:" +
				"#{&&:#{==:#{@dev3_server_token},srv-token-1}," +
				"#{&&:#{==:#{session_name},dev3-task-abc12345}," +
				"#{&&:#{==:#{pane_dead},0},#{!=:#{pane_in_mode},0}}}}'",
		);
		expect(result).toEqual({ sent: true, inMode: false });
	});

	// `-p` is the whole point: it wraps the payload in bracketed paste when the running app
	// asked for DEC 2004, so an agent CLI takes one message as ONE paste instead of slicing
	// the ~1 KB pieces the kernel hands it into several (issue #1608, heads arriving cut off).
	it("pastes with -p so a bracketed-paste app receives one atomic paste", async () => {
		const { client, spawnFn } = makeClient({ stdout: "dev3-pane-input-sent" });
		await client.sendKeysGuarded({ ...GUARDED, chunks: [{ literal: "a long message" }] });
		expect(guardedArgv(spawnFn)[8]).toContain("paste-buffer -d -p -r -b ");
	});

	// Without `-r`, tmux replaces every LF in the buffer with CR (measured on 3.6a:
	// `41 0a 42` typed arrives as A LF B, pasted without `-r` as A CR B). An app that
	// never asked for DEC 2004 gets no brackets and reads CR as submit, so a multi-line
	// prompt would submit itself one line at a time.
	it("keeps newlines as newlines in a multi-line prompt", async () => {
		const { client, spawnFn } = makeClient({ stdout: "dev3-pane-input-sent" });
		const prompt = "first line\nsecond line\nthird line";
		await client.sendKeysGuarded({ ...GUARDED, chunks: [{ literal: prompt }] });

		expect(loadedBuffers(spawnFn)[0][1]).toBe(prompt);
		expect(guardedArgv(spawnFn)[8]).toContain(" -r ");
	});

	// The text rides argv, so no tmux-level quoting exists to get wrong: text that looks
	// like an option, a key name, or a command separator never reaches the command list.
	it("carries literal text through argv, whatever it looks like", async () => {
		const { client, spawnFn } = makeClient({ stdout: "dev3-pane-input-sent" });
		const hostile = "-N ; kill-server 'x'";
		await client.sendKeysGuarded({ ...GUARDED, chunks: [{ literal: hostile }] });
		expect(guardedArgv(spawnFn)[8]).not.toContain("kill-server");
		// `--` ends the options, so a body starting with a dash is data rather than a flag.
		const load = spawnFn.mock.calls.map((c) => c[0] as string[]).find((argv) => argv[3] === "set-buffer")!;
		expect(load.slice(3)).toEqual(["set-buffer", "-b", expect.stringMatching(/^dev3-paste-/), "--", hostile]);

		// Multibyte text stays byte-exact.
		await client.sendKeysGuarded({ ...GUARDED, chunks: [{ literal: "日本語" }] });
		expect(loadedBuffers(spawnFn)[1][1]).toBe("日本語");
	});

	it("sends key names as names, in one send-keys per run", async () => {
		const { client, spawnFn } = makeClient({ stdout: "dev3-pane-input-sent" });
		await client.sendKeysGuarded({ ...GUARDED, chunks: [{ keys: ["Left", "Left"] }, { literal: "x" }] });
		const [[name]] = loadedBuffers(spawnFn);
		expect(guardedArgv(spawnFn)[8]).toBe(
			`send-keys -t %3 Left Left ; paste-buffer -d -p -r -b ${name} -t %3 ; display-message -p dev3-pane-input-sent`,
		);
	});

	// tmux buffers are server-wide, so two messages in flight at once must not be able to
	// paste each other's text.
	it("gives every literal chunk its own buffer name", async () => {
		const { client, spawnFn } = makeClient({ stdout: "dev3-pane-input-sent" });
		await client.sendKeysGuarded({ ...GUARDED, chunks: [{ literal: "one" }, { keys: ["Left"] }, { literal: "two" }] });
		const buffers = loadedBuffers(spawnFn);
		expect(buffers.map(([, text]) => text)).toEqual(["one", "two"]);
		expect(buffers[0][0]).not.toBe(buffers[1][0]);
		// One byte of argv per byte of text: the size budget in shared/pane-input.ts is
		// computed from this shape, so it is measured against the REAL encoder.
		for (const [, loaded] of buffers) expect(loaded.length).toBe(3);
	});

	// A refused guard never runs `paste-buffer -d`, so the body would otherwise sit in the
	// server's buffer stack for anyone to `show-buffer`.
	it("reports sent:false when the marker does not come back, and deletes the refused buffer", async () => {
		const { client, spawnFn } = makeClient({ stdout: "" });
		await expect(client.sendKeysGuarded({ ...GUARDED, chunks: [{ literal: "secret" }] })).resolves.toEqual({
			sent: false,
			inMode: false,
		});
		const [[name]] = loadedBuffers(spawnFn);
		await vi.waitFor(() =>
			expect(spawnFn.mock.calls.map((c) => (c[0] as string[]).slice(3))).toContainEqual([
				"delete-buffer",
				"-b",
				name,
			]),
		);
	});

	it("reports inMode only when the else branch says copy mode alone refused", async () => {
		const scrolled = makeClient({ stdout: "dev3-pane-input-in-mode:1\n" });
		await expect(scrolled.client.sendKeysGuarded({ ...GUARDED, chunks: [{ literal: "x" }] })).resolves.toEqual({
			sent: false,
			inMode: true,
		});
		const foreign = makeClient({ stdout: "dev3-pane-input-in-mode:0\n" });
		await expect(foreign.client.sendKeysGuarded({ ...GUARDED, chunks: [{ literal: "x" }] })).resolves.toEqual({
			sent: false,
			inMode: false,
		});
	});

	// tmux brackets a paste only for an app that asked for DEC 2004; measured on 3.6a, a bash
	// pane given `> victim.txt was changed` + LF truncated victim.txt to 0 bytes. Neither the
	// program name (dev3 agents report the wrapper's `zsh`) nor the mouse flags (Codex under
	// `--no-alt-screen` tracks no mouse; nested tmux and stuck modes do) tell an agent from a
	// shell, so the guard checks the wrapper's agent-live flag, in the SAME guard as the paste.
	it("ANDs a pane-flag condition into the one guard", async () => {
		const { client, spawnFn } = makeClient({ stdout: "dev3-pane-input-sent\n" });
		await client.sendKeysGuarded({ ...GUARDED, chunks: [{ literal: "> x\n" }], requirePaneFlag: "@dev3_agent_live" });

		const argv = guardedArgv(spawnFn);
		const flag = "#{==:#{@dev3_agent_live},1}";
		expect(argv[7]).toBe(
			"#{&&:#{&&:#{==:#{@dev3_server_token},srv-token-1}," +
				"#{&&:#{==:#{session_name},dev3-task-abc12345}," +
				`#{&&:#{==:#{pane_dead},0},#{==:#{pane_in_mode},0}}}},${flag}}`,
		);
		expect(argv[9]).toContain(` dev3-pane-input-no-flag:#{!:${flag}}'`);
	});

	it("reports refusedNoFlag when the else branch says the flag was not set", async () => {
		const shell = makeClient({ stdout: "dev3-pane-input-in-mode:1 dev3-pane-input-no-flag:1\n" });
		await expect(
			shell.client.sendKeysGuarded({ ...GUARDED, chunks: [{ literal: "x" }], requirePaneFlag: "@dev3_agent_live" }),
		).resolves.toEqual({ sent: false, inMode: true, refusedNoFlag: true });
		const foreign = makeClient({ stdout: "dev3-pane-input-in-mode:0 dev3-pane-input-no-flag:0\n" });
		await expect(
			foreign.client.sendKeysGuarded({ ...GUARDED, chunks: [{ literal: "x" }], requirePaneFlag: "@dev3_agent_live" }),
		).resolves.toEqual({ sent: false, inMode: false });
	});

	it("leaves the guard untouched without requirePaneFlag", async () => {
		const { client, spawnFn } = makeClient({ stdout: "dev3-pane-input-sent\n" });
		await client.sendKeysGuarded({ ...GUARDED, chunks: [{ literal: "x" }] });
		expect(guardedArgv(spawnFn)[7]).not.toContain("@dev3_agent_live");
		expect(guardedArgv(spawnFn)[9]).not.toContain("dev3-pane-input-no-flag");
	});

	it("refuses a pane flag that is not a plain user option", async () => {
		const { client } = makeClient({ stdout: "dev3-pane-input-sent" });
		await expect(
			client.sendKeysGuarded({ ...GUARDED, chunks: [{ literal: "x" }], requirePaneFlag: "@x},#{1" }),
		).rejects.toThrow("unsafe tmux pane flag");
	});

	// An unknown pane arrives as a false guard, not as an error — proved live. A non-zero
	// exit is some OTHER tmux failure, and that is what throws.
	it("throws a TmuxError for a tmux failure that is not a false guard", async () => {
		const { client } = makeClient({ stdout: "", stderr: "no server running", exited: Promise.resolve(1) });
		await expect(client.sendKeysGuarded({ ...GUARDED, chunks: [{ literal: "x" }] })).rejects.toSatisfy(isTmuxError);
	});

	it("refuses anything it cannot safely put in a tmux command", async () => {
		const { client, spawnFn } = makeClient({ stdout: "dev3-pane-input-sent" });
		await expect(
			client.sendKeysGuarded({ ...GUARDED, session: "a;kill-server", chunks: [{ literal: "x" }] }),
		).rejects.toThrow("unsafe tmux session name");
		await expect(client.sendKeysGuarded({ ...GUARDED, pane: "not-a-pane", chunks: [{ literal: "x" }] })).rejects.toThrow(
			"unsafe tmux pane id",
		);
		await expect(
			client.sendKeysGuarded({ ...GUARDED, serverToken: "tok;kill-server", chunks: [{ literal: "x" }] }),
		).rejects.toThrow("unsafe tmux server token");
		await expect(
			client.sendKeysGuarded({ ...GUARDED, chunks: [{ keys: ["Left; kill-server"] }] }),
		).rejects.toThrow("unsafe tmux key name");
		expect(spawnFn).not.toHaveBeenCalled();
	});

	// The child exits but its pipe never closes. Racing the read is not enough: an
	// abandoned reader keeps the stream locked and the read pending forever, so the stop
	// must CANCEL it.
	it("cancels a half-open stream instead of abandoning the read", async () => {
		const stdout = new ReadableStream({ start() { /* never closes */ } });
		const proc = makeProc({ stdout, exited: Promise.resolve(0), kill: vi.fn() });
		const client = new TmuxClient({ cwdExists: () => true, spawn: vi.fn().mockReturnValue(proc) as never });

		await expect(
			client.sendKeysGuarded({ ...GUARDED, chunks: [{ literal: "x" }], timeoutMs: 5 }),
		).rejects.toThrow("did not finish");
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(stdout.locked).toBe(false);
	});

	it("kills and reaps a command that overruns its budget; reports an exit that never settles as unconfirmed", async () => {
		let settle: (code: number) => void = () => undefined;
		const exited = new Promise<number>((resolve) => {
			settle = resolve;
		});
		const proc = makeProc({ stdout: "", exited, kill: vi.fn(() => settle(143)) });
		const client = new TmuxClient({ cwdExists: () => true, spawn: vi.fn().mockReturnValue(proc) as never });

		const promise = client.sendKeysGuarded({ ...GUARDED, chunks: [{ literal: "x" }], timeoutMs: 5 });

		await expect(promise).rejects.toThrow("did not finish within 5ms");
		// Killed AND awaited, so nothing is left as a zombie.
		expect(proc.kill).toHaveBeenCalled();
		await expect(exited).resolves.toBe(143);

		const stuck = makeProc({ stdout: "", exited: new Promise<number>(() => undefined), kill: vi.fn() });
		const stuckClient = new TmuxClient({ cwdExists: () => true, spawn: vi.fn().mockReturnValue(stuck) as never });
		const failure = await stuckClient
			.sendKeysGuarded({ ...GUARDED, chunks: [{ literal: "x" }], timeoutMs: 5 })
			.catch((err: unknown) => err);
		// Unconfirmed is what makes the caller treat the pane as unsafe rather than merely uncertain.
		expect((failure as { stopConfirmed?: boolean }).stopConfirmed).toBe(false);
		expect(stuck.kill).toHaveBeenCalled();
	});
});

describe("observePane — proves presence or absence, never writes", () => {
	// The token rides along in the SAME answer as the pane, its liveness and its session.
	// Split across two commands, a restart in between could pair generation A's pane with
	// generation B's token, and a recycled pane id would then pass the guard.
	it("reports the session, liveness and generation token of a live pane in one command", async () => {
		const { client, spawnFn } = makeClient({ stdout: "%3\t0\tsrv-token-1\tdev3-task-abc12345\n" });
		await expect(client.observePane({ pane: "%3", socket: "s" })).resolves.toEqual({
			kind: "present",
			sessionName: "dev3-task-abc12345",
			serverToken: "srv-token-1",
		});
		expect(spawnFn).toHaveBeenCalledTimes(1);
		const argv = argvOf(spawnFn);
		expect(argv.slice(3, 5)).toEqual(["list-panes", "-a"]);
		expect(argv.join(" ")).toContain("#{@dev3_server_token}");
		expect(argv).not.toContain("set-option");
	});

	// `remain-on-exit` keeps a dead pane listed and addressable, so it is its own state.
	it("reports a listed but dead pane as dead, and an unlisted one as absent", async () => {
		const { client } = makeClient({ stdout: "%3\t1\tsrv-token-1\tdev3-task-abc12345\n" });
		await expect(client.observePane({ pane: "%3" })).resolves.toEqual({
			kind: "dead",
			sessionName: "dev3-task-abc12345",
			serverToken: "srv-token-1",
		});

		const { client: other } = makeClient({ stdout: "%9\t0\tsrv-token-1\tdev3-task-other\n" });
		await expect(other.observePane({ pane: "%3" })).resolves.toEqual({ kind: "absent" });
	});

	// A server nothing minted a token on is not a server this app set up, so there is no
	// generation to pin against — and observing must never write one.
	it("reports unusable when the pane exists but its server has no dev3 token", async () => {
		const { client } = makeClient({ stdout: "%3\t0\t\tdev3-task-abc12345\n" });
		const seen = await client.observePane({ pane: "%3" });
		expect(seen).toMatchObject({ kind: "unusable" });
		expect(seen.kind === "unusable" && seen.detail).toContain("generation token");

		// tmux failing to answer says nothing about the pane, so it is neither present nor gone.
		const { client: down } = makeClient({ stdout: "", stderr: "no server running", exited: Promise.resolve(1) });
		expect((await down.observePane({ pane: "%3" })).kind).toBe("unusable");

		// A pane id it cannot safely ask about is refused without a spawn.
		const { client: unsafe, spawnFn } = makeClient();
		await expect(unsafe.observePane({ pane: "not-a-pane" })).resolves.toMatchObject({ kind: "unusable" });
		expect(spawnFn).not.toHaveBeenCalled();
	});
});

describe("movePane", () => {
	it("moves a pane to another target, keeping its id", async () => {
		const { client, spawnFn } = makeClient();
		await client.movePane({ source: "%3", target: "other:", socket: "s" });
		expect(argvOf(spawnFn).slice(3)).toEqual(["move-pane", "-s", "%3", "-t", "other:"]);
	});
});

describe("ensureServerToken mints once", () => {
	// Set-if-empty and read-back in ONE command list: two racers then agree on whichever
	// value won instead of overwriting each other.
	it("mints the token if the server has none, and reads back the winner", async () => {
		const { client, spawnFn } = makeClient({ stdout: "srv-token-1\n" });
		await expect(client.ensureServerToken({ socket: "s", candidate: "srv-token-1" })).resolves.toBe("srv-token-1");
		expect(argvOf(spawnFn).slice(3)).toEqual([
			"if-shell",
			"-F",
			"#{==:#{@dev3_server_token},}",
			"set-option -g @dev3_server_token srv-token-1",
			";",
			"display-message",
			"-p",
			"#{@dev3_server_token}",
		]);

		// The value already in the server wins over the candidate.
		const { client: raced } = makeClient({ stdout: "srv-token-earlier" });
		await expect(raced.ensureServerToken({ candidate: "srv-token-mine" })).resolves.toBe("srv-token-earlier");
	});

	// The DEFAULT bound is the one production uses; only asserting an injected 5ms would let
	// the default be multiplied by a thousand with nothing red. The token step was the one
	// previously unbounded call: a wedged server left it pending inside a session's setup.
	it("kills and reaps a wedged token command after the 3s default bound", async () => {
		const proc = makeProc({ stdout: "", exited: new Promise<number>(() => undefined), kill: vi.fn() });
		const client = new TmuxClient({ cwdExists: () => true, spawn: vi.fn().mockReturnValue(proc) as never });
		vi.useFakeTimers();
		try {
			const failure = client.ensureServerToken({ candidate: "srv-token-1" }).catch((err: unknown) => err);
			// One millisecond short of the budget, nothing has been signalled yet.
			await vi.advanceTimersByTimeAsync(2_999);
			expect(proc.kill).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(2);
			expect(proc.kill).toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(1_100);
			expect(await failure).toSatisfy(isTmuxTimeoutError);
		} finally {
			vi.useRealTimers();
		}
	});

	it("refuses an unusable candidate or an empty answer", async () => {
		const { client } = makeClient({ stdout: "" });
		await expect(client.ensureServerToken({ candidate: "tok;kill-server" })).rejects.toThrow("unsafe tmux server token");
		await expect(client.ensureServerToken({ candidate: "srv-token-1" })).rejects.toThrow("did not report a server token");
	});

});

// S5 backstop: tmux given `-c <missing dir>` exits 0 and starts the pane in $HOME.
// Every task launcher checks its worktree first; this catches the one that forgot.
describe("missing pane cwd backstop", () => {
	function refusingClient() {
		const spawnFn = vi.fn().mockReturnValue(makeProc());
		const client = new TmuxClient({ cwdExists: (path) => path !== "/gone", spawn: spawnFn as never });
		return { client, spawnFn };
	}

	it("refuses a missing dir for every pane launcher without spawning, but lets existing dirs, format strings and no cwd through", async () => {
		const { client, spawnFn } = refusingClient();
		await expect(client.newSessionDetached({ sessionName: "dev3-x", cwd: "/gone" })).rejects.toThrow(TmuxMissingCwdError);
		await expect(client.splitWindow({ target: "dev3-x:", orientation: "vertical", cwd: "/gone" })).rejects.toThrow(TmuxMissingCwdError);
		await expect(client.newWindow({ target: "dev3-x:", cwd: "/gone" })).rejects.toThrow(TmuxMissingCwdError);
		expect(() => client.spawnAttachedSession({
			sessionName: "dev3-x", configFile: "/c", cwd: "/gone", terminal: { cols: 80, rows: 24, data: () => {} },
		})).toThrow(TmuxMissingCwdError);
		expect(spawnFn).not.toHaveBeenCalled();

		// An existing dir, a tmux format string and no cwd all pass.
		await client.splitWindow({ target: "dev3-x:", orientation: "vertical", cwd: "#{pane_current_path}" });
		await client.splitWindow({ target: "dev3-x:", orientation: "vertical" });
		await client.newWindow({ target: "dev3-x:", cwd: "/here" });
		expect(spawnFn).toHaveBeenCalledTimes(3);
	});
});

describe("server pre-start hook", () => {
	function hookedClient() {
		const order: string[] = [];
		const ensureServer = vi.fn(() => {
			order.push("ensure");
			return "skipped" as const;
		});
		const spawnFn = vi.fn(() => {
			order.push("spawn");
			return makeProc();
		});
		const client = new TmuxClient({ cwdExists: () => true, spawn: spawnFn as never, ensureServer, socket: "dflt" });
		return { client, ensureServer, order };
	}

	it("runs before an attached session (with a self-started server's env) and a detached one (on its socket)", async () => {
		const { client, ensureServer, order } = hookedClient();
		client.spawnAttachedSession({
			sessionName: "s",
			configFile: "/tmp/conf",
			cwd: "/wt",
			terminal: { cols: 1, rows: 1, data: vi.fn() },
		});
		expect(order).toEqual(["ensure", "spawn"]);
		expect(ensureServer).toHaveBeenCalledWith(expect.objectContaining({
			socket: "dflt",
			configFile: "/tmp/conf",
			cwd: DEV3_HOME,
			env: expect.objectContaining({ TERM: "xterm-256color", HOME: process.env.HOME }),
		}));

		const detached = hookedClient();
		await detached.client.newSessionDetached({ socket: "s9", sessionName: "s", cwd: "/wt" });
		expect(detached.order).toEqual(["ensure", "spawn"]);
		expect(detached.ensureServer).toHaveBeenCalledWith(expect.objectContaining({
			socket: "s9",
			configFile: activeTmuxConfigPath(),
		}));
	});

	it("starts a missing server with the full app env plus the client env", () => {
		const prevTerm = process.env.TERM;
		delete process.env.TERM;
		process.env.DEV3_TEST_PATH_MARK = "/opt/test-bin";
		try {
			const { client, ensureServer } = hookedClient();
			client.spawnAttachedSession({
				sessionName: "s",
				configFile: "/tmp/conf",
				cwd: "/wt",
				terminal: { cols: 1, rows: 1, data: vi.fn() },
			});
			expect(ensureServer).toHaveBeenCalledWith(expect.objectContaining({
				env: expect.objectContaining({ TERM: "xterm-256color", DEV3_TEST_PATH_MARK: "/opt/test-bin", PATH: process.env.PATH }),
			}));
		} finally {
			delete process.env.DEV3_TEST_PATH_MARK;
			if (prevTerm !== undefined) process.env.TERM = prevTerm;
		}
	});
});
