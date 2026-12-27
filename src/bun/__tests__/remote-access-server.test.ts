import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// Create temp static root with test files
const testStaticRoot = join(tmpdir(), `dev3-static-test-${process.pid}`);

beforeAll(() => {
	// Agents run inside dev3 sessions where DEV3_REMOTE_STATIC_CODE is set;
	// getStaticCode() would pick it up and break the token assertions.
	delete process.env.DEV3_REMOTE_STATIC_CODE;
	mkdirSync(join(testStaticRoot, "assets"), { recursive: true });
	mkdirSync(join(testStaticRoot, "subdir"), { recursive: true });
	writeFileSync(join(testStaticRoot, "index.html"), "<html>root</html>");
	writeFileSync(join(testStaticRoot, "assets", "app.js"), "console.log('ok')");
	writeFileSync(join(testStaticRoot, "subdir", "index.html"), "<html>sub</html>");
});

afterAll(() => {
	rmSync(testStaticRoot, { recursive: true, force: true });
});

// Mock electrobun to use our temp dir
vi.mock("electrobun/bun", () => ({
	PATHS: { VIEWS_FOLDER: "/nonexistent-views" },
	Utils: {},
	Updater: {
		localInfo: {
			version: vi.fn().mockResolvedValue("0.0.0-test"),
			hash: vi.fn().mockResolvedValue("deadbeef"),
			channel: vi.fn().mockResolvedValue("dev"),
		},
	},
}));

vi.mock("../logger", () => ({
	createLogger: () => ({
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
	}),
}));

vi.mock("../jwt", () => ({
	initSecret: vi.fn(),
	createQrToken: vi.fn().mockResolvedValue("test-token"),
	createSessionToken: vi.fn().mockResolvedValue("test-session-token"),
	exchangeQrForSession: vi.fn(),
	refreshSession: vi.fn(),
	verifySessionToken: vi.fn(),
	SESSION_TOKEN_TTL_S: 24 * 60 * 60,
}));

vi.mock("../cloudflare-tunnel", () => ({
	getTunnelUrl: vi.fn().mockReturnValue(null),
	getTunnelState: vi.fn().mockReturnValue("idle"),
}));

// Mutable so the port tests can drive the `remotePort` setting.
const mockSettings: { theme: string; resolvedTheme: string; remotePort?: number; localNetworkAccess?: boolean } = {
	theme: "light",
	resolvedTheme: "light",
};

vi.mock("../settings", () => ({
	loadSettingsSync: vi.fn(() => mockSettings),
}));

vi.mock("../theme-state", () => ({
	getCurrentUiTheme: vi.fn(() => "dark"),
}));

vi.mock("qrcode", () => ({
	default: { toDataURL: vi.fn().mockResolvedValue("data:image/png;base64,test") },
}));

// Override the static root used by the module.
// The module computes staticRoot at import time, so we need to patch resolve
// to return our test dir when it resolves dist/ or views/ paths.
// Simpler approach: we'll directly test the path traversal logic.

// ================================================================
// Path traversal tests (testing the security logic directly)
// ================================================================

import { resolve } from "node:path";

import { escapesRoot } from "../remote-access-server";
import { applyLocalNetworkAccess, startRemoteAccessServer, startRemoteAccessServerGuarded, resetRemoteAccessStartState } from "../remote-access-server";
import { win32 } from "node:path";
import { hasPtyAccessToken } from "../pty-server-access";
import { _resetAgentRequestsForTests, createAgentRequest, recordHeldAgentRequests } from "../agent-requests";
import { CLIENT_GONE_GRACE_MS, forgetRendererClient, hasRendererClient, recordRendererHeartbeat, resetRendererWatchdog, startRendererWatchdog } from "../renderer-watchdog";

describe("local network access switch", () => {
	const options = { rpcHandler: async () => ({}), getPtyPort: () => 0, registerBackpressureProbe: () => () => {} };

	async function withServes(run: (calls: string[]) => Promise<void>): Promise<void> {
		const originalServe = Bun.serve;
		const calls: string[] = [];
		(Bun as any).serve = ({ hostname, port }: { hostname: string; port: number }) => {
			calls.push(`listen ${hostname}:${port}`);
			return { port: port || 45001, stop: async (closeConnections: boolean) => { calls.push(`stop ${closeConnections}`); } };
		};
		try {
			await run(calls);
		} finally {
			Bun.serve = originalServe;
			delete mockSettings.localNetworkAccess;
			resetRemoteAccessStartState();
		}
	}

	it("turning it off cuts every connection and listens on loopback only", async () => {
		await withServes(async (calls) => {
			await startRemoteAccessServerGuarded(options);
			mockSettings.localNetworkAccess = false;
			expect(await applyLocalNetworkAccess()).toMatchObject({ running: true, port: 45001, localNetwork: "off" });

			expect(calls).toEqual(["listen 0.0.0.0:0", "stop true", "listen 127.0.0.1:45001"]);
			expect(new URL(await getAccessUrl()).hostname).toBe("localhost");
		});
	});

	it("binds loopback from launch while off, and leaves `dev3 remote` to its own flags", async () => {
		await withServes(async (calls) => {
			mockSettings.localNetworkAccess = false;
			await startRemoteAccessServerGuarded(options);
			resetRemoteAccessStartState();
			await startRemoteAccessServer(options);

			expect(calls).toEqual(["listen 127.0.0.1:0", "listen 0.0.0.0:0"]);
		});
	});
});

describe("PTY proxy upstream hop", () => {
	it("dials the loopback PTY server with its access token and the viewer's watermark", async () => {
		const originalServe = Bun.serve;
		const OriginalWebSocket = globalThis.WebSocket;
		let handlers: any;
		let dialed = "";
		class RecordingSocket extends EventTarget {
			constructor(url: string) { super(); dialed = url; }
		}
		try {
			(Bun as any).serve = (options: any) => {
				handlers = options.websocket;
				return { port: 12345 };
			};
			globalThis.WebSocket = RecordingSocket as any;
			await startRemoteAccessServer({
				rpcHandler: async () => ({}), getPtyPort: () => 12346,
				registerBackpressureProbe: () => () => {},
			});
			// The browser controls `session`; it must not be able to append parameters of its own.
			handlers.open({ data: { type: "pty", sessionId: "task-1&token=forged", sinceSeq: 7 }, close: vi.fn() });

			const url = new URL(dialed);
			expect(url.host).toBe("127.0.0.1:12346");
			expect(url.searchParams.get("session")).toBe("task-1&token=forged");
			expect(url.searchParams.get("since")).toBe("7");
			expect(hasPtyAccessToken(url)).toBe(true);
		} finally {
			Bun.serve = originalServe;
			globalThis.WebSocket = OriginalWebSocket;
			resetRemoteAccessStartState();
		}
	});
});

describe("a remote page's heartbeat client", () => {
	const beat = (clientId: string) => ({ clientId, sinceLastBeatMs: 2_000, visible: true, hiddenSinceLastBeat: false, terminals: 0, frameErrorPanes: 0 });
	const request = (id: number, method: string, params: unknown) => JSON.stringify({ type: "request", id, method, params });
	const socket = () => ({ data: { type: "rpc" }, send: vi.fn(() => 1), getBufferedAmount: () => 0 });

	/** Serves with the app's own heartbeat handlers, minus the watchdog sweep that only the desktop runs. */
	async function serveWithHeartbeats(): Promise<any> {
		let handlers: any;
		(Bun as any).serve = (options: any) => {
			handlers = options.websocket;
			return { port: 12345 };
		};
		await startRemoteAccessServer({
			rpcHandler: async (method: string, params: any) => {
				if (method === "rendererHeartbeat") {
					recordRendererHeartbeat(params);
					recordHeldAgentRequests(params.clientId, params.heldRequestIds);
				}
				if (method === "rendererHeartbeatStop") forgetRendererClient(params.clientId);
				return {};
			},
			getPtyPort: () => 12346,
			registerBackpressureProbe: () => () => {},
		});
		return handlers;
	}

	it("does not let a socket that drops for 4 s start an overdue launch nobody saw, and starts it soon after the page is gone for good", async () => {
		const originalServe = Bun.serve;
		resetRendererWatchdog();
		_resetAgentRequestsForTests();
		try {
			const handlers = await serveWithHeartbeats();
			vi.useFakeTimers();
			startRendererWatchdog({ now: () => Date.now(), setInterval: () => 0, clearInterval: () => {} });
			const { requestId, decision } = createAgentRequest("launch", "task-1", "proj-1", { autoApproveAfterMs: 60_000 });
			let started = false;
			void decision.then(() => { started = true; });
			const connect = async () => {
				const page = socket();
				handlers.open(page);
				handlers.message(page, request(1, "rendererHeartbeat", { ...beat("page"), heldRequestIds: [requestId] }));
				await vi.advanceTimersByTimeAsync(0);
				return page;
			};
			const stay = async (page: ReturnType<typeof socket>, ms: number) => {
				for (let t = 0; t < ms; t += 2_000) {
					handlers.message(page, request(1, "rendererHeartbeat", { ...beat("page"), heldRequestIds: [requestId] }));
					await vi.advanceTimersByTimeAsync(2_000);
				}
			};

			const first = await connect();
			await stay(first, 90_000);
			handlers.close(first);
			await vi.advanceTimersByTimeAsync(4_000);
			const second = await connect();
			await stay(second, 60_000);
			expect(started).toBe(false);

			handlers.close(second);
			await vi.advanceTimersByTimeAsync(CLIENT_GONE_GRACE_MS + 2_000);
			expect(started).toBe(true);
		} finally {
			vi.useRealTimers();
			Bun.serve = originalServe;
			resetRemoteAccessStartState();
			resetRendererWatchdog();
			_resetAgentRequestsForTests();
		}
	});

	it("keeps a client that a replacement socket reports too, when the old socket closes late", async () => {
		const originalServe = Bun.serve;
		resetRendererWatchdog();
		let now = 0;
		startRendererWatchdog({ now: () => now, setInterval: () => 0, clearInterval: () => {} });
		try {
			const handlers = await serveWithHeartbeats();
			const before = socket();
			const after = socket();
			handlers.open(before);
			handlers.message(before, request(1, "rendererHeartbeat", beat("same-page")));
			await vi.waitFor(() => expect(hasRendererClient()).toBe(true));
			handlers.open(after);
			handlers.message(after, request(2, "rendererHeartbeat", beat("same-page")));
			await vi.waitFor(() => expect((after.data as any).heartbeatClientIds?.has("same-page")).toBe(true));

			handlers.close(before);
			await Promise.resolve();
			now += CLIENT_GONE_GRACE_MS;
			expect(hasRendererClient()).toBe(true);
			handlers.close(after);
			await Promise.resolve();
			now += CLIENT_GONE_GRACE_MS;
			await vi.waitFor(() => expect(hasRendererClient()).toBe(false));
		} finally {
			Bun.serve = originalServe;
			resetRemoteAccessStartState();
			resetRendererWatchdog();
		}
	});
});

// Exercises the REAL boundary check the server uses, not a copy of it.
function resolveSafePath(staticRoot: string, pathname: string): string | null {
	const filePath = resolve(staticRoot, "." + pathname);
	return escapesRoot(staticRoot, filePath) ? null : filePath;
}

describe("serveStatic path traversal protection", () => {
	it("rejects basic path traversal (..)", () => {
		const result = resolveSafePath(testStaticRoot, "/../../../etc/passwd");
		expect(result).toBeNull();
	});

	it("rejects encoded path traversal", () => {
		// resolve() handles %2e%2e → .. decoding at OS level
		const result = resolveSafePath(testStaticRoot, "/..%2f..%2fetc/passwd");
		// resolve normalizes this, but the startsWith check catches it
		if (result !== null) {
			expect(result.startsWith(testStaticRoot + "/")).toBe(true);
		}
	});

	it("still rejects an escape spelled with backslashes", () => {
		expect(escapesRoot("D:\\app\\views", "D:\\app\\secrets.txt", win32)).toBe(true);
		expect(escapesRoot("D:\\app\\views", "C:\\Windows\\system32", win32)).toBe(true);
	});

	it("does not treat a sibling directory with the same prefix as inside the root", () => {
		expect(escapesRoot(testStaticRoot, `${testStaticRoot}-evil/passwd`)).toBe(true);
	});
});

// ================================================================
// serveStatic — real function (materialized body, decision 113)
// ================================================================

import { serveStatic } from "../remote-access-server";

describe("serveStatic (real function)", () => {
	it("returns null for a path escaping the static root", async () => {
		const resp = await serveStatic("/../../../etc/passwd", testStaticRoot);
		expect(resp).toBeNull();
	});
});

// ================================================================
// Theme bootstrap injection
// ================================================================
// The auth endpoints (/auth/exchange, /auth/refresh, cookies, Origin checks)
// are tested against the REAL jwt module in remote-access-auth.test.ts.

// ================================================================
// MIME type serving
// ================================================================

// ================================================================
// DEV3_REMOTE_PORT parsing (resolveListenPort)
// ================================================================

import { getAccessUrl, generateQrDataUrl } from "../remote-access-server";

describe("getAccessUrl host override", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	// The static code is a PERMANENT credential. In a URL it would land in browser
	// history, the address bar and every proxy log on the way; it is typed on the
	// sign-in screen instead, so the URL keeps carrying the one-time QR token.
	it("never puts the static access code in the URL", async () => {
		vi.stubEnv("DEV3_REMOTE_STATIC_CODE", "sesame");
		const url = await getAccessUrl("127.0.0.1");
		expect(url).not.toContain("sesame");
		expect(url).toContain("?token=test-token");
	});

	it("never puts the static access code in the QR image either", async () => {
		vi.stubEnv("DEV3_REMOTE_STATIC_CODE", "sesame");
		await generateQrDataUrl("127.0.0.1");
		const { default: QRCode } = await import("qrcode");
		const calls = vi.mocked(QRCode.toDataURL).mock.calls;
		expect(String(calls[calls.length - 1]?.[0])).not.toContain("sesame");
	});
});

import { closeUpstreamSocket } from "../remote-access-server";

describe("closeUpstreamSocket (F5)", () => {
	function fakeWs(readyState: number) {
		return { readyState, close: vi.fn() };
	}

	it("closes an upstream still in CONNECTING (the leak fix)", () => {
		const ws = fakeWs(WebSocket.CONNECTING); // 0
		closeUpstreamSocket(ws);
		expect(ws.close).toHaveBeenCalledOnce();
	});
});


// ================================================================
// DEV3_REMOTE_HOST (listen address)
// ================================================================

import { resolveListenHost } from "../remote-listen-host";

describe("resolveListenHost", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("falls back to loopback, never every interface, on a value it cannot bind", () => {
		vi.stubEnv("DEV3_REMOTE_HOST", "::1");
		expect(resolveListenHost()).toBe("127.0.0.1");
		vi.stubEnv("DEV3_REMOTE_HOST", "192.168.1.5");
		expect(resolveListenHost()).toBe("127.0.0.1");
	});
});

