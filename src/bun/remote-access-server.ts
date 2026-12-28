/**
 * Remote Access Server.
 *
 * A single HTTP + WebSocket server on 0.0.0.0:random that serves the full UI
 * to any browser on the local network (loopback only when the desktop switch or
 * `--host` says so). Replaces the previous browser-rpc-server.
 *
 * Features:
 *   - Static file serving (built Vite assets from dist/)
 *   - RPC WebSocket at /rpc (same JSON wire protocol as Electrobun IPC)
 *   - PTY WebSocket proxy at /pty?session=xxx
 *   - QR token → HttpOnly session cookie auth (see the Auth section below)
 *   - QR code generation for easy mobile access
 */

import { RpcOutbox } from "./rpc-outbox";
import { RPC_GZIP_PARAM } from "../shared/remote-rpc-wire";
import { existsSync, statSync, readFileSync } from "node:fs";
import { isAbsolute, join, extname, relative, resolve } from "node:path";
import { networkInterfaces } from "node:os";
import { MAX_UPLOAD_BYTES, UPLOAD_ROUTE } from "../shared/uploads";
import QRCode from "qrcode";
import type { RemoteAccessStartFailure, RemoteAccessStatus, RemoteNetInterface } from "../shared/types";
import { NATIVE_STREAM_SINCE_PARAM, parseSinceParam, ptyUrlWithSince } from "../shared/native-terminal-stream";
import { remoteStaticCodeError } from "../shared/remote-static-code";
import { encodeResizeSequence, isResizeSequence, parseResizeSequence } from "../shared/resize-protocol";
import { authAttemptRetryAfterS, recordAuthFailure, clearAuthFailures } from "./remote-auth-rate-limit";
import { PATHS } from "./electrobun-platform";
import { createLogger } from "./logger";
import { isCustomTunnelProviderActive } from "./tunnel-provider";
import { initSecret, createQrToken, createSessionToken, exchangeQrForSession, refreshSession, verifySessionToken, SESSION_TOKEN_TTL_S } from "./jwt";
import { getTunnelUrl, getTunnelState, tunnelManager } from "./cloudflare-tunnel";
import { loadSettingsSync } from "./settings";
import { getCurrentUiTheme } from "./theme-state";
import { clampBeigeTone, type BeigeTone } from "../shared/beige-palette";
import { telemetryBootstrapScript } from "./analytics-identity";
import { buildSignInLink } from "../shared/remote-sign-in-link";
import { isLoopbackListen, resolveDesktopListenHost, resolveListenHost } from "./remote-listen-host";
import { ptyWsUrl } from "./pty-server-access";
import { SHARED_MEDIA_ROUTE, serveSharedMedia } from "./shared-media-stream";
import { FILE_LINK_ROUTE, serveFileLink } from "./file-links";
import { isHashedAsset, serveHashedAsset } from "./hashed-assets";
import { runAsRemoteRpc } from "./rpc-origin";

const log = createLogger("remote-access");

// ── Auth ────────────────────────────────────────────────────────────
//
// The session credential is an HttpOnly cookie (decision 133, supersedes 086):
// POST /auth/exchange trades a one-time QR token (or the static access code) for
// a Set-Cookie; every gated surface — the RPC and PTY WebSocket upgrades,
// /auth/refresh, /health — authenticates by that cookie. The token never
// appears in URLs, so it stops leaking into proxy/tunnel logs, and HttpOnly
// keeps it unreadable to injected script. SameSite=Strict is safe because
// static assets are served unauthenticated (the HTML shell needs no cookie;
// every JS-initiated same-origin fetch/WS upgrade carries it). No Secure flag:
// LAN mode is plain http — same threat model as the URL-is-the-password QR.

export const SESSION_COOKIE_NAME = "dev3_session";

/** Parse a Cookie request header into a name → value record. */
export function parseCookies(header: string | null): Record<string, string> {
	const out: Record<string, string> = {};
	if (!header) return out;
	for (const part of header.split(";")) {
		const eq = part.indexOf("=");
		if (eq === -1) continue;
		const name = part.slice(0, eq).trim();
		if (!name) continue;
		out[name] = part.slice(eq + 1).trim();
	}
	return out;
}

/** Build the Set-Cookie value carrying a fresh session token (24h rolling). */
export function buildSessionCookie(token: string): string {
	return `${SESSION_COOKIE_NAME}=${token}; Max-Age=${SESSION_TOKEN_TTL_S}; Path=/; HttpOnly; SameSite=Strict`;
}

/** Build the Set-Cookie value that deletes the session cookie. */
export function buildClearSessionCookie(): string {
	return `${SESSION_COOKIE_NAME}=; Max-Age=0; Path=/; HttpOnly; SameSite=Strict`;
}

/**
 * Same-origin check for WebSocket upgrades (cross-site WebSocket hijacking)
 * and state-changing auth POSTs (CSRF). Browsers always attach an Origin
 * header to both; a missing Origin means a non-browser client (curl, tests) —
 * allowed, since cookie theft via a hostile page requires a browser, and a
 * non-browser attacker gains nothing over calling the API directly.
 */
export function checkOrigin(req: Request): boolean {
	const origin = req.headers.get("origin");
	if (!origin) return true;
	const host = req.headers.get("host");
	// A Host-rewriting tunnel proxy (ngrok-style BYO tunnels) sends
	// `Host: localhost:<port>` and carries the public hostname in
	// X-Forwarded-Host (first entry if proxies chain). That header is
	// client-controlled on a direct connection — an attacker setting both it
	// and Origin would make the check compare a value against itself — so it
	// is honored ONLY while a custom provider is configured; the default
	// posture stays Origin === Host (#1498 §3).
	const forwardedHost = isCustomTunnelProviderActive()
		? req.headers.get("x-forwarded-host")?.split(",")[0]?.trim() || null
		: null;
	if (!host && !forwardedHost) return false;
	try {
		const originHost = new URL(origin).host;
		return originHost === host || originHost === forwardedHost;
	} catch {
		return false;
	}
}

function extractSessionToken(req: Request): string | null {
	return parseCookies(req.headers.get("cookie"))[SESSION_COOKIE_NAME] ?? null;
}

async function isSessionAuthenticated(req: Request): Promise<boolean> {
	const token = extractSessionToken(req);
	if (!token) return false;
	return verifySessionToken(token);
}

interface AuthHandlerContext {
	clientIp?: string;
	ua?: string;
	/**
	 * Socket peer address, used as the throttle bucket for failed exchanges.
	 * Deliberately NOT `clientIp`, which is read from headers a direct caller
	 * controls and could rotate at will.
	 */
	rateLimitKey?: string;
	onQrConsumed?: () => void;
}

/**
 * POST /auth/exchange — trade a one-time QR token OR the static access code for
 * a session cookie. Both paths are live at once: a new device may scan a QR or
 * type the code, and neither disables the other. Exported for handler-level tests.
 */
export async function handleAuthExchange(req: Request, ctx: AuthHandlerContext = {}): Promise<Response> {
	const { clientIp, ua } = ctx;
	if (!checkOrigin(req)) {
		log.warn("Auth exchange: origin mismatch", { ip: clientIp, ua, origin: req.headers.get("origin") });
		return new Response("Forbidden", { status: 403 });
	}
	// Throttle before the credential is even read: a static code is long-lived
	// and multi-use by design, so an unthrottled endpoint makes it guessable.
	const throttleKey = ctx.rateLimitKey ?? "unknown";
	const retryAfterS = authAttemptRetryAfterS(throttleKey);
	if (retryAfterS !== null) {
		log.warn("Auth exchange: throttled", { ip: clientIp, ua, retryAfterS });
		return new Response("Too many attempts", { status: 429, headers: { "Retry-After": String(retryAfterS) } });
	}
	try {
		const body = await req.json() as { token?: string };
		if (!body.token) {
			log.warn("Auth exchange: missing token", { ip: clientIp, ua });
			return new Response("Missing token", { status: 400 });
		}
		// Static access code — permanent and multi-use by design: the owner sets
		// one long code and signs in with it from any browser, any number of
		// times. It never rotates and is never voided. A wrong code simply falls
		// through to the QR path below, so a configured code cannot shadow a
		// freshly scanned QR (and vice versa) — both credentials stay live.
		const staticCode = getStaticCode();
		if (staticCode && body.token === staticCode) {
			const sessionToken = await createSessionToken();
			clearAuthFailures(throttleKey);
			log.info("Auth exchange: static code accepted", { ip: clientIp, ua });
			ctx.onQrConsumed?.();
			return Response.json({ ok: true }, { headers: { "Set-Cookie": buildSessionCookie(sessionToken) } });
		}
		const sessionToken = await exchangeQrForSession(body.token);
		if (!sessionToken) {
			// Do NOT clear an existing cookie here: a consumed QR token replayed
			// from browser history must not kill a still-valid session — the
			// client falls back to /auth/refresh with that cookie.
			// A wrong static code lands here too, now that it falls through — so
			// this single branch is what feeds the throttle for BOTH credentials.
			recordAuthFailure(throttleKey);
			log.warn("Auth exchange: rejected (not the access code, not a live QR token)", { ip: clientIp, ua });
			return new Response("Invalid or expired token", { status: 401 });
		}
		clearAuthFailures(throttleKey);
		log.info("Auth exchange: success", { ip: clientIp, ua });
		ctx.onQrConsumed?.();
		return Response.json({ ok: true }, { headers: { "Set-Cookie": buildSessionCookie(sessionToken) } });
	} catch (err) {
		log.error("Auth exchange: error", { ip: clientIp, error: String(err) });
		return new Response("Bad request", { status: 400 });
	}
}

/**
 * POST /auth/refresh — roll the session cookie forward. Authenticates via the
 * cookie itself (no body). A 401 means the session is genuinely dead (expired,
 * tampered, or signed by a previous secret) — the client stops reconnecting
 * and shows the scan-QR screen. Exported for handler-level tests.
 */
export async function handleAuthRefresh(req: Request, ctx: AuthHandlerContext = {}): Promise<Response> {
	const { clientIp, ua } = ctx;
	if (!checkOrigin(req)) {
		log.warn("Auth refresh: origin mismatch", { ip: clientIp, ua, origin: req.headers.get("origin") });
		return new Response("Forbidden", { status: 403 });
	}
	const current = extractSessionToken(req);
	if (!current) {
		log.warn("Auth refresh: no session cookie", { ip: clientIp, ua });
		return new Response("Unauthorized", { status: 401 });
	}
	const newToken = await refreshSession(current);
	if (!newToken) {
		log.warn("Auth refresh: invalid/expired session cookie", { ip: clientIp, ua });
		return new Response("Invalid or expired session", {
			status: 401,
			headers: { "Set-Cookie": buildClearSessionCookie() },
		});
	}
	log.info("Auth refresh: success", { ip: clientIp });
	return Response.json({ ok: true }, { headers: { "Set-Cookie": buildSessionCookie(newToken) } });
}

/**
 * A request body as its chunks. Never `for await` over `req.body` itself: when all of it arrived between the first
 * touch and the loop, which a small file does, Bun 1.3.14 throws "undefined is not a function".
 */
async function* chunksOf(body: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
	const reader = body.getReader();
	try {
		for (let part = await reader.read(); !part.done; part = await reader.read()) yield part.value;
	} finally {
		await reader.cancel().catch(() => {});
	}
}

/**
 * POST /upload — one attached file, streamed to disk. Gated like `/rpc`: origin, then session cookie. A page cannot send
 * it over its socket, which closes on a message over 16 MB. Exported for handler-level tests.
 */
export async function handleUpload(req: Request, url: URL): Promise<Response> {
	if (!checkOrigin(req)) return Response.json({ error: "Forbidden" }, { status: 403 });
	if (!(await isSessionAuthenticated(req))) return Response.json({ error: "Unauthorized" }, { status: 401 });
	const projectId = url.searchParams.get("project");
	if (!projectId) return Response.json({ error: "project required" }, { status: 400 });
	const { saveUploadStream, UploadTooLargeError } = await import("./uploaded-files");
	try {
		if (Number(req.headers.get("content-length")) > MAX_UPLOAD_BYTES) throw new UploadTooLargeError();
		const saved = req.body && await saveUploadStream(projectId, chunksOf(req.body), {
			filename: url.searchParams.get("name") ?? undefined,
			mimeType: req.headers.get("content-type") ?? undefined,
		});
		return Response.json(saved ?? { path: null });
	} catch (err) {
		log.warn("Upload failed", { projectId: projectId.slice(0, 8), error: String(err) });
		return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: err instanceof UploadTooLargeError ? 413 : 500 });
	}
}

// ── Static file serving ─────────────────────────────────────────────

const MIME_TYPES: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "application/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".webmanifest": "application/manifest+json",
	".png": "image/png",
	".jpg": "image/jpeg",
	".svg": "image/svg+xml",
	".woff2": "font/woff2",
	".woff": "font/woff",
	".ttf": "font/ttf",
	".ico": "image/x-icon",
	".map": "application/json",
};

// Lazily resolved + cached. We cannot resolve at module-eval time because in
// headless mode `PATHS.VIEWS_FOLDER` reads `process.env.DEV3_VIEWS_DIR`, which
// `headless-entry` only sets after this module has already been imported.
// Resolving on first request lets the env settle first; once we hit a real
// directory we cache it forever.
let cachedStaticRoot: string | null = null;

function resolveStaticRoot(): string {
	// Two valid layouts:
	//   Electrobun bundle:  PATHS.VIEWS_FOLDER/mainview/index.html
	//   Flat Vite output:   PATHS.VIEWS_FOLDER/index.html (e.g. headless dist/)
	// Plus a dev fallback resolved relative to this source file.
	const viewsFolder = PATHS.VIEWS_FOLDER || "";
	const candidates: string[] = [];
	if (viewsFolder) {
		candidates.push(resolve(viewsFolder, "mainview"));
		candidates.push(viewsFolder);
	}
	// Dev: bun run src/cli/main.ts remote → resolve from src/bun/ → repo's dist/
	candidates.push(resolve(import.meta.dir, "..", "..", "dist"));

	for (const candidate of candidates) {
		if (existsSync(join(candidate, "index.html"))) return candidate;
	}

	log.warn("No static assets found yet", { candidates });
	return candidates[candidates.length - 1]; // returned for the 404, not cached
}

function getStaticRoot(): string {
	if (cachedStaticRoot && existsSync(join(cachedStaticRoot, "index.html"))) {
		return cachedStaticRoot;
	}
	const root = resolveStaticRoot();
	if (existsSync(join(root, "index.html"))) {
		if (cachedStaticRoot !== root) {
			log.info("Static root for remote access", { staticRoot: root });
			cachedStaticRoot = root;
		}
	}
	return root;
}

/**
 * True when `candidate` is neither the root itself nor anything beneath it.
 *
 * `path` is injectable so a POSIX test run can exercise the win32 rules; at
 * runtime it is the platform's own implementation.
 */
export function escapesRoot(
	root: string,
	candidate: string,
	path: { relative: (from: string, to: string) => string; isAbsolute: (p: string) => boolean } = { relative, isAbsolute },
): boolean {
	const rel = path.relative(root, candidate);
	return rel !== "" && (rel.startsWith("..") || path.isAbsolute(rel));
}

/**
 * Exported for testing. `staticRootOverride` lets tests point at a temp dir
 * without going through the lazily-resolved bundle path.
 */
export async function serveStatic(pathname: string, staticRootOverride?: string, acceptEncoding: string | null = null): Promise<Response | null> {
	const staticRoot = staticRootOverride ?? getStaticRoot();
	let filePath = resolve(staticRoot, "." + pathname);

	// Reject any path that escapes the static root (path traversal). Compared via
	// `relative()` rather than a string prefix: `resolve()` returns backslashes on
	// Windows, so a `staticRoot + "/"` prefix never matched and every file 404'd.
	if (escapesRoot(staticRoot, filePath)) return null;

	// If path doesn't exist, try as directory with index.html
	if (!existsSync(filePath)) {
		const withIndex = join(filePath, "index.html");
		if (existsSync(withIndex)) filePath = withIndex;
		else return null;
	}

	// If it's a directory, serve index.html
	try {
		if (statSync(filePath).isDirectory()) {
			filePath = join(filePath, "index.html");
			if (!existsSync(filePath)) return null;
		}
	} catch {
		return null;
	}

	// Re-check after directory resolution
	if (escapesRoot(staticRoot, filePath)) return null;

	const ext = extname(filePath).toLowerCase();
	const contentType = MIME_TYPES[ext] || "application/octet-stream";
	const file = Bun.file(filePath);

	if (contentType.startsWith("text/html")) {
		const html = await file.text();
		return new Response(injectInitialThemeBootstrap(html), {
			headers: {
				"Content-Type": contentType,
				"Cache-Control": "no-cache, no-store, must-revalidate",
			},
		});
	}

	if (isHashedAsset(pathname)) return serveHashedAsset(filePath, ext, contentType, acceptEncoding);

	// Materialize the file into memory instead of handing Bun.serve a raw
	// `Bun.file` blob. When the body is a Bun.file, Bun serves large files via
	// the zero-copy sendfile(2) fast-path — and on macOS that path drops the
	// HTTP response status line + headers when the socket is a real network
	// interface (LAN), so the client receives a header-less body and rejects it
	// with ERR_INVALID_HTTP_RESPONSE. Loopback (127.0.0.1 / localhost — the path
	// the Cloudflare tunnel origin uses) is unaffected, which is exactly why the
	// blank-page bug only reproduced over direct LAN access and vanished behind
	// Cloudflare. Reading the bytes up front bypasses sendfile entirely.
	// See decisions/2026/07/07/remote-static-sendfile-lan-headerless.md. readFileSync
	// returns an in-memory Buffer — a body Bun.serve never routes through
	// sendfile, unlike a Bun.file blob backed by an fd.
	const body = readFileSync(filePath);
	return new Response(body, {
		headers: {
			"Content-Type": contentType,
			"Cache-Control": "no-cache, no-store, must-revalidate",
		},
	});
}

function getInitialThemeBootstrap(): {
	preference: "dark" | "light" | "beige" | "system";
	resolved: "dark" | "light";
	beigeTone: BeigeTone;
} {
	const settings = loadSettingsSync();
	const resolved = settings.resolvedTheme ?? getCurrentUiTheme();
	const preference = settings.theme ?? resolved;
	return { preference, resolved, beigeTone: clampBeigeTone({ depth: settings.beigeDepth, warmth: settings.beigeWarmth }) };
}

export function injectInitialThemeBootstrap(html: string): string {
	const { preference, resolved, beigeTone } = getInitialThemeBootstrap();
	// The telemetry verdict and distinct id have to be on the page before posthog-js
	// initializes, which happens at module import — an RPC round trip would be too
	// late. Same script the desktop window gets as a webview preload, so both are
	// one person, and an opted-out install serves no id to this browser at all.
	const script =
		`<script>window.__DEV3_INITIAL_THEME__=${JSON.stringify(preference)};` +
		`window.__DEV3_INITIAL_RESOLVED_THEME__=${JSON.stringify(resolved)};` +
		`window.__DEV3_INITIAL_BEIGE_TONE__=${JSON.stringify(beigeTone)};` +
		telemetryBootstrapScript() +
		`</script>`;

	return html.includes("</head>")
		? html.replace("</head>", `${script}</head>`)
		: `${script}${html}`;
}

// ── PTY proxy ───────────────────────────────────────────────────────

let ptyPortGetter: (() => number) | null = null;
let backpressureProbeRegistrar: StartOptions["registerBackpressureProbe"] | null = null;

/**
 * The close the browser gets when the PTY server's socket closes. The terminal
 * reads 1000 as "the session ended", so the upstream's code has to survive this
 * hop. A code a server may not send (1005, 1006, 1015) becomes a retryable 4003.
 */
export function downstreamPtyClose(code: number, reason: string): { code: number; reason: string } {
	if (code === 1000 || (code >= 3000 && code <= 4999)) return { code, reason };
	return { code: 4003, reason: `PTY upstream closed (${code})` };
}

/**
 * Proxy a WebSocket connection to the internal PTY server.
 * Browser connects to us at /pty?session=xxx, we forward to the loopback PTY server.
 */
function proxyToPty(clientWs: any, sessionId: string, sinceSeq: number | null): void {
	const ptyPort = ptyPortGetter?.() ?? 0;
	if (!ptyPort) {
		clientWs.close(4002, "PTY server not available");
		return;
	}

	// `since` is the native viewer's resume watermark; it has to survive this hop
	// or every browser reconnect would rebuild the whole screen. Absent for tmux.
	// The browser was authenticated by its cookie; this hop adds the PTY token itself.
	const upstream = new WebSocket(ptyUrlWithSince(ptyWsUrl(ptyPort, sessionId), sinceSeq));

	// This socket is the only one in the chain that faces the tunnel, so it is the
	// only one whose backlog means anything. The PTY server widens its batch
	// window from this number instead of blasting into a full buffer.
	const unregisterProbe = backpressureProbeRegistrar?.(sessionId, () =>
		typeof clientWs?.getBufferedAmount === "function" ? clientWs.getBufferedAmount() : 0,
	);

	upstream.addEventListener("open", () => {
		log.info("PTY proxy upstream connected", { session: sessionId.slice(0, 8) });
		const data = clientWs.data as WsData;
		if (data.pendingResize !== undefined) {
			upstream.send(data.pendingResize);
			delete data.pendingResize;
		}
	});

	upstream.addEventListener("message", (event) => {
		try {
			if (typeof event.data === "string") {
				clientWs.sendText(event.data);
			} else {
				clientWs.send(event.data);
			}
		} catch {
			// Client disconnected
		}
	});

	upstream.addEventListener("close", (event) => {
		const { code, reason } = downstreamPtyClose(event.code, event.reason);
		try { clientWs.close(code, reason); } catch { /* already closed */ }
	});

	upstream.addEventListener("error", () => {
		try { clientWs.close(4003, "PTY upstream error"); } catch { /* ignore */ }
	});

	// Store upstream ref on the client WS for bidirectional forwarding
	(clientWs as any)._ptyUpstream = upstream;
	(clientWs as any)._ptyBackpressureProbeOff = unregisterProbe;
}

/**
 * Open a WebSocket against the localhost dev server for a shared-tunnel
 * `/p/<subtoken>/<port>/<path>` upgrade, and wire bidirectional message
 * forwarding. Same shape as `proxyToPty` but targets an arbitrary dev port
 * rather than the PTY server. Used by Vite/Next HMR, live-reload, etc.
 */
function proxyToSharedUpstream(clientWs: any, upstreamUrl: string): void {
	const upstream = new WebSocket(upstreamUrl);

	upstream.addEventListener("open", () => {
		log.info("Shared proxy WS upstream connected", { url: upstreamUrl });
	});

	upstream.addEventListener("message", (event) => {
		try {
			if (typeof event.data === "string") {
				clientWs.sendText(event.data);
			} else {
				clientWs.send(event.data);
			}
		} catch {
			// Client disconnected — error will surface via close handler.
		}
	});

	upstream.addEventListener("close", () => {
		try { clientWs.close(); } catch { /* already closed */ }
	});

	upstream.addEventListener("error", () => {
		try { clientWs.close(4003, "Shared upstream error"); } catch { /* ignore */ }
	});

	(clientWs as any)._proxyUpstream = upstream;
}

// ── RPC ─────────────────────────────────────────────────────────────

type RpcRequestHandler = (method: string, params: any) => Promise<any>;

const rpcClients = new Set<any>();
let requestHandler: RpcRequestHandler | null = null;

function outboxOf(ws: any): RpcOutbox {
	const wsData = ws.data as WsData;
	wsData.outbox ??= new RpcOutbox(ws, {
		gzip: wsData.gzip === true,
		onOverloaded: (waitingBytes) => log.warn("A browser page is too far behind to take more", { waitingBytes }),
	});
	return wsData.outbox;
}

/** The only way an answer leaves: whatever its size, it waits its turn in the socket's outbox. */
function answerRpc(ws: any, id: unknown, answer: { success: boolean; payload?: unknown; error?: string; serverMs?: number }): void {
	const packet = JSON.stringify({ type: "response", id, ...answer });
	outboxOf(ws).send(packet, () => JSON.stringify({
		type: "response", id, success: false,
		error: `The answer (${Math.round(packet.length / 1e6)} MB) is too large to send to this page now. Try again in a moment.`,
	}));
}

const MAX_HEARTBEAT_CLIENTS_PER_SOCKET = 16;

async function handleRpcMessage(ws: any, raw: string | ArrayBuffer): Promise<void> {
	const text = typeof raw === "string" ? raw : new TextDecoder().decode(raw as unknown as ArrayBuffer);
	const packet = JSON.parse(text);

	if (packet.type === "request") {
		if (!requestHandler) {
			answerRpc(ws, packet.id, { success: false, error: "RPC handler not ready" });
			return;
		}
		if (packet.method === "rendererHeartbeat" && typeof packet.params?.clientId === "string") {
			const known = ((ws.data as WsData).heartbeatClientIds ??= new Set());
			if (known.size < MAX_HEARTBEAT_CLIENTS_PER_SOCKET) known.add(packet.params.clientId);
		}
		try {
			// Both stamps are on this machine's clock, so the span survives any skew
			// between the browser and the host. It is what lets the connection-quality
			// readout say whether a slow round trip was the link or us.
			const startedAt = performance.now();
			const handler = requestHandler;
			const result = await runAsRemoteRpc(() => handler(packet.method, packet.params));
			const serverMs = Math.round((performance.now() - startedAt) * 10) / 10;
			answerRpc(ws, packet.id, { success: true, payload: result, serverMs });
		} catch (err) {
			answerRpc(ws, packet.id, { success: false, error: err instanceof Error ? err.message : String(err) });
		}
	}
}

// ── Server ──────────────────────────────────────────────────────────

interface WsData {
	type: "rpc" | "pty" | "shared-proxy";
	sessionId?: string;
	/** For `rpc`: the page reads gzip frames. */
	gzip?: boolean;
	/** For `rpc`: what this page has still to receive. */
	outbox?: RpcOutbox;
	/** For `rpc`: the heartbeat clients this page reported; forgotten when the socket closes, with or without a goodbye. */
	heartbeatClientIds?: Set<string>;
	pendingResize?: string;
	/** Native viewer's resume watermark, forwarded to the PTY server. */
	sinceSeq?: number | null;
	/** For `shared-proxy`: the upstream `ws://localhost:<port>/<path>` URL to dial. */
	proxyUpstreamUrl?: string;
}

// ── Shared-tunnel reverse proxy helpers ───────────────────────────────

/**
 * Headers we must not forward end-to-end. RFC 9110 hop-by-hop list plus
 * `host` (we set our own) and `content-length` (Bun's fetch recomputes it
 * from the body). Leaving `connection: keep-alive` in place can wedge Bun's
 * client when the upstream sends `Connection: close`.
 */
const HOP_BY_HOP_HEADERS = new Set([
	"connection",
	"keep-alive",
	"proxy-authenticate",
	"proxy-authorization",
	"te",
	"trailers",
	"transfer-encoding",
	"upgrade",
	"host",
	"content-length",
]);

function stripHopByHop(headers: Headers): Headers {
	const out = new Headers();
	for (const [k, v] of headers.entries()) {
		if (!HOP_BY_HOP_HEADERS.has(k.toLowerCase())) out.append(k, v);
	}
	return out;
}

/**
 * Close a proxied upstream socket when its browser-side client goes away.
 * Closing must also happen in CONNECTING — not just OPEN: a client that
 * disconnects mid-handshake would otherwise leak an upstream that goes on to
 * complete its connection and then lingers forever, holding a PTY session slot
 * (F5). `close()` is a no-op once CLOSING/CLOSED, so guard only against CLOSED.
 */
export function closeUpstreamSocket(
	upstream: { readyState: number; close: () => void } | undefined | null,
): void {
	if (upstream && upstream.readyState !== WebSocket.CLOSED) {
		upstream.close();
	}
}

/**
 * Parse `/p/<subtoken>/<port>/<rest...>`. `<rest>` may be empty; `<port>`
 * must be a positive integer in [1, 65535].
 */
export function parseSharedProxyPath(pathname: string): { subToken: string; port: number; rest: string } | null {
	// strip leading "/p/"
	const tail = pathname.slice(3);
	const firstSlash = tail.indexOf("/");
	if (firstSlash <= 0) return null;
	const subToken = tail.slice(0, firstSlash);
	const afterToken = tail.slice(firstSlash + 1);
	const secondSlash = afterToken.indexOf("/");
	const portStr = secondSlash === -1 ? afterToken : afterToken.slice(0, secondSlash);
	const rest = secondSlash === -1 ? "" : afterToken.slice(secondSlash + 1);
	const port = Number.parseInt(portStr, 10);
	if (!Number.isFinite(port) || port < 1 || port > 65535 || String(port) !== portStr) return null;
	if (!subToken) return null;
	return { subToken, port, rest };
}

async function proxyHttpToLocalhost(req: Request, port: number, rest: string, search: string): Promise<Response> {
	const upstreamUrl = `http://localhost:${port}/${rest}${search}`;
	try {
		const upstream = await fetch(upstreamUrl, {
			method: req.method,
			headers: stripHopByHop(req.headers),
			body: req.method === "GET" || req.method === "HEAD" ? undefined : req.body,
			redirect: "manual",
		});
		// Stream response back. Strip hop-by-hop headers from the upstream's
		// response too — Bun would otherwise let `transfer-encoding: chunked`
		// through to a client that's already running over Cloudflare's HTTP/2.
		return new Response(upstream.body, {
			status: upstream.status,
			statusText: upstream.statusText,
			headers: stripHopByHop(upstream.headers),
		});
	} catch (err) {
		log.warn("Shared proxy: upstream fetch failed", { port, error: String(err) });
		return new Response(`Upstream localhost:${port} unreachable`, { status: 502 });
	}
}

let serverPort = 0;
/** The address really bound, which every advertised URL follows. Null until a first start. */
let boundHost: string | null = null;
let activeServer: { stop(closeActiveConnections?: boolean): Promise<void> } | null = null;

interface StartOptions {
	rpcHandler: RpcRequestHandler;
	getPtyPort: () => number;
	/** pty-server's `registerBackpressureProbe`; injected like `getPtyPort`. */
	registerBackpressureProbe: (sessionKey: string, probe: () => number) => () => void;
	onQrTokenConsumed?: () => void;
	/** Called when the last browser RPC client disconnects. */
	onLastRpcClientGone?: () => void;
}

let qrConsumedCallback: (() => void) | null = null;
let lastRpcClientGoneCallback: (() => void) | null = null;

/**
 * Resolve the listen port from DEV3_REMOTE_PORT env, else the `remotePort`
 * setting.
 *
 * Returns 0 (let Bun pick a random port) when unset, invalid, or explicitly "0".
 * The env is set by the CLI's `--port <n>` flag (Docker maps a stable host port
 * to a known container port) and by the dev script as `DEV3_REMOTE_PORT=${DEV3_PORT0:-0}`,
 * which pins the dev app to its task's pool-allocated port — see decision 093.
 * It wins over the setting: both are explicit, and the env one names this launch.
 *
 * The setting exists because the desktop app cannot be given the env at all —
 * `SHELL_ENV_DENIED_PREFIXES` strips every `DEV3_*` key out of the imported
 * shell environment, so a shell profile, `launchctl setenv` and a `.zshenv`
 * all silently do nothing.
 *
 * "0" is the documented "pick a random port" sentinel: the dev script's `:-0`
 * fallback produces it whenever no pool port is allocated, so it is a normal,
 * expected value — return 0 silently, do NOT warn.
 *
 * Genuinely invalid values (non-numeric, negative, > 65535) fall back to 0 with
 * a warning rather than crashing: the banner still prints a usable URL.
 * Privileged ports (< 1024) are accepted — bind() will fail later and Bun
 * surfaces the EACCES cleanly, which is more informative than "refused at startup".
 */
export function resolveListenPort(): number {
	const settingsPort = loadSettingsSync().remotePort;
	const raw = process.env.DEV3_REMOTE_PORT || (settingsPort === undefined ? "" : String(settingsPort));
	if (!raw) return 0;
	const n = Number.parseInt(raw, 10);
	if (n === 0) return 0; // explicit random-port sentinel — not an error
	if (!Number.isFinite(n) || n < 1 || n > 65535) {
		log.warn("Invalid remote access port, falling back to random port", { raw });
		return 0;
	}
	return n;
}

export async function startRemoteAccessServer(
	options: StartOptions,
	bind: { host?: string; port?: number } = {},
): Promise<void> {
	assertStaticCodeStrongEnough();
	await initSecret();
	requestHandler = options.rpcHandler;
	ptyPortGetter = options.getPtyPort;
	backpressureProbeRegistrar = options.registerBackpressureProbe;
	qrConsumedCallback = options.onQrTokenConsumed ?? null;
	lastRpcClientGoneCallback = options.onLastRpcClientGone ?? null;

	const requestedPort = bind.port ?? resolveListenPort();
	const listenHost = bind.host ?? resolveListenHost(); // 0.0.0.0 unless pinned via DEV3_REMOTE_HOST
	const server = Bun.serve<WsData>({
		hostname: listenHost,
		port: requestedPort, // 0 = random, otherwise pinned via DEV3_REMOTE_PORT
		async fetch(req, server) {
			const url = new URL(req.url);
			const ua = req.headers.get("user-agent")?.slice(0, 80) ?? "unknown";
			const clientIp = req.headers.get("x-forwarded-for") || req.headers.get("cf-connecting-ip") || "direct";

			// Log all non-static requests
			if (url.pathname.startsWith("/auth") || url.pathname === "/rpc" || url.pathname === "/pty" || url.pathname === "/health") {
				log.info("Remote request", {
					method: req.method,
					path: url.pathname,
					ip: clientIp,
					ua,
					hasCookie: !!extractSessionToken(req),
				});
			}

			// ── Auth endpoints (no session required) ──
			if (url.pathname === "/auth/exchange" && req.method === "POST") {
				// The throttle bucket is the socket peer, not `clientIp`: the
				// headers `clientIp` comes from are set by the caller on a direct
				// connection, so an attacker could mint a fresh budget per request.
				const peer = server.requestIP(req)?.address || "unknown";
				return handleAuthExchange(req, { clientIp, ua, rateLimitKey: peer, onQrConsumed: qrConsumedCallback ?? undefined });
			}

			if (url.pathname === "/auth/refresh" && req.method === "POST") {
				return handleAuthRefresh(req, { clientIp, ua });
			}

			// ── WebSocket upgrades (session cookie required) ──
			if (url.pathname === "/rpc") {
				if (!checkOrigin(req)) {
					log.warn("RPC WS upgrade: origin mismatch", { ip: clientIp, ua, origin: req.headers.get("origin") });
					return new Response("Forbidden", { status: 403 });
				}
				const authed = await isSessionAuthenticated(req);
				if (!authed) {
					log.warn("RPC WS upgrade: unauthorized", { ip: clientIp, ua, hasCookie: !!extractSessionToken(req) });
					return new Response("Unauthorized", { status: 401 });
				}
				log.info("RPC WS upgrade: authorized", { ip: clientIp, ua });
				if (server.upgrade(req, { data: { type: "rpc", gzip: url.searchParams.get(RPC_GZIP_PARAM) === "1" } as WsData })) return;
				return new Response("WebSocket upgrade failed", { status: 400 });
			}

			if (url.pathname === "/pty") {
				if (!checkOrigin(req)) {
					log.warn("PTY WS upgrade: origin mismatch", { ip: clientIp, ua, origin: req.headers.get("origin") });
					return new Response("Forbidden", { status: 403 });
				}
				const authed = await isSessionAuthenticated(req);
				if (!authed) {
					log.warn("PTY WS upgrade: unauthorized", { ip: clientIp, ua, hasCookie: !!extractSessionToken(req) });
					return new Response("Unauthorized", { status: 401 });
				}
				const sessionId = url.searchParams.get("session");
				if (!sessionId) return new Response("Missing session param", { status: 400 });
				log.info("PTY WS upgrade: authorized", { ip: clientIp, session: sessionId.slice(0, 8) });
				const sinceSeq = parseSinceParam(url.searchParams.get(NATIVE_STREAM_SINCE_PARAM));
				if (server.upgrade(req, { data: { type: "pty", sessionId, sinceSeq } as WsData })) return;
				return new Response("WebSocket upgrade failed", { status: 400 });
			}

			// ── Shared-tunnel reverse proxy: /p/<subtoken>/<port>/<rest> ──
			//
			// A task's shared Cloudflare tunnel resolves a single public origin
			// (`https://random.trycloudflare.com`) and the user navigates to
			// `<origin>/p/<subtoken>/<port>/...`. We dispatch the request to
			// `http://localhost:<port>/...` on this machine. The subtoken is the
			// capability — a 24-byte random secret minted at tunnel-start and
			// carried in the URL itself (no JWT plumbing inside the dev server's
			// HTML/JS, no CORS, no cookies). This is the "URL is the password"
			// pattern used by Google Docs share links.
			if (url.pathname.startsWith("/p/")) {
				const parsed = parseSharedProxyPath(url.pathname);
				if (!parsed) return new Response("Bad shared-proxy path", { status: 400 });
				const tunnel = tunnelManager.list({ kind: "task-shared" }).find((t) => t.subToken === parsed.subToken);
				if (!tunnel) {
					log.warn("Shared proxy: unknown subtoken", { ip: clientIp });
					return new Response("Not Found", { status: 404 });
				}
				if (!tunnel.ports.includes(parsed.port)) {
					log.warn("Shared proxy: port not registered", { ip: clientIp, port: parsed.port, registered: tunnel.ports });
					return new Response("Port not registered for this tunnel", { status: 404 });
				}

				// WebSocket upgrade (HMR, live-reload, dev-server inspector).
				const isWsUpgrade = req.headers.get("upgrade")?.toLowerCase() === "websocket";
				if (isWsUpgrade) {
					const upstreamUrl = `ws://localhost:${parsed.port}/${parsed.rest}${url.search}`;
					log.info("Shared proxy WS upgrade", { ip: clientIp, port: parsed.port });
					if (server.upgrade(req, { data: { type: "shared-proxy", proxyUpstreamUrl: upstreamUrl } as WsData })) return;
					return new Response("WebSocket upgrade failed", { status: 400 });
				}

				// Plain HTTP — proxy the request, stream the response back.
				return proxyHttpToLocalhost(req, parsed.port, parsed.rest, url.search);
			}

			// A previewed file opened in its own tab (`createFileLink`). Same "URL is
			// the password" model as /p/: a sandboxed HTML page has an opaque origin,
			// so its own subresource requests never carry the session cookie.
			if (url.pathname.startsWith(FILE_LINK_ROUTE)) {
				return serveFileLink(req, url);
			}

			// ── API endpoints (session cookie required) ──
			if (url.pathname.startsWith(SHARED_MEDIA_ROUTE)) {
				if (!(await isSessionAuthenticated(req))) return new Response("Unauthorized", { status: 401 });
				return serveSharedMedia(req, url.pathname);
			}

			if (url.pathname === UPLOAD_ROUTE && req.method === "POST") {
				// Bun drops a request after 10 idle seconds; a phone changing networks stalls longer.
				server.timeout(req, 120);
				return handleUpload(req, url);
			}

			if (url.pathname === "/health") {
				if (!(await isSessionAuthenticated(req))) return new Response("Unauthorized", { status: 401 });
				return Response.json({ ok: true, ptyPort: ptyPortGetter?.() ?? 0 });
			}

			// The public key is not a secret — the browser needs it to subscribe —
			// but it stays behind the session so an unauthenticated caller learns
			// nothing about whether this install has push configured.
			if (url.pathname === "/push/key") {
				if (!(await isSessionAuthenticated(req))) return new Response("Unauthorized", { status: 401 });
				const { loadOrCreateVapidKeys } = await import("./web-push");
				try {
					return Response.json({ publicKey: (await loadOrCreateVapidKeys()).publicKey });
				} catch (err) {
					log.error("Could not prepare push keys", { error: String(err) });
					return Response.json({ error: "Push keys unavailable" }, { status: 500 });
				}
			}

			// Registering is a capability to wake this person's phone, so it is
			// gated exactly like /rpc: origin checked, then session.
			if (url.pathname === "/push/subscribe" && req.method === "POST") {
				if (!checkOrigin(req)) return new Response("Forbidden", { status: 403 });
				if (!(await isSessionAuthenticated(req))) return new Response("Unauthorized", { status: 401 });
				const { addSubscription, MalformedPushSubscriptionError } = await import("./web-push-store");
				try {
					const body = (await req.json()) as { subscription?: unknown; label?: string };
					const subs = addSubscription(body?.subscription, body?.label);
					log.info("Push device registered", { count: subs.length });
					return Response.json({ ok: true, count: subs.length });
				} catch (err) {
					if (err instanceof SyntaxError || err instanceof MalformedPushSubscriptionError) {
						return Response.json({ error: "Malformed push subscription" }, { status: 400 });
					}
					log.error("Could not register push device", { error: String(err) });
					return Response.json({ error: "Could not register push device" }, { status: 500 });
				}
			}

			if (url.pathname === "/push/unsubscribe" && req.method === "POST") {
				if (!checkOrigin(req)) return new Response("Forbidden", { status: 403 });
				if (!(await isSessionAuthenticated(req))) return new Response("Unauthorized", { status: 401 });
				const { removeSubscription } = await import("./web-push-store");
				const body = (await req.json().catch(() => ({}))) as { endpoint?: string };
				if (!body?.endpoint) return Response.json({ error: "endpoint required" }, { status: 400 });
				try {
					return Response.json({ ok: true, count: removeSubscription(body.endpoint).length });
				} catch (err) {
					log.error("Could not unregister push device", { error: String(err) });
					return Response.json({ error: "Could not unregister push device" }, { status: 500 });
				}
			}

			// ── Static files (no auth — UI code is not sensitive) ──
			const resp = await serveStatic(url.pathname, undefined, req.headers.get("accept-encoding"));
			if (resp) return resp;
			return (await serveStatic("/")) || new Response("Not Found", { status: 404 });
		},
		websocket: {
			open(ws) {
				const wsData = (ws as any).data as { type: string; sessionId?: string; sinceSeq?: number | null; proxyUpstreamUrl?: string };
				if (wsData.type === "rpc") {
					rpcClients.add(ws);
					log.info("Remote RPC client connected", { total: rpcClients.size });
				} else if (wsData.type === "pty") {
					proxyToPty(ws, wsData.sessionId!, wsData.sinceSeq ?? null);
				} else if (wsData.type === "shared-proxy") {
					proxyToSharedUpstream(ws, wsData.proxyUpstreamUrl!);
				}
			},
			message(ws, raw) {
				const wsData = (ws as any).data as WsData;
				if (wsData.type === "rpc") {
					handleRpcMessage(ws, raw as string).catch(err => {
						log.error("RPC message handler error", { error: String(err) });
					});
				} else if (wsData.type === "pty") {
					// Forward client input to PTY upstream
					const upstream = (ws as any)._ptyUpstream as WebSocket | undefined;
					const data = typeof raw === "string" ? raw : new TextDecoder().decode(raw as unknown as ArrayBuffer);
					if (upstream?.readyState === WebSocket.OPEN) {
						upstream.send(data);
					} else if (upstream?.readyState === WebSocket.CONNECTING && isResizeSequence(data)) {
						// The browser can report its size before the localhost hop opens.
						const size = parseResizeSequence(data);
						if (size) wsData.pendingResize = encodeResizeSequence(size.cols, size.rows);
					}
				} else if (wsData.type === "shared-proxy") {
					const upstream = (ws as any)._proxyUpstream as WebSocket | undefined;
					if (upstream?.readyState === WebSocket.OPEN) {
						upstream.send(raw as string | ArrayBuffer);
					}
				}
			},
			drain(ws) {
				((ws as any).data as WsData).outbox?.flush();
			},
			close(ws) {
				const wsData = (ws as any).data as WsData;
				if (wsData.type === "rpc") {
					rpcClients.delete(ws);
					wsData.outbox?.dispose();
					// A page that reconnected reports the same id on its new socket: that one still owns it.
					for (const clientId of wsData.heartbeatClientIds ?? []) {
						if ([...rpcClients].some((other) => (other.data as WsData).heartbeatClientIds?.has(clientId))) continue;
						void requestHandler?.("rendererHeartbeatStop", { clientId }).catch(() => {});
					}
					log.info("Remote RPC client disconnected", { total: rpcClients.size });
					if (rpcClients.size === 0) lastRpcClientGoneCallback?.();
				} else if (wsData.type === "pty") {
					((ws as any)._ptyBackpressureProbeOff as (() => void) | undefined)?.();
					closeUpstreamSocket((ws as any)._ptyUpstream as WebSocket | undefined);
				} else if (wsData.type === "shared-proxy") {
					closeUpstreamSocket((ws as any)._proxyUpstream as WebSocket | undefined);
				}
			},
		},
	});

	activeServer = server;
	boundHost = listenHost;
	serverPort = server.port ?? 0;
	log.info(`Remote access server running on port ${serverPort}`, { host: listenHost });

	// Print access URL to console
	printAccessInfo();
}

// ── Guarded start, for the desktop app only ──────────────────────────────────
//
// `startRemoteAccessServer` throws, and `Bun.serve` throws SYNCHRONOUSLY when the
// port is taken. On the desktop boot path that call is a top-level await, so the
// throw does not merely kill remote access — it aborts the rest of the module and
// takes the whole app down a millisecond after the window appears. See
// `decisions/2026/08/29/remote-access-port-in-use-keeps-the-app-alive.md`.
//
// Headless keeps calling the throwing form on purpose: there, remote access IS
// the process, so dying is the correct answer.

let lastStartOptions: StartOptions | null = null;
let startFailure: RemoteAccessStartFailure | null = null;
let statusHook: ((status: RemoteAccessStatus) => void) | null = null;

/** Set by the app so both settings and the QR modal see a status change live. */
export function setRemoteAccessStatusHook(hook: (status: RemoteAccessStatus) => void): void {
	statusHook = hook;
}

function localNetworkState(): RemoteAccessStatus["localNetwork"] {
	// Only the desktop app starts guarded; `dev3 remote` obeys its own flags.
	if (!lastStartOptions) return "flags";
	return isLoopbackListen(boundHost ?? undefined) ? "off" : "on";
}

export function getRemoteAccessStatus(): RemoteAccessStatus {
	return { running: serverPort !== 0, port: serverPort, failure: startFailure, localNetwork: localNetworkState() };
}

/**
 * Start remote access without letting its failure escape into the caller's module.
 *
 * Returns the resulting status instead of throwing. The pin is NEVER silently
 * traded for a random port: a taken port stays a visible failure the user can act
 * on, because a pin exists precisely to keep an external URL or a Docker mapping
 * valid, and quietly moving it breaks that without saying so.
 */
export async function startRemoteAccessServerGuarded(options: StartOptions, port?: number): Promise<RemoteAccessStatus> {
	lastStartOptions = options;
	const requestedPort = port ?? resolveListenPort();
	const host = resolveDesktopListenHost(loadSettingsSync().localNetworkAccess);
	boundHost = host;
	try {
		await startRemoteAccessServer(options, { host, port: requestedPort });
		startFailure = null;
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		const portInUse = /EADDRINUSE/i.test(String(err)) || /is port \d+ in use/i.test(message);
		startFailure = { port: requestedPort, reason: portInUse ? "port-in-use" : "other", message };
		log.error("Remote access server failed to start — the app keeps running without it", {
			requestedPort,
			reason: startFailure.reason,
			error: message,
		});
	}
	const status = getRemoteAccessStatus();
	statusHook?.(status);
	return status;
}

/** Re-attempt the bind after the user freed the port — no app restart needed. */
export async function retryRemoteAccessServer(): Promise<RemoteAccessStatus> {
	if (serverPort !== 0) return getRemoteAccessStatus();
	if (!lastStartOptions) return getRemoteAccessStatus();
	return startRemoteAccessServerGuarded(lastStartOptions);
}

let networkSwitchQueue: Promise<unknown> = Promise.resolve();

/**
 * Move the desktop app's listener to where the `localNetworkAccess` setting says, on
 * the same port. A socket cannot change its address, so the old listener stops first and
 * takes every connection with it. Only network devices stay out: local pages reconnect,
 * and so do public-link sessions, whose tunnel runs here and dials loopback.
 */
export function applyLocalNetworkAccess(): Promise<RemoteAccessStatus> {
	const run = async (): Promise<RemoteAccessStatus> => {
		const options = lastStartOptions;
		const host = resolveDesktopListenHost(loadSettingsSync().localNetworkAccess);
		if (!options || host === boundHost) return getRemoteAccessStatus();
		const port = serverPort;
		const previous = activeServer;
		activeServer = null;
		serverPort = 0;
		await previous?.stop(true);
		log.info("Local network access changed, rebinding", { host, port });
		return startRemoteAccessServerGuarded(options, port || undefined);
	};
	const result = networkSwitchQueue.then(run, run);
	networkSwitchQueue = result.catch(() => {});
	return result;
}

/** Test seam — module state survives between cases. */
export function resetRemoteAccessStartState(): void {
	lastStartOptions = null;
	activeServer = null;
	boundHost = null;
	startFailure = null;
	statusHook = null;
	serverPort = 0;
}

/**
 * Number of browser RPC clients currently connected over the remote-access
 * server. Used to keep the machine awake while someone is connected remotely.
 */
export function getConnectedClientCount(): number {
	return rpcClients.size;
}

/**
 * Whether the app is currently reachable / being used remotely: the Cloudflare
 * tunnel is up (or coming up), or at least one browser client is attached.
 * While true, sleep prevention is forced on regardless of the user setting, and
 * the update toast refuses to run its auto-restart countdown.
 *
 * The server itself is always listening, so "the server exists" can never be
 * the signal — it would be permanently true. `starting` counts: the user has just
 * asked for the tunnel deliberately, and that is the state the header already
 * paints as remote-on.
 */
export function isRemoteAccessActive(): boolean {
	const tunnel = getTunnelState();
	return tunnel === "connected" || tunnel === "starting" || rpcClients.size > 0;
}

/**
 * Push a message to all connected browser RPC clients.
 */
export function pushToBrowserClients(name: string, payload: any): void {
	if (rpcClients.size === 0) return;
	const packet = JSON.stringify({ type: "message", id: name, payload });
	for (const ws of rpcClients) outboxOf(ws).send(packet);
}

// ── Access URL helpers ──────────────────────────────────────────────

function getLocalIp(): string {
	// A loopback bind is unreachable on any LAN address.
	if (isLoopbackListen(boundHost ?? undefined)) return "localhost";
	const interfaces = networkInterfaces();
	for (const name of Object.keys(interfaces)) {
		for (const iface of (interfaces[name] ?? [])) {
			if (iface.family === "IPv4" && !iface.internal) {
				return iface.address;
			}
		}
	}
	return "localhost";
}

/**
 * Every IPv4 the machine is reachable at, for the Remote Access modal's
 * interface picker: each non-internal interface address first, then loopback
 * `127.0.0.1` last (same-machine / SSH-forward). The browser can't enumerate
 * host interfaces, so this is computed here and shipped to the renderer.
 */
export function getLocalInterfaces(): RemoteNetInterface[] {
	const out: RemoteNetInterface[] = [];
	// Same spelling getLocalIp() advertises, so the picker's selected value is one of its options.
	if (isLoopbackListen(boundHost ?? undefined)) {
		return [{ name: "loopback", address: "localhost", internal: true }];
	}
	const interfaces = networkInterfaces();
	for (const name of Object.keys(interfaces)) {
		for (const iface of (interfaces[name] ?? [])) {
			if (iface.family === "IPv4" && !iface.internal) {
				out.push({ name, address: iface.address, internal: false });
			}
		}
	}
	// Always offer loopback last — needed for the SSH-forward path.
	out.push({ name: "loopback", address: "127.0.0.1", internal: true });
	return out;
}

/**
 * Resolve the host to embed in the access URL. A caller-supplied `host` is
 * honoured only if it is one of the addresses we actually expose (allow-list —
 * no arbitrary host injected into the URL); otherwise we fall back to the
 * auto-picked first non-internal IPv4. Tunnel mode ignores this entirely.
 */
export function resolveAccessHost(host?: string): string {
	if (host) {
		const allowed = new Set([...getLocalInterfaces().map((i) => i.address), "127.0.0.1", "localhost"]);
		if (allowed.has(host)) return host;
	}
	return getLocalIp();
}

/**
 * The static access code, if the owner set one. Permanent and multi-use: it is
 * typed into the browser's sign-in screen and accepted for as many sign-ins as
 * the owner wants, from as many devices. It never rotates and never expires.
 *
 * Two sources, env first: `DEV3_REMOTE_STATIC_CODE` (headless, Docker, systemd)
 * beats the `staticAccessCode` global setting, so a container's environment is
 * always authoritative over whatever settings file it happens to mount.
 */
export function getStaticCode(): string | null {
	const fromEnv = process.env.DEV3_REMOTE_STATIC_CODE?.trim();
	if (fromEnv) return fromEnv;
	let fromSettings: string | null = null;
	try {
		fromSettings = loadSettingsSync().staticAccessCode?.trim() || null;
	} catch {
		return null;
	}
	if (!fromSettings) return null;
	// A settings code too short to survive `remoteStaticCodeError` is dropped, not
	// honoured: the Settings field's save-time check does not cover a hand-edited
	// settings.json, nor a code saved before that check existed, and this is the
	// line where such a string would silently become a working credential.
	//
	// Dropped rather than thrown — unlike the env source above, this one is
	// UI-editable, and `startRemoteAccessServer` is a top-level await on the boot
	// path. Killing the app over a settings field would leave the only fix inside
	// the app that no longer starts.
	const problem = remoteStaticCodeError(fromSettings);
	if (problem) {
		warnOnceAboutWeakSettingsCode(problem);
		return null;
	}
	return fromSettings;
}

// Once per process: this is read on every auth exchange, and a per-request line
// would bury the log under a brute-force attempt it is meant to explain.
let weakSettingsCodeWarned = false;

function warnOnceAboutWeakSettingsCode(problem: string): void {
	if (weakSettingsCodeWarned) return;
	weakSettingsCodeWarned = true;
	log.warn(
		`Ignoring the remote access code from settings: it ${problem}. ` +
		"Remote access is falling back to one-time QR links until it is fixed in Settings → System.",
	);
}

/** Test seam — the warn-once latch is module state that survives between cases. */
export function resetWeakSettingsCodeWarning(): void {
	weakSettingsCodeWarned = false;
}

/**
 * Refuse to serve remote access on an ENV-supplied static code short enough to
 * guess. Reads `process.env` directly, deliberately NOT `getStaticCode()`.
 *
 * Both CLI entry points reject a short code at flag-parse time, so reaching the
 * server with one means the env var was set directly (Docker, a hand-written
 * unit file, an exported shell). Those are unattended contexts where a log line
 * goes unread, and silently downgrading to rotating QR tokens would break the
 * caller's saved URL with a plain 401 — an outage that reads as "auth broken"
 * rather than "your code is too short". So: throw, and name the cause.
 *
 * A code from any UI-editable source must NOT come through here. This runs as a
 * top-level await on the app's boot path, so a typo in a settings field would
 * take the whole app down with no way to fix it from inside the app. Such a
 * source rejects the *value* — drop it, log it, surface the error in its own
 * field — never the boot.
 */
export function assertStaticCodeStrongEnough(): void {
	const code = process.env.DEV3_REMOTE_STATIC_CODE || null;
	if (!code) return;
	const problem = remoteStaticCodeError(code);
	if (!problem) return;
	throw new Error(
		`DEV3_REMOTE_STATIC_CODE ${problem}. It is a long-lived, multi-use credential ` +
		"fronting full terminal access; refusing to start remote access on a guessable code.",
	);
}

/**
 * The URL carries a one-time QR token and NOTHING else. The static code is
 * deliberately absent: a permanent credential in a URL lands in browser history,
 * the address bar, and every proxy/referrer log along the way. It is typed into
 * the sign-in screen instead.
 */
export async function getAccessUrl(host?: string): Promise<string> {
	const token = await createQrToken();
	const tunnel = getTunnelUrl();
	if (tunnel) return `${tunnel}/?token=${token}`;
	const ip = resolveAccessHost(host);
	return `http://${ip}:${serverPort}/?token=${token}`;
}

/**
 * The bookmarkable sign-in link, or null when no access code is set. The code
 * rides the fragment, so it never reaches this server's own logs, the tunnel, or
 * a proxy — see `src/shared/remote-sign-in-link.ts` for what that does and does
 * not buy. The URL half still carries a one-time QR token, so the link works
 * even before its fragment is read.
 */
export async function getSignInLink(host?: string): Promise<string | null> {
	const code = getStaticCode();
	if (!code) return null;
	return buildSignInLink(await getAccessUrl(host), code);
}

export function getBaseUrl(): string {
	const ip = getLocalIp();
	return `http://${ip}:${serverPort}/`;
}

export function getServerPort(): number {
	return serverPort;
}

function printAccessInfo(): void {
	const url = getBaseUrl();
	const sep = "═".repeat(60);
	console.log("");
	console.log(`╔${sep}╗`);
	console.log(`║  🌐 Remote Access                                          ║`);
	console.log(`╠${sep}╣`);
	console.log(`║                                                            ║`);
	console.log(`║  ${url.padEnd(58)}║`);
	console.log(`║  Use the QR code feature for authenticated access.${" ".repeat(7)}║`);
	console.log(`║                                                            ║`);
	console.log(`╚${sep}╝`);
	console.log("");
}

/**
 * Generate a QR code as a data URL (PNG) for display in the GUI.
 */
export async function generateQrDataUrl(host?: string): Promise<string> {
	const url = await getAccessUrl(host);
	return QRCode.toDataURL(url, { width: 256, margin: 2 });
}
