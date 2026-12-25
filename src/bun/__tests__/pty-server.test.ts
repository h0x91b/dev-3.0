import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ---- Mocks (hoisted before imports) ----

// One shared logger object, so a test can read the ORDER of what was logged. Fresh vi.fn()s
// per call would be unreachable from here.
const { mockLog } = vi.hoisted(() => ({
	mockLog: { lines: [] as string[] },
}));
// The loopback server's fetch handler, captured so the hook routes can be called directly.
const served = vi.hoisted(() => ({ fetch: null as null | ((req: Request, server: unknown) => Response | undefined) }));
vi.hoisted(() => {
	const bun = globalThis as unknown as { Bun: { serve: (config: { fetch: (req: Request, server: unknown) => Response | undefined }) => unknown } };
	const original = bun.Bun.serve;
	bun.Bun.serve = (config) => {
		served.fetch = served.fetch ?? config.fetch;
		return original(config);
	};
});

vi.mock("../logger", () => {
	const record = (level: string) => (message: string) => void mockLog.lines.push(`${level}:${message}`);
	return {
		createLogger: () => ({
			debug: vi.fn(record("debug")),
			info: vi.fn(record("info")),
			warn: vi.fn(record("warn")),
			error: vi.fn(record("error")),
		}),
	};
});

vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs")>();
	return {
		...actual,
		accessSync: vi.fn(),
		existsSync: vi.fn(() => true),
		writeFileSync: vi.fn(),
		// Shim-management fns (updateTmuxShim) must never touch the real
		// ~/.dev3.0/bin of whoever runs the tests.
		mkdirSync: vi.fn(),
		lstatSync: vi.fn(() => { throw new Error("ENOENT"); }),
		statSync: vi.fn(() => ({ isFile: () => true })),
		readlinkSync: vi.fn(() => { throw new Error("EINVAL"); }),
		realpathSync: vi.fn((p: string) => p),
		unlinkSync: vi.fn(),
		symlinkSync: vi.fn(),
	};
});

vi.mock("../spawn", () => ({
	spawn: vi.fn(),
	spawnSync: vi.fn(),
}));

// ---- Imports ----

import { existsSync } from "node:fs";
import { spawn, spawnSync } from "../spawn";
import { ENV_UNSET } from "../../shared/agent-accounts";
import { TmuxMissingCwdError, TmuxSpawnError, tmuxConfigPath } from "../tmux";
import { createSession, destroySession, hasSession, hasDeadSession, installPaneHooks, refreshStalePaneHooks, getPtyPort, getTmuxLayout, getSessionTmuxName, setOnPtyDied, setOnBell, setOnOsc52Copy, setOnPaneKilled, _resetTmuxBinaryLoggedForTests, noteHumanTerminalInput, syncTmuxTaskTitle, tmuxTaskTitleValue } from "../pty-server";
import {
	agentMessageHoldKey,
	holdAgentMessage,
	pendingAgentMessageHoldCount,
	resetAgentMessageHolds,
	type HeldDeliveryResult,
} from "../agent-message-hold";
import { AGENT_MESSAGE_HOLD_CEILING_MS } from "../../shared/agent-message-hold-timing";

// ---- Typed mock handles ----

const mockSpawn = vi.mocked(spawn);
const mockSpawnSync = vi.mocked(spawnSync);
const mockExistsSync = vi.mocked(existsSync);

// ---- Helpers ----

const activeSessions: string[] = [];

function defaultSpawnReturn(overrides: Partial<Record<string, unknown>> = {}) {
	return {
		pid: 123,
		terminal: { close: vi.fn(), resize: vi.fn(), write: vi.fn() },
		kill: vi.fn(),
		exited: Promise.resolve(0),
		stdin: { write: vi.fn(), end: vi.fn() },
		...overrides,
	};
}

function track(taskId: string) {
	activeSessions.push(taskId);
	return taskId;
}

// ---- Setup / teardown ----

beforeEach(() => {
	vi.clearAllMocks();
	mockExistsSync.mockReturnValue(true);
	mockSpawn.mockReturnValue(defaultSpawnReturn() as any);
	mockSpawnSync.mockReturnValue({ exitCode: 0, stdout: new Uint8Array(0) } as any);
	// `which tmux` now runs only once per app lifetime — reset the cache so each
	// test that expects it can observe the spawnSync call.
	_resetTmuxBinaryLoggedForTests();
});

afterEach(() => {
	// Always restore real timers in case a test forgot — fake timers leaking
	// into the next test causes mysterious hangs on async code paths.
	vi.useRealTimers();
	for (const id of activeSessions) {
		if (hasSession(id)) destroySession(id);
	}
	activeSessions.length = 0;
	setOnPtyDied(() => {});
	setOnBell(() => {});
	setOnOsc52Copy(() => {});
	setOnPaneKilled(() => {});
});

// ================================================================
// Tests
// ================================================================

describe("pty-server", () => {
	// ------- createSession -------

	describe("createSession", () => {
		it("registers the session and spawns tmux new-session on the given socket", async () => {
			const id = track("task-spawn-01");
			createSession(id, "proj-1", "/tmp/test-cwd", "bash", {}, "my-socket");
			expect(hasSession(id)).toBe(true);
			expect(hasSession("nonexistent")).toBe(false);

			// `which tmux` diagnostic now runs as a fire-and-forget async spawn
			// — flush microtasks so the IIFE has a chance to register the call.
			await Promise.resolve();
			expect(mockSpawn).toHaveBeenCalledWith(["which", "tmux"], expect.any(Object));

			// spawn for tmux new-session
			const tmuxCall = mockSpawn.mock.calls.find(
				(c) => Array.isArray(c[0]) && c[0].includes("new-session"),
			);
			expect(tmuxCall).toBeDefined();
			expect(tmuxCall![0]).toContain("tmux");
			expect(tmuxCall![0]).toContain("new-session");
			expect(tmuxCall![0]).toContain("-A");
			expect(tmuxCall![0]).toContain("-s");
			expect(tmuxCall![0]).toContain("dev3-task-spa");
			expect(tmuxCall![0]).toEqual(expect.arrayContaining(["-L", "my-socket", "-f", tmuxConfigPath("dark", true)]));
		});

		it("passes session env vars to tmux via -e KEY=VAL on new-session (no leak across tasks)", () => {
			const id = track("task-env-leak-01");
			createSession(id, "proj-1", "/tmp/test-cwd", "bash", {
				DEV3_TASK_ID: id,
				CUSTOM_KEY: "custom-value",
			});

			const tmuxCall = mockSpawn.mock.calls.find(
				(c) => Array.isArray(c[0]) && c[0].includes("new-session"),
			);
			expect(tmuxCall).toBeDefined();
			const args = tmuxCall![0] as string[];

			// -e flags must come BEFORE -s in new-session so they apply atomically
			// to session-environment. This prevents DEV3_TASK_ID from one task
			// leaking into a sibling task's panes via the tmux server's global env.
			expect(args).toContain("-e");
			expect(args).toContain(`DEV3_TASK_ID=${id}`);
			expect(args).toContain("CUSTOM_KEY=custom-value");
			expect(args).toContain(`DEV3_WORKTREE_ROOT=/tmp/test-cwd`);

			// Sanity check: DEV3_TASK_ID=... is preceded by -e (not free-floating)
			const taskIdEnvIndex = args.indexOf(`DEV3_TASK_ID=${id}`);
			expect(taskIdEnvIndex).toBeGreaterThan(-1);
			expect(args[taskIdEnvIndex - 1]).toBe("-e");
		});

		it("keeps session env out of the tmux client process — it would become the server's global env", () => {
			const id = track("task-env-proc-01");
			createSession(id, "proj-1", "/tmp/test-cwd", "bash", { DEV3_TASK_ID: id, DEV3_TASK_SEQ: "14-1" });

			const tmuxCall = mockSpawn.mock.calls.find(
				(c) => Array.isArray(c[0]) && c[0].includes("new-session"),
			);
			const processEnv = (tmuxCall![1] as { env?: Record<string, string> }).env ?? {};
			expect(processEnv.DEV3_TASK_ID).toBeUndefined();
			expect(processEnv.DEV3_TASK_SEQ).toBeUndefined();
			expect(tmuxCall![0]).toContain("DEV3_TASK_SEQ=14-1");
		});

		it("drops ENV_UNSET keys from the first pane with env -u and from later panes with set-environment -r", async () => {
			vi.useFakeTimers();
			const id = track("project-unset-01");
			createSession(id, "proj-1", "/tmp/cwd", "/bin/zsh", { DEV3_TASK_SEQ: ENV_UNSET, DEV3_PROJECT_NAME: "base44" }, "my-socket", "project");

			const tmuxCall = mockSpawn.mock.calls.find(
				(c) => Array.isArray(c[0]) && c[0].includes("new-session"),
			);
			const args = tmuxCall![0] as string[];
			expect(args[args.length - 1]).toBe("env -u DEV3_TASK_SEQ /bin/zsh");
			expect(args).toContain("DEV3_PROJECT_NAME=base44");
			expect(args.some((a) => a.startsWith("DEV3_TASK_SEQ="))).toBe(false);
			mockSpawn.mockClear();

			await vi.advanceTimersByTimeAsync(300);
			const removals = mockSpawn.mock.calls
				.map((c) => c[0])
				.filter((cmd) => Array.isArray(cmd) && cmd.includes("set-environment") && cmd.includes("-r"));
			expect(removals).toContainEqual(expect.arrayContaining(["set-environment", "-r", "DEV3_TASK_SEQ"]));
			vi.useRealTimers();
		});

		it("refuses to start a session in a cwd that does not exist — tmux would open it in $HOME", () => {
			// tmux `new-session -c <missing dir>` exits 0 and starts the pane in the
			// user's home directory; it never fails the fork. The tmux client refuses
			// instead (TmuxMissingCwdError), so no session is retained.
			mockExistsSync.mockReturnValue(false);
			const id = track("task-nocwd-01");
			expect(() => createSession(id, "proj-1", "/tmp/nonexistent", "bash", {})).toThrow(TmuxMissingCwdError);
			expect(hasSession(id)).toBe(false);
			expect(mockSpawn.mock.calls.some(([cmd]) => Array.isArray(cmd) && cmd.includes("new-session"))).toBe(false);
		});

		it("propagates a tmux spawn failure and does not retain a dead session", () => {
			mockSpawn.mockImplementation((cmd: any) => {
				if (Array.isArray(cmd) && cmd.includes("new-session")) {
					throw new Error("spawn failed");
				}
				return defaultSpawnReturn() as any;
			});
			const diedCb = vi.fn();
			setOnPtyDied(diedCb);

			const id = track("task-spnfail-1");
			expect(() => createSession(id, "proj-1", "/tmp/cwd", "bash", {})).toThrow(TmuxSpawnError);
			expect(hasSession(id)).toBe(false);
			expect(diedCb).not.toHaveBeenCalled();
		});
	});

	// ------- destroySession -------

	describe("destroySession", () => {
		it("removes the session, kills its proc/terminal and the tmux session", () => {
			const mockProc = defaultSpawnReturn();
			mockSpawn.mockReturnValue(mockProc as any);
			const id = track("task-dstr-01");
			createSession(id, "proj-1", "/tmp/cwd", "bash", {});
			expect(hasSession(id)).toBe(true);
			mockSpawn.mockClear();

			destroySession(id);
			activeSessions.splice(activeSessions.indexOf(id), 1);
			expect(hasSession(id)).toBe(false);
			expect(mockProc.kill).toHaveBeenCalled();
			expect(mockProc.terminal.close).toHaveBeenCalled();
			const killCall = mockSpawn.mock.calls.find(
				(c) => Array.isArray(c[0]) && c[0].includes("kill-session"),
			);
			expect(killCall![0]).toContain("dev3-task-dst");
		});

		it("kills the dev3-pt session of a Repo key the map does not hold", () => {
			mockSpawn.mockClear();
			destroySession("project-abcdef12-3456-7890");
			const killCall = mockSpawn.mock.calls.find(
				(c) => Array.isArray(c[0]) && c[0].includes("kill-session"),
			);
			expect(killCall![0]).toContain("dev3-pt-abcdef12");
		});

		it("kills tmux session even when not in memory map (fallback socket)", () => {
			mockSpawn.mockClear();

			// Destroy a session that was never created in the Map
			destroySession("unknown-task-id-1234", "dev3");

			const killCall = mockSpawn.mock.calls.find(
				(c) => Array.isArray(c[0]) && c[0].includes("kill-session"),
			);
			expect(killCall).toBeDefined();
			expect(killCall![0]).toContain("dev3-unknown-");
			expect(killCall![0]).toContain("-L");
			expect(killCall![0]).toContain("dev3");

			// No session and no fallback → still the default "dev3" socket.
			mockSpawn.mockClear();
			expect(() => destroySession("orphan-task-id-5678")).not.toThrow();
			const orphanKill = mockSpawn.mock.calls.find(
				(c) => Array.isArray(c[0]) && c[0].includes("kill-session"),
			);
			expect(orphanKill![0][2]).toBe("dev3");
		});
	});

	// ------- hasSession -------

	// ------- hasDeadSession -------

	describe("hasDeadSession", () => {
		it("is false for unknown/live sessions, true (and onPtyDied fires) after the proc exits", async () => {
			expect(hasDeadSession("nonexistent")).toBe(false);
			let exitResolve!: (code: number) => void;
			const exitPromise = new Promise<number>((resolve) => {
				exitResolve = resolve;
			});
			mockSpawn.mockReturnValue(defaultSpawnReturn({ exited: exitPromise }) as any);

			const diedCb = vi.fn();
			setOnPtyDied(diedCb);
			const id = track("task-dead-02");
			createSession(id, "proj-1", "/tmp/cwd", "bash", {});

			expect(hasDeadSession(id)).toBe(false);
			expect(diedCb).not.toHaveBeenCalled();

			exitResolve(0);
			await new Promise((r) => setTimeout(r, 10));

			expect(hasSession(id)).toBe(true); // still in map
			expect(hasDeadSession(id)).toBe(true); // but proc is gone
			expect(diedCb).toHaveBeenCalledWith(id);
		});
	});

		// ------- getSessionProjectId -------

	// ------- capturePane -------

	// ------- getTmuxLayout -------

	describe("getTmuxLayout", () => {
		function makeProc(stdout: string, exitCode: number): any {
			const bytes = new TextEncoder().encode(stdout);
			return {
				pid: 777,
				kill: vi.fn(),
				stdout: new Response(new Blob([bytes as BlobPart])).body,
				exited: Promise.resolve(exitCode),
			};
		}

		// Two side-by-side panes in a single window (a 200-col window split down
		// the middle, with a 1-col divider at column 99). Fields follow
		// WINDOW_OVERVIEW_FORMAT: index, active, panes, zoomed, layout, name —
		// window_layout is the zoom-independent geometry source, the free-text
		// window name rides last (tail field).
		const WINDOWS = "0\t1\t2\t0\tcf3a,200x50,0,0{99x50,0,0,1,100x50,100,0,2}\tmain\n";
		const PANES =
			"0\t%1\t1\t0\t0\t99\t50\tclaude\tAgent\n" + "0\t%2\t0\t100\t0\t100\t50\tzsh\tShell\n";

		function mockLayoutSpawn(opts: { windows?: string; windowsExit?: number; panes?: string; panesExit?: number; status?: string } = {}) {
			mockSpawn.mockImplementation((cmd: any) => {
				if (Array.isArray(cmd) && cmd.includes("list-windows")) {
					return makeProc(opts.windows ?? WINDOWS, opts.windowsExit ?? 0) as any;
				}
				if (Array.isArray(cmd) && cmd.includes("list-panes")) {
					return makeProc(opts.panes ?? PANES, opts.panesExit ?? 0) as any;
				}
				if (Array.isArray(cmd) && cmd.includes("display-message")) {
					// client_height \t window_height \t status \t status-position
					return makeProc(opts.status ?? "51\t50\ton\tbottom\n", 0) as any;
				}
				return defaultSpawnReturn() as any;
			});
		}

		it("parses windows and pane geometry", async () => {
			mockLayoutSpawn();
			const layout = await getTmuxLayout("task-layout-01", "custom-sock");
			const winCall = mockSpawn.mock.calls.find((c) => Array.isArray(c[0]) && c[0].includes("list-windows"));
			expect(winCall![0]).toEqual(expect.arrayContaining(["-L", "custom-sock"]));

			expect(layout.exists).toBe(true);
			expect(layout.windows).toHaveLength(1);
			expect(layout.windows[0]).toMatchObject({ index: 0, name: "main", active: true, panes: 2, zoomed: false });

			expect(layout.panes).toHaveLength(2);
			expect(layout.panes[0]).toMatchObject({
				windowIndex: 0,
				paneId: "%1",
				active: true,
				left: 0,
				top: 0,
				width: 99,
				height: 50,
				command: "claude",
				title: "Agent",
			});
			expect(layout.panes[1]).toMatchObject({ paneId: "%2", active: false, left: 100, width: 100 });

			// A pane title containing tabs/spaces survives intact.
			mockLayoutSpawn({ panes: "0\t%1\t1\t0\t0\t200\t50\tvim\tmy file.txt\n" });
			expect((await getTmuxLayout("task-layout-04")).panes[0].title).toBe("my file.txt");
		});
	});

	// ------- Callbacks -------

	describe("panes of every window", () => {
		const proc = (stdout: string) => ({ pid: 1, kill: vi.fn(), stdout: new Response(stdout).body, stderr: new Response("").body, exited: Promise.resolve(0) }) as any;

		it("installPaneHooks hooks every window that exists and every one that appears later", async () => {
			mockSpawn.mockImplementation((cmd: any) => proc(cmd.includes("list-windows") ? "@1\t0\t1\t\tzsh\n@5\t1\t0\t\tAgents\n" : "") as any);
			await installPaneHooks("dev3-abc", "sock");
			const calls = mockSpawn.mock.calls.map((c) => c[0] as string[]).filter((cmd) => cmd.includes("set-hook"));
			const exited = (target: string) => calls.find((cmd) => cmd.includes("-wt") && cmd.includes(target));
			expect(exited("@1")).toEqual(expect.arrayContaining(["-L", "sock", "set-hook", "-wt", "@1", "pane-exited"]));
			expect(exited("@5")![exited("@5")!.length - 1]).toContain("/pane-exited?session=dev3-abc&pane=#{hook_pane}");
			// The window-linked hook carries the very same text, quoted as an argument of set-hook -w.
			const session = calls.find((cmd) => cmd.includes("window-linked"))!;
			expect(session).toEqual(expect.arrayContaining(["set-hook", "-t", "dev3-abc", "window-linked"]));
			const inner = session[session.length - 1];
			expect(inner).toMatch(/^set-hook -w pane-exited "run-shell \\"curl -s '.*\/pane-exited\?session=dev3-abc&pane=#\{hook_pane\}' \|\| true\\""$/);
			expect(inner).not.toContain("##{");
		});
	});

	describe("the pane-killed route", () => {
		const call = (path: string, peer: string | null = "127.0.0.1") =>
			served.fetch!(new Request(`http://127.0.0.1:${getPtyPort()}${path}`), { requestIP: () => (peer ? { address: peer } : null), upgrade: vi.fn() });

		it("tells the app which task's window to re-cut when the hook names a live task session", async () => {
			const killed = vi.fn();
			setOnPaneKilled(killed);
			const id = track("task-kill-001");
			createSession(id, "proj-1", "/tmp/test-cwd", "bash", {});

			const response = call(`/pane-killed?session=${getSessionTmuxName(id)}`);

			expect(await response?.text()).toBe("ok");
			expect(killed).toHaveBeenCalledWith(id);
		});

		it("refuses the hook from off this machine", () => {
			expect(call("/pane-killed?session=dev3-abc", "192.168.0.217")?.status).toBe(403);
		});
	});

	describe("refreshStalePaneHooks", () => {
		const proc = (stdout: string) => ({ pid: 1, kill: vi.fn(), stdout: new Response(stdout).body, stderr: new Response("").body, exited: Promise.resolve(0) }) as any;
		const hookOn = (port: number) => `window-linked[0] set-hook -w pane-exited "run-shell \\"curl -s 'http://127.0.0.1:${port}/pane-exited?session=x&pane=#{hook_pane}' || true\\""\n`;
		const SESSIONS = "dev3-aaaaaaaa\t1\t0\t/\ndev3-bbbbbbbb\t1\t0\t/\ndev3-cccccccc\t1\t0\t/\ndev3-dddddddd\t1\t0\t/\ndev3-pt-eeeeeeee\t1\t0\t/\ndev3-dev-ffffffff\t1\t0\t/\nmain\t1\t0\t/\n";
		let hooks: Record<string, string>;
		let live: Set<number>;
		const probes: number[] = [];
		const refreshed = () => mockSpawn.mock.calls.map((c) => c[0] as string[]).filter((cmd) => cmd.includes("set-hook") && cmd.includes("window-linked")).map((cmd) => cmd[cmd.indexOf("-t") + 1]);

		beforeEach(() => {
			probes.length = 0;
			live = new Set();
			hooks = {};
			vi.stubGlobal("fetch", vi.fn(async (url: string) => {
				const port = Number(new URL(url).port);
				probes.push(port);
				if (!live.has(port)) throw new Error("ECONNREFUSED");
				return new Response("ok");
			}));
			mockSpawn.mockImplementation(((cmd: string[]) => {
				if (cmd.includes("list-sessions")) return proc(SESSIONS);
				if (cmd.includes("show-hooks")) return proc(hooks[cmd[cmd.indexOf("-t") + 1]] ?? "");
				if (cmd.includes("list-windows")) return proc(`@w-${cmd[cmd.indexOf("-t") + 1]}\t0\t0\t\tmain\n`);
				return proc("");
			}) as any);
		});
		afterEach(() => vi.unstubAllGlobals());

		it("leaves a session alone when another live dev3 instance serves its hook", async () => {
			live.add(54321);
			hooks["dev3-aaaaaaaa"] = hookOn(54321);
			hooks["dev3-bbbbbbbb"] = hookOn(54321);
			hooks["dev3-cccccccc"] = hookOn(1);
			await refreshStalePaneHooks("dev3");
			expect(refreshed()).toEqual(expect.not.arrayContaining(["dev3-aaaaaaaa", "dev3-bbbbbbbb"]));
			expect(refreshed()).toContain("dev3-cccccccc");
			// Each distinct port is probed once per sweep, and a probe says nothing but "ok" to be live.
			expect(probes.filter((port) => port === 54321)).toHaveLength(1);
		});

		it("touches task and project-terminal sessions only, never the skipped target, and survives a missing server", async () => {
			await refreshStalePaneHooks("dev3", "dev3-aaaaaaaa");
			expect(refreshed()).not.toContain("dev3-aaaaaaaa");
			expect(refreshed()).toContain("dev3-pt-eeeeeeee");
			expect(refreshed()).not.toContain("dev3-dev-ffffffff");
			expect(refreshed()).not.toContain("main");

			mockSpawn.mockImplementation((() => ({ pid: 1, kill: vi.fn(), stdout: new Response("").body, stderr: new Response("no server").body, exited: Promise.resolve(1) })) as any);
			await expect(refreshStalePaneHooks("dev3-side")).resolves.toBeUndefined();
		});
	});

	// ------- Terminal data handling -------

	describe("terminal data handling", () => {
		let capturedDataCb: ((terminal: unknown, data: string | Uint8Array) => void) | null;

		beforeEach(() => {
			capturedDataCb = null;
			mockSpawn.mockImplementation((_cmd: any, opts: any) => {
				if (opts?.terminal?.data) {
					capturedDataCb = opts.terminal.data;
				}
				return {
					pid: 100,
					terminal: { close: vi.fn(), resize: vi.fn(), write: vi.fn() },
					kill: vi.fn(),
					exited: new Promise(() => {}), // never resolves
				} as any;
			});
		});

		it("emits OSC 52 clipboard data to the client instead of spawning pbcopy", () => {
			const id = track("task-osc52-01");
			createSession(id, "proj-1", "/tmp/cwd", "bash", {});
			const osc52Cb = vi.fn();
			setOnOsc52Copy(osc52Cb);

			const testText = "Hello clipboard";
			const b64 = Buffer.from(testText).toString("base64");
			const osc52Seq = `\x1b]52;c;${b64}\x07`;

			mockSpawn.mockClear();

			capturedDataCb!(null, osc52Seq);

			expect(osc52Cb).toHaveBeenCalledWith({
				taskId: id,
				text: testText,
				len: testText.length,
			});
			expect(mockSpawn).not.toHaveBeenCalled();

			// An OSC 52 query (b64 is '?') is ignored.
			osc52Cb.mockClear();
			capturedDataCb!(null, "\x1b]52;c;?\x07");
			expect(osc52Cb).not.toHaveBeenCalled();
			expect(mockSpawn).not.toHaveBeenCalled();
		});
	});

	// ------- configureTmux via spawnPty (setTimeout) -------

	describe("configureTmux via spawnPty", () => {
		it("does not configure tmux when the session is destroyed before the timeout", async () => {
			vi.useFakeTimers();

			const id = track("task-conf-destroy");
			createSession(id, "proj-1", "/tmp/cwd", "bash", {}, "destroy-sock");
			mockSpawn.mockClear();

			// Tear the session down before the deferred 200ms configureTmux fires.
			// The pending timer must be cancelled — otherwise it fires later and
			// sources tmux config for a dead session (and, in the test suite,
			// leaks a stray source-file spawn into whatever test runs next).
			destroySession(id);

			await vi.advanceTimersByTimeAsync(400);

			const sourceCall = mockSpawn.mock.calls.find(
				(c) => Array.isArray(c[0]) && c[0].includes("source-file"),
			);
			expect(sourceCall).toBeUndefined();

			vi.useRealTimers();
		});
	});

	// ------- Project terminal sessions -------

	// ------- cwdExists -------
});

// ================================================================
// Held `dev3 message` vs the human at the keyboard
// ================================================================

describe("noteHumanTerminalInput", () => {
	const TASK = "task-typing";
	const session = { taskId: TASK } as any;

	function heldMessage() {
		const item = { text: "", deliver: vi.fn<() => HeldDeliveryResult>(() => "landed"), bytes: 0, submit: vi.fn<() => HeldDeliveryResult>(() => "landed") };
		holdAgentMessage(agentMessageHoldKey("tmux", TASK, "%1"), item, {});
		return item;
	}

	beforeEach(() => {
		resetAgentMessageHolds();
		vi.useFakeTimers();
	});
	afterEach(() => {
		resetAgentMessageHolds();
		vi.useRealTimers();
	});

	it("holds a message back while the user types, with no ceiling", async () => {
		const item = heldMessage();
		const ws: any = {};
		let elapsed = 0;
		while (elapsed < AGENT_MESSAGE_HOLD_CEILING_MS * 2) {
			await vi.advanceTimersByTimeAsync(1_000);
			elapsed += 1_000;
			noteHumanTerminalInput(session, ws, "a");
		}
		expect(item.deliver).not.toHaveBeenCalled();
	});

	it("lands it at once when he submits his own line", async () => {
		const item = heldMessage();
		noteHumanTerminalInput(session, {}, "ship it\r");
		await vi.advanceTimersByTimeAsync(0);
		expect(item.deliver).toHaveBeenCalledTimes(1);
		expect(item.submit).toHaveBeenCalledTimes(1);
		expect(pendingAgentMessageHoldCount()).toBe(0);
	});
});

describe("tmux task title", () => {
	const titleSets = () =>
		mockSpawn.mock.calls.map((c) => c[0] as string[]).filter((a) => Array.isArray(a) && a.includes("@dev3_task_title"));

	it("writes the flattened, markup-defused title into the task's own session, exactly targeted", async () => {
		expect(tmuxTaskTitleValue("  Fix\n the   #[fg=red]bar \t")).toBe("Fix the # [fg=red]bar");
		const id = "title-sync-task-0001";
		createSession(id, "proj-1", "/tmp/test-cwd", "bash", {});
		mockSpawn.mockClear();
		await syncTmuxTaskTitle(id, "Move tmux window bar to top");
		expect(titleSets()).toEqual([
			expect.arrayContaining(["-L", "dev3", "set-option", "-t", `=${getSessionTmuxName(id)}:`, "@dev3_task_title", "Move tmux window bar to top"]),
		]);
		destroySession(id);
	});
});
