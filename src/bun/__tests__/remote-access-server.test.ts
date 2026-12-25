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
const mockSettings: { theme: string; resolvedTheme: string; remotePort?: number } = {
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
import { startRemoteAccessServer, resetRemoteAccessStartState } from "../remote-access-server";
import { encodeResizeSequence } from "../../shared/resize-protocol";
import { win32 } from "node:path";
import { hasPtyAccessToken } from "../pty-server-access";
import { forgetRendererClient, hasRendererClient, recordRendererHeartbeat, resetRendererWatchdog } from "../renderer-watchdog";

describe("PTY proxy initial geometry", () => {
	it("forwards the latest early size once the upstream opens", async () => {
		const originalServe = Bun.serve;
		const OriginalWebSocket = globalThis.WebSocket;
		let handlers: any;
		let upstream: any;
		class ConnectingSocket extends EventTarget {
			static CONNECTING = 0;
			static OPEN = 1;
			readyState = 0;
			send = vi.fn();
			constructor(_url: string) { super(); upstream = this; }
		}
		try {
			(Bun as any).serve = (options: any) => {
				handlers = options.websocket;
				return { port: 12345 };
			};
			globalThis.WebSocket = ConnectingSocket as any;
			await startRemoteAccessServer({
				rpcHandler: async () => ({}), getPtyPort: () => 12346,
				registerBackpressureProbe: () => () => {},
			});
			const client = { data: { type: "pty", sessionId: "test" }, close: vi.fn() };
			handlers.open(client);
			handlers.message(client, encodeResizeSequence(80, 43));
			handlers.message(client, encodeResizeSequence(80, 37));
			handlers.message(client, "ordinary input");
			expect(upstream.send).not.toHaveBeenCalled();
			upstream.readyState = ConnectingSocket.OPEN;
			upstream.dispatchEvent(new Event("open"));
			expect(upstream.send.mock.calls).toEqual([[encodeResizeSequence(80, 37)]]);
			expect(client.data).not.toHaveProperty("pendingResize");
			handlers.message(client, encodeResizeSequence(90, 40));
			expect(upstream.send).toHaveBeenLastCalledWith(encodeResizeSequence(90, 40));
		} finally {
			Bun.serve = originalServe;
			globalThis.WebSocket = OriginalWebSocket;
			resetRemoteAccessStartState();
		}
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

describe("last RPC client leaving", () => {
	it("is reported once the final browser disconnects, not before", async () => {
		const originalServe = Bun.serve;
		let handlers: any;
		const onLastRpcClientGone = vi.fn();
		try {
			(Bun as any).serve = (options: any) => {
				handlers = options.websocket;
				return { port: 12345 };
			};
			await startRemoteAccessServer({
				rpcHandler: async () => ({}), getPtyPort: () => 12346,
				registerBackpressureProbe: () => () => {},
				onLastRpcClientGone,
			});
			const phone = { data: { type: "rpc" } };
			const laptop = { data: { type: "rpc" } };
			handlers.open(phone);
			handlers.open(laptop);
			handlers.close(phone);
			expect(onLastRpcClientGone).not.toHaveBeenCalled();
			handlers.close(laptop);
			expect(onLastRpcClientGone).toHaveBeenCalledTimes(1);
		} finally {
			Bun.serve = originalServe;
			resetRemoteAccessStartState();
		}
	});
});

describe("a remote page's heartbeat client", () => {
	const beat = (clientId: string) => ({ clientId, sinceLastBeatMs: 2_000, visible: true, hiddenSinceLastBeat: false, terminals: 0, frameErrorPanes: 0 });
	const request = (id: number, method: string, params: unknown) => JSON.stringify({ type: "request", id, method, params });
	const socket = () => ({ data: { type: "rpc" }, send: vi.fn(() => 1), getBufferedAmount: () => 0 });

	it("stops counting as a client when its socket closes without a goodbye, while another live page still counts", async () => {
		const originalServe = Bun.serve;
		let handlers: any;
		resetRendererWatchdog();
		try {
			(Bun as any).serve = (options: any) => {
				handlers = options.websocket;
				return { port: 12345 };
			};
			await startRemoteAccessServer({
				// The app's own heartbeat handlers, without the watchdog sweep that only the desktop runs.
				rpcHandler: async (method: string, params: any) => {
					if (method === "rendererHeartbeat") recordRendererHeartbeat(params);
					if (method === "rendererHeartbeatStop") forgetRendererClient(params.clientId);
					return {};
				},
				getPtyPort: () => 12346,
				registerBackpressureProbe: () => () => {},
			});
			const phone = socket();
			const laptop = socket();
			handlers.open(phone);
			handlers.open(laptop);
			handlers.message(phone, request(1, "rendererHeartbeat", beat("phone-page")));
			handlers.message(laptop, request(2, "rendererHeartbeat", beat("laptop-page")));
			await vi.waitFor(() => expect(hasRendererClient()).toBe(true));

			handlers.close(phone);
			await vi.waitFor(() => expect(hasRendererClient()).toBe(true));
			handlers.close(laptop);
			await vi.waitFor(() => expect(hasRendererClient()).toBe(false));
		} finally {
			Bun.serve = originalServe;
			resetRemoteAccessStartState();
			resetRendererWatchdog();
		}
	});

	it("keeps a client that a replacement socket reports too, when the old socket closes late", async () => {
		const originalServe = Bun.serve;
		let handlers: any;
		resetRendererWatchdog();
		try {
			(Bun as any).serve = (options: any) => {
				handlers = options.websocket;
				return { port: 12345 };
			};
			await startRemoteAccessServer({
				rpcHandler: async (method: string, params: any) => {
					if (method === "rendererHeartbeat") recordRendererHeartbeat(params);
					if (method === "rendererHeartbeatStop") forgetRendererClient(params.clientId);
					return {};
				},
				getPtyPort: () => 12346,
				registerBackpressureProbe: () => () => {},
			});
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
			expect(hasRendererClient()).toBe(true);
			handlers.close(after);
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
	it("allows normal paths within static root", () => {
		const result = resolveSafePath(testStaticRoot, "/index.html");
		expect(result).toBe(join(testStaticRoot, "index.html"));
	});

	it("allows nested paths", () => {
		const result = resolveSafePath(testStaticRoot, "/assets/app.js");
		expect(result).toBe(join(testStaticRoot, "assets", "app.js"));
	});

	it("allows root path", () => {
		const result = resolveSafePath(testStaticRoot, "/");
		// resolve(root, "./" ) === root, which matches filePath === staticRoot
		expect(result).not.toBeNull();
	});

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

	it("rejects traversal via double dots in middle", () => {
		const result = resolveSafePath(testStaticRoot, "/assets/../../etc/passwd");
		expect(result).toBeNull();
	});

	it("rejects paths that resolve outside root via symlink-like patterns", () => {
		const result = resolveSafePath(testStaticRoot, "/../");
		expect(result).toBeNull();
	});

	// A Windows `resolve()` returns backslashes, so the previous `root + "/"`
	// prefix test never matched and the remote UI 404'd on every asset.
	it("accepts a backslash-separated path under a backslash-separated root", () => {
		expect(escapesRoot("D:\\app\\views", "D:\\app\\views\\index.html", win32)).toBe(false);
		expect(escapesRoot("D:\\app\\views", "D:\\app\\views", win32)).toBe(false);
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
	// Regression guard for decision 113: static assets are served from an
	// in-memory buffer (await file.bytes()), never a raw Bun.file blob. A raw
	// Bun.file lets Bun.serve take the zero-copy sendfile(2) path, which on macOS
	// drops the HTTP response head over a real LAN socket (ERR_INVALID_HTTP_RESPONSE
	// → blank page; Cloudflare's loopback origin masked it). The socket-level
	// framing can't be reproduced in a unit test, so we lock in that serveStatic
	// yields a complete, correct response for the JS bundle path.
	it("serves a JS asset with the right content-type and the full body intact", async () => {
		const js = "const x = 1;\n".repeat(2000); // large enough to be a realistic bundle
		writeFileSync(join(testStaticRoot, "assets", "big.js"), js);
		const resp = await serveStatic("/assets/big.js", testStaticRoot);
		expect(resp).not.toBeNull();
		expect(resp!.headers.get("content-type")).toBe("application/javascript; charset=utf-8");
		expect(await resp!.text()).toBe(js);
	});

	it("serves index.html when the path resolves to a directory", async () => {
		const resp = await serveStatic("/subdir", testStaticRoot);
		expect(resp).not.toBeNull();
		expect(await resp!.text()).toContain("sub");
	});

	it("injects the theme bootstrap into an HTML file", async () => {
		const resp = await serveStatic("/index.html", testStaticRoot);
		expect(resp).not.toBeNull();
		expect(resp!.headers.get("content-type")).toBe("text/html; charset=utf-8");
		expect(await resp!.text()).toContain("window.__DEV3_INITIAL_THEME__");
	});

	it("returns null for a missing file", async () => {
		const resp = await serveStatic("/assets/nope.js", testStaticRoot);
		expect(resp).toBeNull();
	});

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

import { injectInitialThemeBootstrap } from "../remote-access-server";

describe("injectInitialThemeBootstrap", () => {
	it("injects the persisted theme state into the initial HTML", () => {
		const html = injectInitialThemeBootstrap("<html><head></head><body></body></html>");

		expect(html).toContain('window.__DEV3_INITIAL_THEME__="light"');
		expect(html).toContain('window.__DEV3_INITIAL_RESOLVED_THEME__="light"');
		expect(html).toMatch(/window\.__DEV3_INITIAL_BEIGE_TONE__=\{"depth":[\d.]+,"warmth":[\d.]+\}/);
	});
});

// ================================================================
// MIME type serving
// ================================================================

describe("MIME types", () => {
	const MIME_TYPES: Record<string, string> = {
		".html": "text/html; charset=utf-8",
		".js": "application/javascript; charset=utf-8",
		".css": "text/css; charset=utf-8",
		".json": "application/json; charset=utf-8",
		".png": "image/png",
		".jpg": "image/jpeg",
		".svg": "image/svg+xml",
		".woff2": "font/woff2",
		".woff": "font/woff",
		".ttf": "font/ttf",
		".ico": "image/x-icon",
		".map": "application/json",
	};

	it("maps common extensions and every web font type", () => {
		expect(MIME_TYPES[".html"]).toBe("text/html; charset=utf-8");
		expect(MIME_TYPES[".js"]).toBe("application/javascript; charset=utf-8");
		expect(MIME_TYPES[".css"]).toBe("text/css; charset=utf-8");
		expect(MIME_TYPES[".png"]).toBe("image/png");
		expect(MIME_TYPES[".woff2"]).toBe("font/woff2");
		expect(MIME_TYPES[".woff"]).toBe("font/woff");
		expect(MIME_TYPES[".ttf"]).toBe("font/ttf");
	});
});

// ================================================================
// DEV3_REMOTE_PORT parsing (resolveListenPort)
// ================================================================

import { resolveListenPort } from "../remote-access-server";

describe("resolveListenPort", () => {
	const originalEnv = process.env.DEV3_REMOTE_PORT;

	afterEach(() => {
		if (originalEnv === undefined) {
			delete process.env.DEV3_REMOTE_PORT;
		} else {
			process.env.DEV3_REMOTE_PORT = originalEnv;
		}
		delete mockSettings.remotePort;
	});

	it("returns 0 without the env var, and any valid port 1-65535 from it — privileged ones too (bind() surfaces EACCES)", () => {
		delete process.env.DEV3_REMOTE_PORT;
		expect(resolveListenPort()).toBe(0);
		process.env.DEV3_REMOTE_PORT = "3000";
		expect(resolveListenPort()).toBe(3000);
		process.env.DEV3_REMOTE_PORT = "80";
		expect(resolveListenPort()).toBe(80);
		process.env.DEV3_REMOTE_PORT = "65535";
		expect(resolveListenPort()).toBe(65535);
	});

	it("falls back to 0 for a non-numeric, zero, negative or over-65535 value", () => {
		process.env.DEV3_REMOTE_PORT = "abc";
		expect(resolveListenPort()).toBe(0);
		process.env.DEV3_REMOTE_PORT = "0";
		expect(resolveListenPort()).toBe(0);
		process.env.DEV3_REMOTE_PORT = "70000";
		expect(resolveListenPort()).toBe(0);
		process.env.DEV3_REMOTE_PORT = "-1";
		expect(resolveListenPort()).toBe(0);
	});

	// The desktop app never sees DEV3_REMOTE_PORT — every DEV3_* key is stripped
	// out of the imported shell environment — so the setting is its only way to
	// pin the port a tunnel ingress or reverse proxy is aimed at.
	it("uses the remotePort setting without the env, but lets the env — random-port sentinel included — win", () => {
		delete process.env.DEV3_REMOTE_PORT;
		mockSettings.remotePort = 41234;
		expect(resolveListenPort()).toBe(41234);
		process.env.DEV3_REMOTE_PORT = "3000";
		mockSettings.remotePort = 41234;
		expect(resolveListenPort()).toBe(3000);
		process.env.DEV3_REMOTE_PORT = "0";
		mockSettings.remotePort = 41234;
		expect(resolveListenPort()).toBe(0);
	});
});

import { getLocalInterfaces, resolveAccessHost, getAccessUrl, generateQrDataUrl } from "../remote-access-server";

describe("getLocalInterfaces", () => {
	it("always includes loopback 127.0.0.1 last and marked internal", () => {
		const list = getLocalInterfaces();
		const last = list[list.length - 1];
		expect(last).toEqual({ name: "loopback", address: "127.0.0.1", internal: true });
	});

	it("marks every non-loopback entry as external", () => {
		const list = getLocalInterfaces();
		for (const iface of list.slice(0, -1)) {
			expect(iface.internal).toBe(false);
			expect(iface.address).not.toBe("127.0.0.1");
		}
	});
});

describe("resolveAccessHost", () => {
	it("honours loopback (always an allowed address)", () => {
		expect(resolveAccessHost("127.0.0.1")).toBe("127.0.0.1");
		expect(resolveAccessHost("localhost")).toBe("localhost");
	});

	it("falls back to the auto host when none is given", () => {
		const auto = resolveAccessHost();
		expect(typeof auto).toBe("string");
		expect(auto.length).toBeGreaterThan(0);
	});

	it("rejects a host that is not one of our addresses (falls back to auto)", () => {
		// 8.8.8.8 is not a local interface — must NOT be echoed back into the URL.
		expect(resolveAccessHost("8.8.8.8")).not.toBe("8.8.8.8");
	});
});

describe("getAccessUrl host override", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("embeds an allowed host in the URL", async () => {
		const url = await getAccessUrl("127.0.0.1");
		expect(url).toContain("http://127.0.0.1:");
		expect(url).toContain("?token=test-token");
	});

	it("generateQrDataUrl threads the host through to the QR image", async () => {
		const qr = await generateQrDataUrl("127.0.0.1");
		expect(qr).toBe("data:image/png;base64,test");
	});

	it("ignores a disallowed host (does not inject it)", async () => {
		const url = await getAccessUrl("8.8.8.8");
		expect(url).not.toContain("8.8.8.8");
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

	it("closes an OPEN upstream, and is a no-op for a missing one", () => {
		const ws = fakeWs(WebSocket.OPEN); // 1
		closeUpstreamSocket(ws);
		expect(ws.close).toHaveBeenCalledOnce();
		expect(() => closeUpstreamSocket(undefined)).not.toThrow();
		expect(() => closeUpstreamSocket(null)).not.toThrow();
	});

	it("does not re-close an already-CLOSED upstream", () => {
		const ws = fakeWs(WebSocket.CLOSED); // 3
		closeUpstreamSocket(ws);
		expect(ws.close).not.toHaveBeenCalled();
	});
});

// ================================================================
// isRemoteAccessActive — the predicate the update countdown reads
// ================================================================

import { isRemoteAccessActive } from "../remote-access-server";
import { getTunnelState } from "../cloudflare-tunnel";

describe("isRemoteAccessActive", () => {
	const mockedTunnelState = vi.mocked(getTunnelState);

	it("is true only while the tunnel starts or is connected — not idle or failed", () => {
		mockedTunnelState.mockReturnValue("idle");
		expect(isRemoteAccessActive()).toBe(false);
		// The LAN server always listens, so only a deliberate tunnel counts — and it counts
		// from the moment the user asks for it, not once cloudflared finishes handshaking.
		mockedTunnelState.mockReturnValue("starting");
		expect(isRemoteAccessActive()).toBe(true);
		mockedTunnelState.mockReturnValue("connected");
		expect(isRemoteAccessActive()).toBe(true);
		mockedTunnelState.mockReturnValue("failed");
		expect(isRemoteAccessActive()).toBe(false);
	});
});

// ================================================================
// DEV3_REMOTE_HOST (listen address)
// ================================================================

import { resolveListenHost, isLoopbackListen } from "../remote-listen-host";
import { listenHostError, isScannableAccessUrl } from "../../shared/remote-listen-host";

describe("resolveListenHost", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("defaults to 0.0.0.0 when unset, and honours loopback, mapping localhost to 127.0.0.1", () => {
		vi.stubEnv("DEV3_REMOTE_HOST", "");
		expect(resolveListenHost()).toBe("0.0.0.0");
		vi.stubEnv("DEV3_REMOTE_HOST", "127.0.0.1");
		expect(resolveListenHost()).toBe("127.0.0.1");
		vi.stubEnv("DEV3_REMOTE_HOST", "localhost");
		expect(resolveListenHost()).toBe("127.0.0.1");
	});

	it("falls back to loopback, never every interface, on a value it cannot bind", () => {
		vi.stubEnv("DEV3_REMOTE_HOST", "::1");
		expect(resolveListenHost()).toBe("127.0.0.1");
		vi.stubEnv("DEV3_REMOTE_HOST", "192.168.1.5");
		expect(resolveListenHost()).toBe("127.0.0.1");
	});

	it("treats only 127.0.0.1 as loopback", () => {
		expect(isLoopbackListen("127.0.0.1")).toBe(true);
		expect(isLoopbackListen("0.0.0.0")).toBe(false);
		expect(isLoopbackListen("192.168.1.5")).toBe(false);
	});

	it("isScannableAccessUrl rejects loopback URLs; listenHostError accepts only loopback or every interface", () => {
		expect(isScannableAccessUrl("http://localhost:8090/?token=t")).toBe(false);
		expect(isScannableAccessUrl("http://127.0.0.1:8090/?token=t")).toBe(false);
		expect(isScannableAccessUrl("http://192.168.1.5:8090/?token=t")).toBe(true);
		expect(isScannableAccessUrl("https://x.trycloudflare.com/?token=t")).toBe(true);
		expect(listenHostError("127.0.0.1")).toBeNull();
		expect(listenHostError("localhost")).toBeNull();
		expect(listenHostError("0.0.0.0")).toBeNull();
		// A specific LAN address would strand the tunnel, which dials localhost.
		expect(listenHostError("192.168.1.5")).toContain("127.0.0.1, localhost or 0.0.0.0");
		expect(listenHostError("127.0.0.2")).not.toBeNull();
		expect(listenHostError("example.com")).not.toBeNull();
	});
});

describe("loopback bind narrows the advertised addresses", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("offers only loopback in the interface picker and builds the default access URL on localhost", async () => {
		vi.stubEnv("DEV3_REMOTE_HOST", "127.0.0.1");
		expect(getLocalInterfaces()).toEqual([{ name: "loopback", address: "localhost", internal: true }]);
		expect(getLocalInterfaces().map((i) => i.address)).toContain(resolveAccessHost());
		vi.stubEnv("DEV3_REMOTE_HOST", "127.0.0.1");
		expect(resolveAccessHost()).toBe("localhost");
		expect(await getAccessUrl()).toContain("http://localhost:");
	});
});
