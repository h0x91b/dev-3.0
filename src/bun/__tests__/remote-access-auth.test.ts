/**
 * Handler-level tests for the cookie-based remote auth flow (decision 132).
 *
 * Unlike remote-access-server.test.ts, this file does NOT mock ../jwt — the
 * exchange/refresh handlers run against the real JWT module with a temp-dir
 * secret file, so cookie issuance, validation, and restart survival are
 * exercised end-to-end at the Request/Response seam.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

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

vi.mock("../cloudflare-tunnel", () => ({
	getTunnelUrl: vi.fn().mockReturnValue(null),
	getTunnelState: vi.fn().mockReturnValue("stopped"),
	tunnelManager: { list: vi.fn().mockReturnValue([]) },
}));

// checkOrigin honors X-Forwarded-Host only under a custom tunnel provider;
// tests flip this instead of the settings file on disk.
const tunnelProviderMocks = vi.hoisted(() => ({
	customActive: { value: false },
}));

vi.mock("../tunnel-provider", () => ({
	isCustomTunnelProviderActive: () => tunnelProviderMocks.customActive.value,
}));

const settingsMocks = vi.hoisted(() => ({
	settings: { value: { theme: "light", resolvedTheme: "light" } as Record<string, unknown> },
}));

vi.mock("../settings", () => ({
	loadSettingsSync: vi.fn(() => settingsMocks.settings.value),
}));

vi.mock("../theme-state", () => ({
	getCurrentUiTheme: vi.fn(() => "dark"),
}));

vi.mock("qrcode", () => ({
	default: { toDataURL: vi.fn().mockResolvedValue("data:image/png;base64,test") },
}));

const { saveUploadStream } = vi.hoisted(() => ({ saveUploadStream: vi.fn() }));
vi.mock("../uploaded-files", () => ({ saveUploadStream, UploadTooLargeError: class extends Error {} }));

import { SESSION_COOKIE_NAME, buildSessionCookie, checkOrigin, handleAuthExchange, handleAuthRefresh, handleUpload, assertStaticCodeStrongEnough, getStaticCode, resetWeakSettingsCodeWarning } from "../remote-access-server";
import { createSessionToken, initSecret, createQrToken, _resetForTests } from "../jwt";
import { AUTH_FAILURE_LIMIT, _resetAuthRateLimitForTests } from "../remote-auth-rate-limit";

const testSecretDir = join(tmpdir(), `dev3-remote-auth-test-${process.pid}`);
const testSecretFile = join(testSecretDir, "remote-jwt-secret");

beforeEach(async () => {
	delete process.env.DEV3_REMOTE_STATIC_CODE;
	// Failed exchanges are throttled per key; without this reset the accumulated
	// 401s from earlier tests in this file would 429 the later ones.
	_resetAuthRateLimitForTests();
	_resetForTests();
	rmSync(testSecretDir, { recursive: true, force: true });
	await initSecret(testSecretFile);
});

afterAll(() => {
	rmSync(testSecretDir, { recursive: true, force: true });
});

// ── Helpers ──────────────────────────────────────────────────────────

function exchangeRequest(token: string, headers: Record<string, string> = {}): Request {
	return new Request("http://192.168.1.10:4242/auth/exchange", {
		method: "POST",
		headers: { "Content-Type": "application/json", host: "192.168.1.10:4242", ...headers },
		body: JSON.stringify({ token }),
	});
}

function refreshRequest(cookie?: string, headers: Record<string, string> = {}): Request {
	return new Request("http://192.168.1.10:4242/auth/refresh", {
		method: "POST",
		headers: {
			host: "192.168.1.10:4242",
			...(cookie ? { cookie } : {}),
			...headers,
		},
	});
}

/** Extract the session token value from a Set-Cookie header. */
function cookieValue(setCookie: string | null): string | null {
	if (!setCookie) return null;
	const match = setCookie.match(new RegExp(`^${SESSION_COOKIE_NAME}=([^;]*)`));
	return match ? match[1] : null;
}

// ── parseCookies ─────────────────────────────────────────────────────

// ── Cookie builders ──────────────────────────────────────────────────

describe("session cookie builders", () => {
	it("buildSessionCookie sets HttpOnly, SameSite=Strict, Path=/ and a 24h Max-Age", () => {
		const cookie = buildSessionCookie("tok123");
		expect(cookie).toContain(`${SESSION_COOKIE_NAME}=tok123`);
		expect(cookie).toContain("HttpOnly");
		expect(cookie).toContain("SameSite=Strict");
		expect(cookie).toContain("Path=/");
		expect(cookie).toContain(`Max-Age=${24 * 60 * 60}`);
		// LAN mode is plain http — the Secure flag must NOT be present.
		expect(cookie).not.toContain("Secure");
	});
});

// ── checkOrigin ──────────────────────────────────────────────────────

describe("checkOrigin", () => {
	function reqWith(headers: Record<string, string>): Request {
		return new Request("http://10.0.0.5:4242/rpc", { headers });
	}

	it("rejects a foreign origin (CSWSH)", () => {
		expect(checkOrigin(reqWith({ host: "10.0.0.5:4242", origin: "http://evil.example.com" }))).toBe(false);
	});

	// Host-rewriting tunnel proxies: Host arrives as localhost:<port>, the
	// public hostname rides in X-Forwarded-Host — honored only while a custom
	// provider is configured, because the header is client-controlled on a
	// direct connection.
	describe("with a custom tunnel provider configured", () => {
		beforeEach(() => {
			tunnelProviderMocks.customActive.value = true;
		});
		afterEach(() => {
			tunnelProviderMocks.customActive.value = false;
		});

		it("still rejects a foreign origin when X-Forwarded-Host is present", () => {
			expect(checkOrigin(reqWith({
				host: "localhost:4242",
				"x-forwarded-host": "me-app.tunnel.example.com",
				origin: "https://evil.example.com",
			}))).toBe(false);
		});
	});

	// The case that would have caught the ungated version: an attacker who
	// controls the request controls BOTH Origin and X-Forwarded-Host, making
	// the check compare a value against itself.
	it("rejects an attacker setting both Origin and X-Forwarded-Host on the default provider", () => {
		expect(checkOrigin(reqWith({
			host: "abc.trycloudflare.com",
			"x-forwarded-host": "evil.com",
			origin: "https://evil.com",
		}))).toBe(false);
		expect(checkOrigin(reqWith({
			host: "192.168.1.5:4242",
			"x-forwarded-host": "evil.com",
			origin: "https://evil.com",
		}))).toBe(false);
	});
});

// ── /auth/exchange ───────────────────────────────────────────────────

describe("handleAuthExchange (QR flow)", () => {
	it("exchanges a valid QR token for a session cookie", async () => {
		const qr = await createQrToken();
		const resp = await handleAuthExchange(exchangeRequest(qr));
		expect(resp.status).toBe(200);
		const setCookie = resp.headers.get("set-cookie");
		expect(setCookie).toContain("HttpOnly");
		expect(setCookie).toContain("SameSite=Strict");
		expect(cookieValue(setCookie)).toBeTruthy();
		// Body must NOT leak the token — the cookie is the only carrier.
		const body = await resp.json();
		expect(body).toEqual({ ok: true });
	});

	it("rejects a replayed QR token with 401 and no cookie", async () => {
		const qr = await createQrToken();
		await handleAuthExchange(exchangeRequest(qr));
		const resp = await handleAuthExchange(exchangeRequest(qr));
		expect(resp.status).toBe(401);
		expect(resp.headers.get("set-cookie")).toBeNull();
	});

	it("rejects a foreign Origin with 403 before touching the body", async () => {
		const qr = await createQrToken();
		const resp = await handleAuthExchange(exchangeRequest(qr, { origin: "http://evil.example.com" }));
		expect(resp.status).toBe(403);
	});
});

describe("handleAuthExchange (static code)", () => {
	beforeEach(() => {
		process.env.DEV3_REMOTE_STATIC_CODE = "sesame42";
		settingsMocks.settings.value = { theme: "light", resolvedTheme: "light" };
	});

	afterEach(() => {
		settingsMocks.settings.value = { theme: "light", resolvedTheme: "light" };
	});

	it("rejects a wrong code with 401", async () => {
		const resp = await handleAuthExchange(exchangeRequest("wrong123"));
		expect(resp.status).toBe(401);
	});

	// Arseny's ruling: a settings code below the floor is DROPPED and logged once.
	// The Settings field refuses to save one, but that check does not cover a
	// hand-edited settings.json or a code saved before the check existed.
	it("drops a settings code that is too short instead of honouring it", async () => {
		delete process.env.DEV3_REMOTE_STATIC_CODE;
		resetWeakSettingsCodeWarning();
		settingsMocks.settings.value = { theme: "light", resolvedTheme: "light", staticAccessCode: "short" };
		expect(getStaticCode()).toBeNull();
		expect((await handleAuthExchange(exchangeRequest("short"))).status).toBe(401);
	});
});

// ── Brute-force throttle ─────────────────────────────────────────────

describe("handleAuthExchange throttling", () => {
	beforeEach(() => {
		process.env.DEV3_REMOTE_STATIC_CODE = "sesame42";
	});

	it("429s a guessing peer once it burns its budget, and stops evaluating codes", async () => {
		for (let i = 0; i < AUTH_FAILURE_LIMIT; i++) {
			const resp = await handleAuthExchange(exchangeRequest(`guess-${i}`), { rateLimitKey: "10.0.0.9" });
			expect(resp.status).toBe(401);
		}
		const blocked = await handleAuthExchange(exchangeRequest("guess-next"), { rateLimitKey: "10.0.0.9" });
		expect(blocked.status).toBe(429);
		expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);

		// Even the correct code is refused while the budget is spent — the throttle
		// runs before the comparison, so a blocked attacker learns nothing.
		const correctWhileBlocked = await handleAuthExchange(exchangeRequest("sesame42"), { rateLimitKey: "10.0.0.9" });
		expect(correctWhileBlocked.status).toBe(429);
	});

	it("never locks out another peer — the owner's device still enrols", async () => {
		for (let i = 0; i < AUTH_FAILURE_LIMIT + 3; i++) {
			await handleAuthExchange(exchangeRequest(`guess-${i}`), { rateLimitKey: "10.0.0.9" });
		}
		const owner = await handleAuthExchange(exchangeRequest("sesame42"), { rateLimitKey: "10.0.0.42" });
		expect(owner.status).toBe(200);
		expect(cookieValue(owner.headers.get("set-cookie"))).toBeTruthy();
	});
});

// ── Startup gate on a weak static code ───────────────────────────────

describe("assertStaticCodeStrongEnough", () => {
	it("never puts the code itself in the error message (it reaches the log)", () => {
		process.env.DEV3_REMOTE_STATIC_CODE = "hunter2";
		let message = "";
		try {
			assertStaticCodeStrongEnough();
		} catch (err) {
			message = String(err);
		}
		expect(message).toContain("at least 8 characters");
		expect(message).not.toContain("hunter2");
	});
});

// ── /upload ──

describe("handleUpload", () => {
	const url = "http://127.0.0.1:1234/upload?project=p1&name=notes.txt";
	const request = (headers: Record<string, string>) => new Request(url, { method: "POST", body: "notes", headers: { host: "127.0.0.1:1234", "content-type": "text/plain", ...headers } });
	const upload = (headers: Record<string, string>, at = url) => handleUpload(request(headers), new URL(at));
	const session = async () => ({ cookie: `${SESSION_COOKIE_NAME}=${await createSessionToken()}` });

	beforeEach(() => { saveUploadStream.mockReset().mockResolvedValue({ path: "/uploads/notes.txt" }); });

	it("writes nothing without a session, from another site, over the limit or without a project", async () => {
		const cookie = await session();
		expect((await upload({})).status).toBe(401);
		expect((await upload({ cookie: `${SESSION_COOKIE_NAME}=aaa.bbb.ccc` })).status).toBe(401);
		expect((await upload({ ...cookie, origin: "http://evil.example.com" })).status).toBe(403);
		expect((await upload({ ...cookie, "content-length": String(100 * 1024 * 1024 + 1) })).status).toBe(413);
		expect((await upload(cookie, "http://127.0.0.1:1234/upload")).status).toBe(400);
		expect(saveUploadStream).not.toHaveBeenCalled();
	});
});

// ── /auth/refresh ────────────────────────────────────────────────────

describe("handleAuthRefresh", () => {
	async function obtainSessionCookie(): Promise<string> {
		const qr = await createQrToken();
		const resp = await handleAuthExchange(exchangeRequest(qr));
		const token = cookieValue(resp.headers.get("set-cookie"));
		return `${SESSION_COOKIE_NAME}=${token}`;
	}

	it("returns 401 and clears the cookie for a tampered session", async () => {
		const resp = await handleAuthRefresh(refreshRequest(`${SESSION_COOKIE_NAME}=aaa.bbb.ccc`));
		expect(resp.status).toBe(401);
		expect(resp.headers.get("set-cookie")).toContain("Max-Age=0");
	});

	it("rejects a foreign Origin with 403 (CSRF guard)", async () => {
		const cookie = await obtainSessionCookie();
		const resp = await handleAuthRefresh(refreshRequest(cookie, { origin: "http://evil.example.com" }));
		expect(resp.status).toBe(403);
	});
});
