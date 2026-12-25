import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import { TmuxClient, TmuxMissingCwdError } from "../client";
import { isTmuxTimeoutError } from "../errors";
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

