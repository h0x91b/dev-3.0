import { describe, it, expect, beforeEach, afterEach, vi, type Mock } from "vitest";

vi.mock("../spawn", () => ({
	spawn: vi.fn(),
	spawnSync: vi.fn(),
}));

const whichMocks = vi.hoisted(() => ({ whichSync: vi.fn() }));
vi.mock("../which", () => ({ whichSync: whichMocks.whichSync }));

const loggerMocks = vi.hoisted(() => ({
	debug: vi.fn(),
	info: vi.fn(),
	warn: vi.fn(),
	error: vi.fn(),
}));

vi.mock("../logger", () => ({
	createLogger: () => loggerMocks,
}));

// The provider is resolved from the user's real settings file, which must never
// decide what these tests exercise. Default to the built-in provider; the
// bring-your-own-tunnel cases opt in explicitly.
const providerMocks = vi.hoisted(() => ({
	resolveRemoteTunnelProvider: vi.fn<() => import("../tunnel-provider").ResolvedTunnelProvider>(() => ({
		kind: "cloudflare",
		command: null,
		urlRegex: null,
	})),
}));

vi.mock("../tunnel-provider", async () => {
	const actual = await vi.importActual<typeof import("../tunnel-provider")>("../tunnel-provider");
	return { ...actual, resolveRemoteTunnelProvider: providerMocks.resolveRemoteTunnelProvider };
});

// Hostname stability is learned from a file on disk; these tests decide the answer
// rather than the developer's own history of tunnel runs.
const hostMemoryMocks = vi.hoisted(() => ({
	recordCustomTunnelUrl: vi.fn<(command: string, url: string) => boolean>(() => false),
	customTunnelHostIsStable: vi.fn<(command: string) => boolean>(() => false),
}));

vi.mock("../tunnel-host-memory", () => hostMemoryMocks);

import { spawn as mockSpawn, spawnSync as mockSpawnSync } from "../spawn";
import { isTunnelBinaryAvailable, startTunnel, stopTunnel, getTunnelUrl, getTunnelState, tunnelManager, adoptMainTunnel, releaseMainTunnelForHandoff, stopMainTunnelForStableHandoff, getMainTunnelFailureReason, TUNNEL_EDGE_READY, CUSTOM_TUNNEL_EDGE_READY, TUNNEL_RECOVERY, _resetState } from "../cloudflare-tunnel";
import { GENERIC_TUNNEL_URL_REGEX } from "../tunnel-provider";

// The edge-readiness gate polls cloudflared's /ready over the real timeout in
// production; shrink it for every test so a start without a mocked /ready falls
// through to the best-effort "connected" quickly instead of hanging.
const REAL_EDGE_READY = { ...TUNNEL_EDGE_READY };
const REAL_CUSTOM_EDGE_READY = { ...CUSTOM_TUNNEL_EDGE_READY };
const REAL_RECOVERY = { ...TUNNEL_RECOVERY };
beforeEach(() => {
	// Recovery never fires on its own here; the cases that exercise it shorten the delays.
	TUNNEL_RECOVERY.retryDelaysMs = [60_000];
	TUNNEL_RECOVERY.oldProcessExitTimeoutMs = 5;
	TUNNEL_RECOVERY.provenAfterMs = REAL_RECOVERY.provenAfterMs;
	TUNNEL_EDGE_READY.timeoutMs = 15;
	TUNNEL_EDGE_READY.pollMs = 1;
	CUSTOM_TUNNEL_EDGE_READY.timeoutMs = 15;
	CUSTOM_TUNNEL_EDGE_READY.pollMs = 1;
	providerMocks.resolveRemoteTunnelProvider.mockReturnValue({ kind: "cloudflare", command: null, urlRegex: null });
	hostMemoryMocks.recordCustomTunnelUrl.mockReturnValue(false);
	hostMemoryMocks.customTunnelHostIsStable.mockReturnValue(false);
});
afterEach(() => {
	TUNNEL_EDGE_READY.timeoutMs = REAL_EDGE_READY.timeoutMs;
	TUNNEL_EDGE_READY.pollMs = REAL_EDGE_READY.pollMs;
	CUSTOM_TUNNEL_EDGE_READY.timeoutMs = REAL_CUSTOM_EDGE_READY.timeoutMs;
	CUSTOM_TUNNEL_EDGE_READY.pollMs = REAL_CUSTOM_EDGE_READY.pollMs;
	TUNNEL_RECOVERY.retryDelaysMs = REAL_RECOVERY.retryDelaysMs;
	TUNNEL_RECOVERY.oldProcessExitTimeoutMs = REAL_RECOVERY.oldProcessExitTimeoutMs;
	_resetState();
	vi.unstubAllGlobals();
});

// ================================================================
// resolveTunnelEdgeBind / buildTunnelArgv — leaving through a chosen interface
// ================================================================

// ================================================================
// resolveTunnelProtocol — QUIC/UDP-7844-blocked networks need http2
// ================================================================

// ================================================================
// parseTunnelUrl — unit tests for stderr parser
// ================================================================

// ================================================================
// isTunnelBinaryAvailable
// ================================================================

// ================================================================
// startTunnel / stopTunnel / getTunnelUrl / getTunnelState
// ================================================================

describe("startTunnel", () => {
	beforeEach(() => {
		_resetState();
		vi.clearAllMocks();
	});

	function makeStderrStream(lines: string[], delayMs = 0): ReadableStream<Uint8Array> {
		const encoder = new TextEncoder();
		return new ReadableStream({
			async start(controller) {
				for (const line of lines) {
					if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
					controller.enqueue(encoder.encode(line + "\n"));
				}
				controller.close();
			},
		});
	}

	function setupSpawnMock(stderrLines: string[], delayMs = 0) {
		const killFn = vi.fn();
		let exitResolve: () => void;
		const exitedPromise = new Promise<void>((r) => {
			exitResolve = r;
		});

		(mockSpawn as Mock).mockReturnValue({
			kill: killFn,
			exited: exitedPromise,
			stderr: makeStderrStream(stderrLines, delayMs),
		});

		return { killFn, triggerExit: () => exitResolve!() };
	}

	it("returns public URL when found in stderr, and reuses it while connected", async () => {
		setupSpawnMock([
			"INF Starting tunnel",
			"INF Registered connection",
			"INF |  https://test-abc.trycloudflare.com",
			"INF Connection established",
		]);

		const url = await startTunnel(8080);
		expect(url).toBe("https://test-abc.trycloudflare.com");
		expect(getTunnelUrl()).toBe("https://test-abc.trycloudflare.com");
		expect(getTunnelState()).toBe("connected");

		expect(mockSpawn).toHaveBeenCalledWith(
			["cloudflared", "tunnel", "--protocol", "http2", "--url", "http://localhost:8080"],
			{ stdout: "ignore", stderr: "pipe" },
		);

		// Already connected: the existing URL comes back without a second spawn.
		expect(await startTunnel(8080)).toBe("https://test-abc.trycloudflare.com");
		expect(mockSpawn).toHaveBeenCalledTimes(1);
	});
});

describe("stopTunnel", () => {
	beforeEach(() => {
		_resetState();
		vi.clearAllMocks();
	});

	it("kills process and resets state, and is a no-op on the main entry afterwards", async () => {
		const killFn = vi.fn();
		const encoder = new TextEncoder();
		(mockSpawn as Mock).mockReturnValue({
			kill: killFn,
			exited: new Promise<void>(() => {}),
			stderr: new ReadableStream({
				start(controller) {
					controller.enqueue(encoder.encode("https://stop-test.trycloudflare.com\n"));
					controller.close();
				},
			}),
		});

		expect(getTunnelState()).toBe("idle");
		expect(getTunnelUrl()).toBeNull();
		await startTunnel(8080);
		expect(getTunnelState()).toBe("connected");
		expect(tunnelManager.get("main")).toBeDefined();

		stopTunnel();

		expect(killFn).toHaveBeenCalled();
		expect(getTunnelUrl()).toBeNull();
		expect(getTunnelState()).toBe("idle");
		expect(tunnelManager.get("main")).toBeUndefined();
		stopTunnel();
		expect(getTunnelState()).toBe("idle");
	});
});

// ================================================================
// tunnelManager — multi-entry coverage
// ================================================================

describe("tunnelManager", () => {
	beforeEach(() => {
		_resetState();
		vi.clearAllMocks();
	});

	function mockSpawnReturning(url: string) {
		const encoder = new TextEncoder();
		(mockSpawn as Mock).mockReturnValueOnce({
			kill: vi.fn(),
			exited: new Promise<void>(() => {}),
			stderr: new ReadableStream({
				start(controller) {
					controller.enqueue(encoder.encode(`INF | ${url}\n`));
					controller.close();
				},
			}),
		});
	}

	it("mints a unique subToken per entry", async () => {
		mockSpawnReturning("https://a.trycloudflare.com");
		mockSpawnReturning("https://b.trycloudflare.com");

		const a = await tunnelManager.start({ id: "task:t1:shared", kind: "task-shared", targetPort: 8080, taskId: "t1", ports: [3000, 5173] });
		const b = await tunnelManager.start({ id: "task:t2:shared", kind: "task-shared", targetPort: 8080, taskId: "t2", ports: [3001] });

		expect(a.subToken).toBeTruthy();
		expect(b.subToken).toBeTruthy();
		expect(a.subToken).not.toBe(b.subToken);
		expect(a.ports).toEqual([3000, 5173]);
		expect(b.ports).toEqual([3001]);
	});
});

describe("tunnel recovery", () => {
	beforeEach(() => {
		_resetState();
		vi.clearAllMocks();
		vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}", { status: 503 })));
	});

	afterEach(() => {
		tunnelManager.setChangeHook(null);
		// The "must not respawn" cases leave a queued spawn unconsumed on purpose.
		(mockSpawn as Mock).mockReset();
		(mockSpawnSync as Mock).mockReset();
	});

	/**
	 * One spawn: a live tunnel that prints `url` and runs until `exit()` — or until
	 * killed, with `exitOnKill` — or a start that exits `failCode` when `url` is null.
	 */
	function mockTunnelProcess(url: string | null, { exitOnKill = false, pid = 7000, failCode = 1 } = {}) {
		const encoder = new TextEncoder();
		let exit!: (code: number) => void;
		const exited = new Promise<number>((resolve) => {
			exit = resolve;
		});
		let stream!: ReadableStreamDefaultController<Uint8Array>;
		const kill = vi.fn(() => {
			if (!exitOnKill) return;
			try {
				stream.close();
			} catch {
				// already closed
			}
			exit(143);
		});
		const output = url
			? `INF Starting metrics server on 127.0.0.1:20300/metrics\nINF | ${url}\n`
			: "ERR failed to reach the edge\n";
		(mockSpawn as Mock).mockReturnValueOnce({
			pid,
			kill,
			exited,
			stderr: new ReadableStream({
				start(controller) {
					stream = controller;
					if (url !== undefined) controller.enqueue(encoder.encode(output));
					if (!url) controller.close();
				},
			}),
		});
		if (!url) exit(failCode);
		return { kill, exit };
	}

	async function failHealthChecks(id: string, times: number): Promise<void> {
		for (let i = 0; i < times; i++) await tunnelManager.checkHealth(id);
	}

	it("SIGKILLs an old process that outlives SIGTERM, then starts the successor", async () => {
		const old = mockTunnelProcess("https://wedged.trycloudflare.com");
		mockTunnelProcess("https://fresh.trycloudflare.com");
		await startTunnel(8080);

		await failHealthChecks("main", 3);
		expect(old.kill).toHaveBeenCalledWith(9);
		expect(getTunnelUrl()).toBe("https://fresh.trycloudflare.com");
	});

	it("keeps retrying a failed restart until a successor comes up", async () => {
		TUNNEL_RECOVERY.retryDelaysMs = [1];
		mockTunnelProcess("https://stale.trycloudflare.com");
		mockTunnelProcess(null);
		mockTunnelProcess(null);
		mockTunnelProcess("https://back.trycloudflare.com");
		const hook = vi.fn();
		tunnelManager.setChangeHook(hook);
		await startTunnel(8080);

		await failHealthChecks("main", 3);
		expect(loggerMocks.error).toHaveBeenCalledWith("Tunnel restart failed", expect.objectContaining({ id: "main" }));

		await vi.waitFor(() => expect(getTunnelUrl()).toBe("https://back.trycloudflare.com"));
		expect(mockSpawn).toHaveBeenCalledTimes(4);
		expect(loggerMocks.info).toHaveBeenCalledWith("Tunnel recovered", expect.objectContaining({ id: "main", attempt: 3 }));
		// Once when the stale URL stops serving, once when the tunnel is back.
		expect(hook).toHaveBeenCalledTimes(2);
		expect(hook).toHaveBeenNthCalledWith(1, expect.objectContaining({ id: "main", url: null, placeholder: true }), "https://stale.trycloudflare.com");
		expect(hook).toHaveBeenNthCalledWith(2, expect.objectContaining({ id: "main", url: "https://back.trycloudflare.com" }), "https://stale.trycloudflare.com");
	});

	it("never asks Cloudflare again by itself for a tunnel whose caller does", async () => {
		TUNNEL_RECOVERY.retryDelaysMs = [1];
		const start = () => tunnelManager.start({ id: "mesh", kind: "mesh", targetPort: 7, callerRetries: true });
		const { exit } = mockTunnelProcess("https://one.trycloudflare.com");
		await start();
		exit(1);
		await vi.waitFor(() => expect(tunnelManager.get("mesh")).toBeUndefined());
		mockTunnelProcess("https://two.trycloudflare.com", { exitOnKill: true });
		await start();
		await failHealthChecks("mesh", 30);
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(tunnelManager.get("mesh")).toBeUndefined();
		expect(mockSpawn).toHaveBeenCalledTimes(2);
	});

	it("keeps a shared tunnel's subtoken across recovery", async () => {
		TUNNEL_RECOVERY.retryDelaysMs = [1];
		const first = mockTunnelProcess("https://shared-a.trycloudflare.com");
		mockTunnelProcess("https://shared-b.trycloudflare.com");
		const original = await tunnelManager.start({ id: "task:t1:shared", kind: "task-shared", targetPort: 9000, ports: [3000], taskId: "t1" });

		first.exit(1);
		await vi.waitFor(() => expect(tunnelManager.get("task:t1:shared")?.url).toBe("https://shared-b.trycloudflare.com"));
		expect(tunnelManager.get("task:t1:shared")?.subToken).toBe(original.subToken);
	});
});

// ================================================================
// Handoff — the one place a cloudflared child is deliberately leaked
// ================================================================

describe("releaseMainTunnelForHandoff / adoptMainTunnel", () => {
	beforeEach(() => {
		_resetState();
		vi.clearAllMocks();
	});

	function startWithUrl(url: string, pid = 4242) {
		const killFn = vi.fn();
		const encoder = new TextEncoder();
		(mockSpawn as Mock).mockReturnValue({
			pid,
			kill: killFn,
			exited: new Promise<void>(() => {}),
			stderr: new ReadableStream({
				start(controller) {
					controller.enqueue(encoder.encode("INF Starting metrics server on 127.0.0.1:20241/metrics\n"));
					controller.enqueue(encoder.encode(`INF |  ${url}\n`));
					controller.close();
				},
			}),
		});
		return { killFn };
	}

	it("hands back the pid and URL WITHOUT killing cloudflared — that is the whole point", async () => {
		expect(releaseMainTunnelForHandoff()).toBeNull(); // nothing connected yet
		const { killFn } = startWithUrl("https://keepme.trycloudflare.com");
		await startTunnel(8080);

		const released = releaseMainTunnelForHandoff();

		expect(released).toEqual({
			pid: 4242,
			url: "https://keepme.trycloudflare.com",
			metricsReadyUrl: "http://127.0.0.1:20241/ready",
		});
		// Killing it would change the public hostname, which is exactly what the
		// handoff exists to prevent.
		expect(killFn).not.toHaveBeenCalled();
		// The manager has forgotten it, so nothing here will try to manage it again.
		expect(getTunnelState()).toBe("idle");
	});

	it("registers an inherited process as the live main tunnel, and signals it on stop so a restart cannot orphan it", () => {
		adoptMainTunnel({
			pid: 5150,
			url: "https://inherited.trycloudflare.com",
			metricsReadyUrl: "http://127.0.0.1:20241/ready",
			targetPort: 8080,
		});

		expect(getTunnelUrl()).toBe("https://inherited.trycloudflare.com");
		expect(getTunnelState()).toBe("connected");
		// Nothing was spawned: the process already exists.
		expect(mockSpawn).not.toHaveBeenCalled();

		const killSpy = vi.spyOn(process, "kill").mockImplementation(() => true);
		try {
			stopTunnel();
			expect(killSpy).toHaveBeenCalledWith(5150, "SIGTERM");
			expect(getTunnelState()).toBe("idle");
		} finally {
			killSpy.mockRestore();
		}
	});
});

// ================================================================
// Custom provider readiness — a public-URL probe stands in for cloudflared's
// local /ready endpoint, which a bring-your-own tunnel does not have.
// ================================================================

describe("custom tunnel edge readiness", () => {
	const COMMAND = "fake-tunnel {port}";

	beforeEach(() => {
		_resetState();
		vi.clearAllMocks();
		providerMocks.resolveRemoteTunnelProvider.mockReturnValue({
			kind: "custom",
			command: COMMAND,
			urlRegex: GENERIC_TUNNEL_URL_REGEX,
		});
	});

	function setupCustomSpawn(lines: string[]) {
		const encoder = new TextEncoder();
		const stream = (out: string[]) => new ReadableStream<Uint8Array>({
			start(controller) {
				for (const line of out) controller.enqueue(encoder.encode(line + "\n"));
				controller.close();
			},
		});
		(mockSpawn as Mock).mockReturnValue({
			kill: vi.fn(),
			exited: new Promise<void>(() => {}),
			stdout: stream(lines),
			stderr: stream([]),
		});
	}

	it("treats an auth-gated response as a routable edge", async () => {
		// A tunnel that gates access answers 403 from its own edge — that still
		// proves the hostname resolves and forwards, which is what readiness means.
		vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 403 })));
		setupCustomSpawn(["Public: https://gated.example.com"]);

		await startTunnel(8080);
		expect(getTunnelState()).toBe("connected");
		expect(loggerMocks.info).toHaveBeenCalledWith(
			"Tunnel connected",
			expect.objectContaining({ edgeCheck: "ready" }),
		);
		expect(loggerMocks.warn).not.toHaveBeenCalledWith(
			"Tunnel edge not confirmed within timeout; publishing URL best-effort",
			expect.anything(),
		);
	});
});

// ================================================================
// Stable hostnames — a custom provider that reuses its hostname does not need
// the leaked-process handoff at all.
// ================================================================

describe("custom tunnel hostname stability", () => {
	const COMMAND = "fake-tunnel {port} --name box";

	beforeEach(() => {
		_resetState();
		vi.clearAllMocks();
		providerMocks.resolveRemoteTunnelProvider.mockReturnValue({
			kind: "custom",
			command: COMMAND,
			urlRegex: GENERIC_TUNNEL_URL_REGEX,
		});
		vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 200 })));
	});

	function setupCustomSpawn(url: string, pid = 7373) {
		const killFn = vi.fn();
		const encoder = new TextEncoder();
		const stream = (out: string[]) => new ReadableStream<Uint8Array>({
			start(controller) {
				for (const line of out) controller.enqueue(encoder.encode(line + "\n"));
				controller.close();
			},
		});
		(mockSpawn as Mock).mockReturnValue({
			pid,
			kill: killFn,
			exited: new Promise<void>(() => {}),
			stdout: stream([`Public: ${url}`]),
			stderr: stream([]),
		});
		return { killFn };
	}

	it("stops a stable-hostname tunnel for the handoff instead of leaking the process", async () => {
		hostMemoryMocks.recordCustomTunnelUrl.mockReturnValue(true);
		const { killFn } = setupCustomSpawn("https://box-dev3.example.com");
		await startTunnel(8080);
		expect(loggerMocks.info).toHaveBeenCalledWith("Tunnel connected", expect.objectContaining({ hostname: "stable" }));

		expect(stopMainTunnelForStableHandoff()).toBe("https://box-dev3.example.com");
		// Killed on purpose: the successor's own spawn lands on the same hostname.
		expect(killFn).toHaveBeenCalled();
		expect(getTunnelState()).toBe("idle");
	});
});

// ================================================================
// Custom provider on per-task port tunnels — one provider for every kind
// ================================================================

// ================================================================
// Fail-closed misconfiguration + runtime-derived availability
// ================================================================

describe("misconfigured custom provider (blank command)", () => {
	beforeEach(() => {
		_resetState();
		vi.clearAllMocks();
		providerMocks.resolveRemoteTunnelProvider.mockReturnValue({
			kind: "misconfigured",
			command: null,
			urlRegex: null,
		});
	});

	it("starts NOTHING — never falls back to cloudflared", async () => {
		const url = await startTunnel(8080);

		expect(url).toBeNull();
		expect(mockSpawn).not.toHaveBeenCalled();
		expect(getMainTunnelFailureReason()).toBe("command-empty");
		// Reported unavailable so the modal explains instead of toggling.
		expect(isTunnelBinaryAvailable()).toBe(false);
	});
});

describe("custom command availability is derived from the run, not a PATH probe", () => {
	beforeEach(() => {
		_resetState();
		vi.clearAllMocks();
		providerMocks.resolveRemoteTunnelProvider.mockReturnValue({
			kind: "custom",
			// The shapes a string probe gets wrong: quoted path + env assignment.
			command: 'NGROK_AUTHTOKEN=abc "/opt/my tools/tunnel.sh" {port}',
			urlRegex: GENERIC_TUNNEL_URL_REGEX,
		});
	});

	it("sweeps a pipeline's children captured BEFORE the wrapper shell dies", async () => {
		const encoder = new TextEncoder();
		const stream = (out: string[]) => new ReadableStream<Uint8Array>({
			start(controller) {
				for (const line of out) controller.enqueue(encoder.encode(line + "\n"));
				controller.close();
			},
		});
		const killFn = vi.fn();
		(mockSpawn as Mock).mockReturnValue({
			pid: 5150,
			kill: killFn,
			exited: new Promise<void>(() => {}),
			stdout: stream(["Public: https://pipe.example.com"]),
			stderr: stream([]),
		});
		vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 200 })));
		await startTunnel(8080);

		// pgrep answers with a surviving pipeline child; it must be captured
		// before sh is killed (afterwards it is reparented to init and unfindable).
		(mockSpawnSync as Mock).mockReturnValue({ exitCode: 0, stdout: Buffer.from("6161\n") });
		const processKill = vi.spyOn(process, "kill").mockImplementation(() => true);
		try {
			stopTunnel();
			expect(mockSpawnSync).toHaveBeenCalledWith(["pgrep", "-P", "5150"]);
			expect(killFn).toHaveBeenCalled();
			expect(processKill).toHaveBeenCalledWith(6161, "SIGTERM");
		} finally {
			processKill.mockRestore();
		}
	});
});

