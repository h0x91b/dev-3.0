import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { handleRemote, computeDetachedChildArgs, awaitTunnelReady, REMOTE_TUNNEL_WAIT } from "../commands/remote";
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
});

describe("dev3 remote --static-code on a public tunnel", () => {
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

describe("dev3 remote status", () => {
	it("clears a stale record when the recorded pid is dead", async () => {
		mockReadState.mockReturnValue(liveState());
		mockIsAlive.mockReturnValue(false);
		await expect(handleRemote("status", args())).rejects.toThrow("__exit__");
		expect(mockClearState).toHaveBeenCalledOnce();
		expect(stdoutText()).toContain("cleared a stale record");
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
});

describe("dev3 remote --detach (lifecycle)", () => {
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

	// F4: a second launch while another holds the start lock is refused (rather
	// than spawning a second server that orphans the first). Bails before spawn.
	it("refuses to start when the start lock is already held (F4)", async () => {
		mockAcquireLock.mockReturnValue(null);
		await expect(handleRemote(undefined, args({ detach: "true" }))).rejects.toThrow("__exit__");
		expect(stderrText()).toContain("already starting up");
	});
});

describe("awaitTunnelReady", () => {
	const fastTimings = { pollIntervalMs: 1, connectTimeoutMs: 200, probeIntervalMs: 1, probeTimeoutMs: 200, settleMs: 0 };
// edge reachable on the first probe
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
});

