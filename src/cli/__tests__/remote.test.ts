import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleRemote, printAccessForState, computeDetachedChildArgs, awaitTunnelReady, isTunnelLive, REMOTE_TUNNEL_WAIT, followLogCommand } from "../commands/remote";
import type { ParsedArgs } from "../args";
import { HTTP_REQUEST_LIMIT, HTTP_REQUEST_LIMIT_ENV } from "../../shared/http-request-limit";
import { MIN_REMOTE_STATIC_CODE_LENGTH } from "../../shared/remote-static-code";

/**
 * On the happy path `handleRemote` boots the headless server in-process via
 * `await import("../../bun/headless-entry")`. We can't let the real server boot
 * in a unit test, so we mock that module to an empty no-op — the dynamic import
 * then resolves instantly and `handleRemote` returns after applying its env
 * vars. `process.exit` is spied on so exitUsage() raises synchronously instead
 * of tearing the test runner down.
 */
vi.mock("../../bun/headless-entry", () => ({}));

// `dev3 remote --detach` spawns a detached background copy of itself. Stub spawn
// so the detach tests can drive the child's lifecycle without a real process.
vi.mock("node:child_process", () => ({
	spawn: vi.fn(() => ({ on: vi.fn(), unref: vi.fn(), pid: 1234 })),
	spawnSync: vi.fn(() => ({ status: 0, stdout: "", stderr: "" })),
}));

// status/url/stop read the lifecycle state file and talk to the running server
// over its CLI socket. Mock both boundaries so the dispatch + formatting logic
// is exercised without a real server or fs.
vi.mock("../../bun/remote-state", () => ({
	REMOTE_DIR: "/tmp/dev3-remote-unit-test",
	REMOTE_LOG_FILE: "/tmp/dev3-remote-unit-test/remote.log",
	readRemoteState: vi.fn(),
	isProcessAlive: vi.fn(),
	clearRemoteState: vi.fn(),
	acquireStartLock: vi.fn(() => 7),
	releaseStartLock: vi.fn(),
}));
vi.mock("../socket-client", () => ({
	sendRequest: vi.fn(),
}));
vi.mock("qrcode", () => ({
	default: { toString: vi.fn(async () => "QR-ASCII\n") },
}));

import { readRemoteState, isProcessAlive, clearRemoteState, acquireStartLock, releaseStartLock } from "../../bun/remote-state";
import { sendRequest } from "../socket-client";
import type { RemoteServerState } from "../../shared/types";

const mockReadState = vi.mocked(readRemoteState);
const mockIsAlive = vi.mocked(isProcessAlive);
const mockClearState = vi.mocked(clearRemoteState);
const mockAcquireLock = vi.mocked(acquireStartLock);
const mockReleaseLock = vi.mocked(releaseStartLock);
const mockSendRequest = vi.mocked(sendRequest);

function liveState(overrides: Partial<RemoteServerState> = {}): RemoteServerState {
	return {
		pid: 4242,
		port: 41234,
		socketPath: "/tmp/dev3-test.sock",
		tunnelRequested: true,
		staticCode: null,
		logFile: "/tmp/dev3-remote-unit-test/remote.log",
		startedAt: new Date(Date.now() - 65_000).toISOString(),
		version: "1.27.0",
		...overrides,
	};
}

function args(flags: Record<string, string> = {}, positional: string[] = []): ParsedArgs {
	return { positional, flags };
}

let exitSpy: ReturnType<typeof vi.spyOn>;
let stderrSpy: ReturnType<typeof vi.spyOn>;
let stdoutSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
	exitSpy = vi.spyOn(process, "exit").mockImplementation(((_code?: number) => {
		throw new Error("__exit__");
	}) as never);
	stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
	stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
	// clearAllMocks (afterEach) clears call history but NOT implementations, so
	// reset the lifecycle/socket mocks here to stop mockReturnValue bleed-through.
	mockReadState.mockReset();
	mockIsAlive.mockReset();
	mockClearState.mockReset();
	mockSendRequest.mockReset();
	mockAcquireLock.mockReset();
	mockAcquireLock.mockReturnValue(7); // default: lock granted
	mockReleaseLock.mockReset();
	// Shrink the tunnel-wait so tests never poll the real timers.
	REMOTE_TUNNEL_WAIT.pollIntervalMs = 1;
	REMOTE_TUNNEL_WAIT.connectTimeoutMs = 20;
	REMOTE_TUNNEL_WAIT.probeIntervalMs = 1;
	REMOTE_TUNNEL_WAIT.probeTimeoutMs = 20;
	REMOTE_TUNNEL_WAIT.settleMs = 0;
	// startDetached's tunnel wait probes the URL over HTTP once cloudflared
	// reports it. Stub fetch so the reachability probe resolves instantly
	// (200 = live) instead of hitting the network from a unit test.
	vi.stubGlobal("fetch", vi.fn(async () => ({ status: 200 }) as Response));
});

afterEach(() => {
	exitSpy.mockRestore();
	stderrSpy.mockRestore();
	stdoutSpy.mockRestore();
	vi.clearAllMocks();
	vi.unstubAllGlobals();
});


const stdoutText = () => stdoutSpy.mock.calls.map((c: unknown[]) => String(c[0])).join("");
const stderrText = () => stderrSpy.mock.calls.map((c: unknown[]) => String(c[0])).join("");

// Save/restore the DEV3_REMOTE_* env a foreground (--no-detach) boot writes, so a
// test that drives collectRemoteEnv doesn't leak vars into sibling tests.
const REMOTE_ENV_KEYS = [
	"DEV3_REMOTE_PORT", "DEV3_HEADLESS", "DEV3_REMOTE_NO_TUNNEL",
	"DEV3_VIEWS_DIR", "DEV3_REMOTE_STATIC_CODE", "DEV3_REMOTE_EXPOSE_PORTS",
] as const;
async function withRemoteEnvRestored(fn: () => Promise<void>): Promise<void> {
	const saved: Record<string, string | undefined> = {};
	for (const k of REMOTE_ENV_KEYS) saved[k] = process.env[k];
	try {
		await fn();
	} finally {
		for (const k of REMOTE_ENV_KEYS) {
			if (saved[k] === undefined) delete process.env[k];
			else process.env[k] = saved[k];
		}
	}
}

/** Runs `handleRemote` expecting a usage exit, and returns only the stderr it wrote. */
async function usageError(sub: string | undefined, flags: Record<string, string>): Promise<string> {
	stderrSpy.mockClear();
	await expect(handleRemote(sub, args(flags)), JSON.stringify({ sub, flags })).rejects.toThrow("__exit__");
	return stderrText();
}

describe("dev3 remote flag validation", () => {
	it("rejects a bad --port, an unknown flag, and an unknown subcommand", async () => {
		const cases: Array<[string | undefined, Record<string, string>, string]> = [
			[undefined, { port: "true" }, "--port requires a value"],
			[undefined, { port: "abc" }, "--port must be an integer"],
			[undefined, { port: "0" }, "--port must be an integer"],
			[undefined, { port: "70000" }, "--port must be an integer"],
			// Number.parseInt("3000abc", 10) === 3000; the trim/equality check must
			// reject this so we don't silently accept "3000abc" as 3000.
			[undefined, { port: "3000abc" }, "--port must be an integer"],
			[undefined, { bogus: "true" }, "Unknown option: --bogus"],
			["bogus", {}, "Unknown subcommand: remote bogus"],
		];
		for (const [sub, flags, message] of cases) {
			expect(await usageError(sub, flags), message).toContain(message);
		}
	});

	it("--no-detach applies a valid port to process.env (DEV3_REMOTE_PORT + DEV3_HEADLESS) and boots in-process", async () => {
		await withRemoteEnvRestored(async () => {
			await handleRemote(undefined, args({ port: "3000", "no-detach": "true" }));
			expect(process.env.DEV3_REMOTE_PORT).toBe("3000");
			expect(process.env.DEV3_HEADLESS).toBe("1");
		});
	});

	it("rejects a bad --expose-ports list", async () => {
		const cases: Array<[Record<string, string>, string]> = [
			[{ "expose-ports": "true" }, "--expose-ports requires a value"],
			[{ "expose-ports": "3000,abc" }, "invalid port"],
			[{ "expose-ports": "70000" }, "invalid port"],
			[{ "expose-ports": "3000abc" }, "invalid port"],
		];
		for (const [flags, message] of cases) {
			expect(await usageError(undefined, flags), JSON.stringify(flags)).toContain(message);
		}
	});
});

describe("dev3 remote --host validation", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	// The detached child inherits process.env, so an unchecked typo in the env
	// would reach the server, which would then bind somewhere the user never asked for.
	it("rejects a --host outside the three accepted values, and an invalid inherited DEV3_REMOTE_HOST", async () => {
		expect(await usageError(undefined, { host: "192.168.1.5" })).toContain("--host must be 127.0.0.1, localhost or 0.0.0.0");

		vi.stubEnv("DEV3_REMOTE_HOST", "127.0.0.l");
		expect(await usageError(undefined, {})).toContain('DEV3_REMOTE_HOST must be 127.0.0.1, localhost or 0.0.0.0 (got "127.0.0.l")');
	});

	it("lets a valid --host override an invalid inherited DEV3_REMOTE_HOST", async () => {
		vi.stubEnv("DEV3_REMOTE_HOST", "bogus");
		const savedHeadless = process.env.DEV3_HEADLESS;
		try {
			await handleRemote(undefined, args({ host: "127.0.0.1", "no-detach": "true" }));
			expect(process.env.DEV3_REMOTE_HOST).toBe("127.0.0.1");
		} finally {
			if (savedHeadless === undefined) delete process.env.DEV3_HEADLESS;
			else process.env.DEV3_HEADLESS = savedHeadless;
		}
	});
});

describe("dev3 remote --static-code on a public tunnel", () => {
	// The old gate read only the flag, so the same combination arriving through an
	// exported env var was waved through silently. Both spellings warn now.
	it("starts anyway and warns, for the flag and for a code inherited from the environment", async () => {
		await withRemoteEnvRestored(async () => {
			await handleRemote(undefined, args({ "static-code": "secret123", "no-detach": "true" }));
			expect(process.env.DEV3_REMOTE_STATIC_CODE).toBe("secret123");
			expect(process.env.DEV3_REMOTE_NO_TUNNEL).toBeUndefined();
			expect(stderrText()).toContain("public tunnel is on");
		});

		stderrSpy.mockClear();
		await withRemoteEnvRestored(async () => {
			process.env.DEV3_REMOTE_STATIC_CODE = "from-the-env";
			await handleRemote(undefined, args({ "no-detach": "true" }));
			expect(stderrText()).toContain("public tunnel is on");
		});
	});

	it("allows --static-code together with --no-tunnel, quietly", async () => {
		await withRemoteEnvRestored(async () => {
			await handleRemote(undefined, args({ "static-code": "secret123", "no-tunnel": "true", "no-detach": "true" }));
			expect(process.env.DEV3_REMOTE_STATIC_CODE).toBe("secret123");
			expect(process.env.DEV3_REMOTE_NO_TUNNEL).toBe("1");
			expect(stderrText()).not.toContain("public tunnel is on");
		});
	});

	// The code is a long-lived, multi-use bearer credential fronting a terminal,
	// so its length is the whole search space. Literal 7/8, NOT the constant: a
	// boundary written in terms of MIN_… moves with it and survives a lowering.
	it("rejects a 7-character code — the minimum is pinned at 8", async () => {
		expect(MIN_REMOTE_STATIC_CODE_LENGTH).toBe(8);
		await withRemoteEnvRestored(async () => {
			await expect(
				handleRemote(undefined, args({ "static-code": "abcdefg", "no-tunnel": "true" })),
			).rejects.toThrow("__exit__");
		});
		await withRemoteEnvRestored(async () => {
			await handleRemote(undefined, args({ "static-code": "abcdefgh", "no-tunnel": "true", "no-detach": "true" }));
			expect(process.env.DEV3_REMOTE_STATIC_CODE).toBe("abcdefgh");
		});
	});

	it("rejects one character below the minimum and accepts exactly the minimum", async () => {
		await withRemoteEnvRestored(async () => {
			const tooShort = "a".repeat(MIN_REMOTE_STATIC_CODE_LENGTH - 1);
			await expect(
				handleRemote(undefined, args({ "static-code": tooShort, "no-tunnel": "true" })),
			).rejects.toThrow("__exit__");
			expect(stderrText()).toContain(`at least ${MIN_REMOTE_STATIC_CODE_LENGTH} characters`);
		});

		await withRemoteEnvRestored(async () => {
			const exact = "a".repeat(MIN_REMOTE_STATIC_CODE_LENGTH);
			await handleRemote(undefined, args({ "static-code": exact, "no-tunnel": "true", "no-detach": "true" }));
			expect(process.env.DEV3_REMOTE_STATIC_CODE).toBe(exact);
		});
	});
});

describe("dev3 remote restart", () => {
	it("stops a running server (SIGTERM) then starts a fresh one; with none running, just starts", async () => {
		const killSpy = vi.spyOn(process, "kill").mockImplementation(() => true);
		mockReadState.mockReturnValue(liveState({ pid: 4242 }));
		// alive for the initial check, then dead so the grace loop exits immediately.
		mockIsAlive.mockReturnValueOnce(true).mockReturnValue(false);
		try {
			await withRemoteEnvRestored(async () => {
				await handleRemote("restart", args({ "no-detach": "true" }));
				expect(killSpy).toHaveBeenCalledWith(4242, "SIGTERM");
				expect(mockClearState).toHaveBeenCalled();
				expect(process.env.DEV3_HEADLESS).toBe("1"); // fresh server booted
			});

			killSpy.mockClear();
			mockClearState.mockClear();
			mockReadState.mockReturnValue(null);
			await withRemoteEnvRestored(async () => {
				await handleRemote("restart", args({ "no-detach": "true" }));
				expect(killSpy).not.toHaveBeenCalled(); // nothing to terminate
				expect(mockClearState).toHaveBeenCalled();
				expect(process.env.DEV3_HEADLESS).toBe("1");
			});
		} finally {
			killSpy.mockRestore();
		}
	});
});

describe("dev3 remote logs", () => {
	it("rejects a non-numeric --lines before touching the fs, and points at journalctl when no log file exists", async () => {
		expect(await usageError("logs", { lines: "abc" })).toContain("--lines must be a positive integer");
		expect(mockReadState).not.toHaveBeenCalled();

		// Guaranteed-absent path so the assertion can't be polluted by a sibling
		// test that created the conventional /tmp log via openSync.
		mockReadState.mockReturnValue(liveState({ logFile: "/nonexistent-dev3-remote/remote.log" }));
		await expect(handleRemote("logs", args())).rejects.toThrow("__exit__");
		expect(stderrText()).toContain("journalctl --user -u dev3-remote.service");
	});

	// h0x91b/dev-3.0#2499: Windows has no `tail`, so the log existed and still failed to print.
	it("prints the last --lines of the log in-process, without spawning `tail`", async () => {
		const dir = mkdtempSync(join(tmpdir(), "dev3-remote-logs-"));
		try {
			const logFile = join(dir, "remote.log");
			writeFileSync(logFile, "one\ntwo\nthree\nfour\n");
			mockReadState.mockReturnValue(liveState({ logFile }));
			vi.mocked(spawnSync).mockClear();

			await handleRemote("logs", args({ lines: "2" }));

			expect(stdoutText()).toBe("three\nfour\n");
			expect(spawnSync).not.toHaveBeenCalled();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("follows the log with tail on POSIX and PowerShell on Windows", () => {
		expect(followLogCommand("/x/remote.log", 50, "linux")).toEqual(["tail", ["-n", "50", "-f", "/x/remote.log"]]);
		const [command, winArgs] = followLogCommand("C:\\Users\\o'neil\\remote.log", 50, "win32");
		expect(command.toLowerCase()).toContain("powershell");
		expect(winArgs[winArgs.length - 1]).toBe("Get-Content -LiteralPath 'C:\\Users\\o''neil\\remote.log' -Tail 50 -Wait");
	});
});

describe("dev3 remote status", () => {
	it("status and stop report when no server is running", async () => {
		mockReadState.mockReturnValue(null);
		for (const sub of ["status", "stop"]) {
			stdoutSpy.mockClear();
			await expect(handleRemote(sub, args()), sub).rejects.toThrow("__exit__");
			expect(stdoutText(), sub).toContain("No dev3 remote server is running.");
		}
	});

	it("clears a stale record when the recorded pid is dead", async () => {
		mockReadState.mockReturnValue(liveState());
		mockIsAlive.mockReturnValue(false);
		await expect(handleRemote("status", args())).rejects.toThrow("__exit__");
		expect(mockClearState).toHaveBeenCalledOnce();
		expect(stdoutText()).toContain("cleared a stale record");
	});

	it("prints pid/port/uptime and a fresh URL for a live server", async () => {
		mockReadState.mockReturnValue(liveState({ pid: 4242, port: 41234 }));
		mockIsAlive.mockReturnValue(true);
		mockSendRequest.mockResolvedValue({
			id: "x", ok: true,
			data: { url: "https://abc.trycloudflare.com/?token=t", tunnelUrl: "https://abc.trycloudflare.com", port: 41234, staticCode: null },
		});
		await expect(handleRemote("status", args())).rejects.toThrow("__exit__");
		const out = stdoutText();
		expect(out).toContain("running");
		expect(out).toContain("4242");
		expect(out).toContain("41234");
		expect(out).toContain("https://abc.trycloudflare.com/?token=t");
	});
});

describe("dev3 remote url", () => {
	it("errors with APP_NOT_RUNNING exit when nothing is running", async () => {
		mockReadState.mockReturnValue(null);
		const codes: number[] = [];
		exitSpy.mockImplementation(((code?: number) => { codes.push(code ?? 0); throw new Error("__exit__"); }) as never);
		await expect(handleRemote("url", args())).rejects.toThrow("__exit__");
		expect(stderrText()).toContain("No dev3 remote server is running.");
		expect(codes).toContain(2); // CLI_EXIT_CODE_APP_NOT_RUNNING
	});

	it("prints a QR + URL from the running server with no sign-in link when no code is set, and no QR for localhost", async () => {
		mockReadState.mockReturnValue(liveState());
		mockIsAlive.mockReturnValue(true);
		mockSendRequest.mockResolvedValue({
			id: "x", ok: true,
			data: { url: "http://192.168.1.5:41234/?token=abc", tunnelUrl: null, port: 41234, staticCode: null, signInLink: null },
		});
		await expect(handleRemote("url", args())).rejects.toThrow("__exit__");
		let out = stdoutText();
		expect(out).toContain("QR-ASCII");
		expect(out).toContain("http://192.168.1.5:41234/?token=abc");
		expect(out).not.toContain("#code=");

		stdoutSpy.mockClear();
		mockSendRequest.mockResolvedValue({
			id: "x", ok: true,
			data: { url: "http://localhost:41234/?token=abc", tunnelUrl: null, port: 41234, staticCode: null },
		});
		await expect(handleRemote("url", args())).rejects.toThrow("__exit__");
		out = stdoutText();
		expect(out).not.toContain("QR-ASCII");
		expect(out).toContain("http://localhost:41234/?token=abc");
	});

	// The bookmarkable link is the whole answer to "do I really retype 30
	// characters on my phone every time" — if it stops being printed, the feature
	// is unreachable for anyone not opening the desktop modal.
	it("prints the bookmarkable sign-in link when a code is set", async () => {
		mockReadState.mockReturnValue(liveState());
		mockIsAlive.mockReturnValue(true);
		mockSendRequest.mockResolvedValue({
			id: "x", ok: true,
			data: {
				url: "http://192.168.1.5:41234/?token=abc",
				tunnelUrl: null,
				port: 41234,
				staticCode: "sesame-open-up",
				signInLink: "http://192.168.1.5:41234/?token=abc#code=sesame-open-up",
			},
		});
		await expect(handleRemote("url", args())).rejects.toThrow("__exit__");
		const out = stdoutText();
		expect(out).toContain("#code=sesame-open-up");
		// Both halves of the trade, or the user cannot judge whether to bookmark it.
		expect(out).toContain("never sent to a server");
		expect(out).toContain("live in the bookmark");
	});
});

describe("dev3 remote stop", () => {
	it("SIGTERMs a live server and reports it stopped", async () => {
		mockReadState.mockReturnValue(liveState({ pid: 4242 }));
		// alive at the guard check, dead on the first poll iteration
		mockIsAlive.mockReturnValueOnce(true).mockReturnValue(false);
		const killSpy = vi.spyOn(process, "kill").mockImplementation((() => true) as never);
		try {
			await expect(handleRemote("stop", args())).rejects.toThrow("__exit__");
			expect(killSpy).toHaveBeenCalledWith(4242, "SIGTERM");
			expect(mockClearState).toHaveBeenCalled();
			expect(stdoutText()).toContain("Stopped dev3 remote server (pid 4242)");
		} finally {
			killSpy.mockRestore();
		}
	});
});

describe("computeDetachedChildArgs (single-binary respawn argv)", () => {
	// Regression: on the COMPILED binary, `process.argv[1]` is bun's injected
	// virtual entry "/$bunfs/root/dev3". The old code passed `argv.slice(1)`, so
	// that path was re-sent as a positional and bun re-injected its own at the
	// child's argv[1], shoving ours to argv[2] where main() parsed it as the
	// command → "Unknown command: /$bunfs/root/dev3" and the bg server died.
	it("compiled binary: passes only user args (no /$bunfs entry, starts at 'remote'), preserving the user's flags", () => {
		const out = computeDetachedChildArgs(
			["/opt/homebrew/bin/dev3", "/$bunfs/root/dev3", "remote"],
			"/opt/homebrew/bin/dev3",
		);
		expect(out).toEqual(["remote", "--no-detach"]);
		expect(out).not.toContain("/$bunfs/root/dev3");

		expect(computeDetachedChildArgs(
			["/usr/local/bin/dev3", "/$bunfs/root/dev3", "remote", "start", "--port", "3000", "--no-tunnel"],
			"/usr/local/bin/dev3",
		)).toEqual(["remote", "start", "--port", "3000", "--no-tunnel", "--no-detach"]);
	});

	it("dev (bun run): keeps the entry script path as the first child arg", () => {
		const out = computeDetachedChildArgs(
			["/home/me/.bun/bin/bun", "/repo/src/cli/main.ts", "remote", "--port", "3000"],
			"/home/me/.bun/bin/bun",
		);
		expect(out).toEqual(["/repo/src/cli/main.ts", "remote", "--port", "3000", "--no-detach"]);
	});

	it("strips a user-passed --detach/--no-detach and appends exactly one --no-detach", () => {
		const out = computeDetachedChildArgs(
			["/usr/local/bin/dev3", "/$bunfs/root/dev3", "remote", "--detach"],
			"/usr/local/bin/dev3",
		);
		expect(out).toEqual(["remote", "--no-detach"]);
		expect(out.filter((a) => a === "--no-detach")).toHaveLength(1);
	});
});

describe("dev3 remote --detach (lifecycle)", () => {
	// A controllable fake ChildProcess. `fireError` makes child.on("error", …) fire
	// synchronously on registration, simulating an un-spawnable binary.
	function fakeChild(opts: { pid: number; fireError?: Error }) {
		return {
			pid: opts.pid,
			unref: vi.fn(),
			on(event: string, cb: (arg: unknown) => void) {
				if (event === "error" && opts.fireError) cb(opts.fireError);
				return this;
			},
		};
	}

	// Detach is the DEFAULT: bare `dev3 remote` (no flags) backgrounds the server
	// (spawns a detached child) instead of booting in-process. The child is forced
	// to --no-detach so it runs foreground and doesn't recursively detach.
	it("backgrounds by DEFAULT and forces --no-detach on the child", async () => {
		const { spawn } = await import("node:child_process");
		mockReadState.mockReturnValueOnce(null).mockReturnValue(liveState({ pid: 1234, port: 41234 }));
		mockSendRequest.mockResolvedValue({
			id: "x", ok: true,
			data: { url: "https://abc.trycloudflare.com/?token=t", tunnelUrl: "https://abc.trycloudflare.com", port: 41234, staticCode: null },
		});
		await expect(handleRemote(undefined, args())).rejects.toThrow("__exit__");
		expect(vi.mocked(spawn)).toHaveBeenCalled(); // detached child, not in-process boot
		const childArgs = vi.mocked(spawn).mock.calls[0][1] as string[];
		expect(childArgs).toContain("--no-detach"); // child runs foreground
		const childEnv = vi.mocked(spawn).mock.calls[0][2]?.env;
		expect(childEnv?.[HTTP_REQUEST_LIMIT_ENV]).toBe(String(HTTP_REQUEST_LIMIT));
		// Waited for the tunnel, so the printed link is the PUBLIC url (not LAN).
		expect(stdoutText()).toContain("https://abc.trycloudflare.com/?token=t");
	});

	// Regression: bare `dev3 remote` used to print the LAN URL the instant the
	// server recorded its port, before the Cloudflare tunnel registered — a
	// useless link the user had to swap via `dev3 remote url`. It must now wait.
	it("waits for the tunnel, then prints the public URL (tunnel comes up on a later poll)", async () => {
		mockReadState.mockReturnValueOnce(null).mockReturnValue(liveState({ pid: 1234, port: 41234 }));
		// First few polls: tunnel not up yet (null); then it registers.
		mockSendRequest
			.mockResolvedValueOnce({ id: "1", ok: true, data: { url: "http://192.168.0.9:41234/?token=t", tunnelUrl: null, port: 41234, staticCode: null } })
			.mockResolvedValue({ id: "2", ok: true, data: { url: "https://pub.trycloudflare.com/?token=t", tunnelUrl: "https://pub.trycloudflare.com", port: 41234, staticCode: null } });
		await expect(handleRemote(undefined, args())).rejects.toThrow("__exit__");
		const out = stdoutText();
		expect(out).toContain("Waiting for the Cloudflare tunnel");
		expect(out).toContain("https://pub.trycloudflare.com/?token=t");
		expect(out).not.toContain("192.168.0.9"); // never leaks the LAN URL
	});

	it("falls back to the local URL with a note when the tunnel never comes up", async () => {
		mockReadState.mockReturnValueOnce(null).mockReturnValue(liveState({ pid: 1234, port: 41234 }));
		mockSendRequest.mockResolvedValue({
			id: "x", ok: true,
			data: { url: "http://192.168.0.9:41234/?token=t", tunnelUrl: null, port: 41234, staticCode: null },
		});
		await expect(handleRemote(undefined, args())).rejects.toThrow("__exit__");
		const out = stdoutText();
		expect(out).toContain("didn't come up in time");
		expect(out).toContain("http://192.168.0.9:41234/?token=t"); // LAN URL as last resort
	});

	// --no-tunnel: no wait at all, print the LAN URL immediately.
	it("does NOT wait for a tunnel when --no-tunnel is set", async () => {
		mockReadState.mockReturnValueOnce(null).mockReturnValue(liveState({ pid: 1234, port: 41234, tunnelRequested: false }));
		mockSendRequest.mockResolvedValue({
			id: "x", ok: true,
			data: { url: "http://192.168.0.9:41234/?token=t", tunnelUrl: null, port: 41234, staticCode: null },
		});
		await expect(handleRemote(undefined, args({ "no-tunnel": "true" }))).rejects.toThrow("__exit__");
		const out = stdoutText();
		expect(out).not.toContain("Waiting for the Cloudflare tunnel");
		expect(out).toContain("http://192.168.0.9:41234/?token=t");
	});

	// F4: a second launch while another holds the start lock is refused (rather
	// than spawning a second server that orphans the first). Bails before spawn.
	it("refuses to start when the start lock is already held (F4)", async () => {
		mockAcquireLock.mockReturnValue(null);
		await expect(handleRemote(undefined, args({ detach: "true" }))).rejects.toThrow("__exit__");
		expect(stderrText()).toContain("already starting up");
	});

	// F2: spawn failing with ENOENT/EACCES must surface a friendly message via the
	// "error" event, not crash the CLI with an unhandled-error stack trace. In the
	// single-binary model startDetached spawns process.execPath directly (no
	// binary-locate gate), so the spawn site is reached unconditionally.
	it("surfaces a spawn error cleanly instead of an uncaught crash (F2)", async () => {
		const { spawn } = await import("node:child_process");
		mockReadState.mockReturnValue(null); // no prior server
		vi.mocked(spawn).mockReturnValue(fakeChild({ pid: 5151, fireError: new Error("spawn EACCES") }) as never);
		await expect(handleRemote(undefined, args({ detach: "true" }))).rejects.toThrow("__exit__");
		const out = stderrText();
		expect(out).toContain("exited during startup");
		expect(out).toContain("spawn EACCES");
		expect(mockReleaseLock).toHaveBeenCalled(); // lock released, not leaked
	});

	// F6: printAccessForState must honor notRunningIsFatal. The fatal path (used by
	// `url`) clears state + exits; the non-fatal path (used by --detach, where the
	// server is provably alive) rethrows WITHOUT clearing — clearing there would
	// orphan a live server whose socket simply hasn't come up yet.
	it("printAccessForState rethrows without clearing state when non-fatal, and clears + exits when fatal (F6)", async () => {
		mockSendRequest.mockRejectedValue(new Error("APP_NOT_RUNNING"));
		await expect(
			printAccessForState("/tmp/x.sock", { header: "h", withQr: false, notRunningIsFatal: false }),
		).rejects.toThrow("APP_NOT_RUNNING");
		expect(mockClearState).not.toHaveBeenCalled();

		const codes: number[] = [];
		exitSpy.mockImplementation(((code?: number) => { codes.push(code ?? 0); throw new Error("__exit__"); }) as never);
		await expect(
			printAccessForState("/tmp/x.sock", { header: "h", withQr: false, notRunningIsFatal: true }),
		).rejects.toThrow("__exit__");
		expect(mockClearState).toHaveBeenCalled();
		expect(codes).toContain(2); // CLI_EXIT_CODE_APP_NOT_RUNNING
	});
});

describe("awaitTunnelReady", () => {
	const fastTimings = { pollIntervalMs: 1, connectTimeoutMs: 200, probeIntervalMs: 1, probeTimeoutMs: 200, settleMs: 0 };
	const liveProbe = async () => true; // edge reachable on the first probe
	const cloudflareData = { url: "https://x.trycloudflare.com/?t", tunnelUrl: "https://x.trycloudflare.com", port: 1, staticCode: null };

	it("resolves true once the hostname is reported AND the edge is reachable, probing until it is", async () => {
		mockSendRequest
			.mockResolvedValueOnce({ id: "1", ok: true, data: { url: "http://lan/?t", tunnelUrl: null, port: 1, staticCode: null } })
			.mockResolvedValue({ id: "2", ok: true, data: cloudflareData });
		let calls = 0;
		const liveOnThirdProbe = async () => ++calls >= 3;
		await expect(awaitTunnelReady("/tmp/x.sock", fastTimings, liveOnThirdProbe)).resolves.toBe(true);
		expect(calls).toBeGreaterThanOrEqual(3);
	});

	it("resolves false when the hostname never appears, or appears but the edge never becomes reachable", async () => {
		mockSendRequest.mockResolvedValue({ id: "x", ok: true, data: { url: "http://lan/?t", tunnelUrl: null, port: 1, staticCode: null } });
		await expect(
			awaitTunnelReady("/tmp/x.sock", { ...fastTimings, connectTimeoutMs: 10 }, liveProbe),
		).resolves.toBe(false);

		// Phase 1 succeeds (hostname reported) but the probe never passes — the
		// DNS_PROBE_FINISHED_NXDOMAIN case: cloudflared announced but the edge
		// isn't routing yet. We must NOT report the link as ready.
		mockSendRequest.mockResolvedValue({ id: "x", ok: true, data: cloudflareData });
		const neverLive = async () => false;
		await expect(
			awaitTunnelReady("/tmp/x.sock", { ...fastTimings, probeTimeoutMs: 5 }, neverLive),
		).resolves.toBe(false);
	});

	it("keeps waiting through APP_NOT_RUNNING (socket still booting)", async () => {
		mockSendRequest
			.mockRejectedValueOnce(new Error("APP_NOT_RUNNING"))
			.mockResolvedValue({ id: "2", ok: true, data: cloudflareData });
		await expect(awaitTunnelReady("/tmp/x.sock", fastTimings, liveProbe)).resolves.toBe(true);
	});

	it("rethrows non-APP_NOT_RUNNING socket errors", async () => {
		mockSendRequest.mockRejectedValue(new Error("EPIPE broken socket"));
		await expect(awaitTunnelReady("/tmp/x.sock", fastTimings, liveProbe)).rejects.toThrow("EPIPE");
	});
});

describe("isTunnelLive", () => {
	it("is live on a real HTTP status, NOT live on a Cloudflare 530 or a thrown fetch (NXDOMAIN / refused)", async () => {
		vi.stubGlobal("fetch", vi.fn(async () => ({ status: 200 }) as Response));
		await expect(isTunnelLive("https://x.trycloudflare.com")).resolves.toBe(true);

		vi.stubGlobal("fetch", vi.fn(async () => ({ status: 530 }) as Response));
		await expect(isTunnelLive("https://x.trycloudflare.com")).resolves.toBe(false);

		vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("getaddrinfo ENOTFOUND"); }));
		await expect(isTunnelLive("https://x.trycloudflare.com")).resolves.toBe(false);
	});
});

describe("dev3 remote service subcommands (dispatch)", () => {
	// The test host is macOS; both service subcommands are Linux-only, so they
	// exit early with that message — enough to prove the dispatch wiring.
	it("routes install-service and uninstall-service", async () => {
		if (process.platform === "linux") return; // would touch real systemd — skip on Linux CI
		for (const sub of ["install-service", "uninstall-service"]) {
			expect(await usageError(sub, {}), sub).toContain("Linux-only");
		}
	});
});
