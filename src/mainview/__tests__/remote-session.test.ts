/**
 * Unit tests for the remote session / reconnect state machine.
 *
 * The headline regression: a dead session token (e.g. desktop app restarted)
 * used to spin the reconnect loop forever — the browser WebSocket API hides
 * the HTTP 401 of a failed upgrade (close code 1006 either way), so the old
 * transport could not tell "network down" from "session dead". The machine
 * now probes POST /auth/refresh on every socket close: an auth rejection
 * terminates the loop (scan-QR screen); a network failure keeps the
 * exponential backoff going.
 */
import { describe, it, expect, vi } from "vitest";
import { createRemoteSession, type SocketLike, type RemoteSessionState } from "../remote-session";

// ── Test doubles ─────────────────────────────────────────────────────

class FakeSocket implements SocketLike {
	readyState = 0;
	sent: string[] = [];
	private listeners: Record<string, ((ev: any) => void)[]> = {};

	addEventListener(type: string, cb: (ev: any) => void): void {
		(this.listeners[type] ??= []).push(cb);
	}
	send(data: string): void {
		this.sent.push(data);
	}
	close(): void {
		if (this.readyState === 3) return;
		this.readyState = 3;
		this.emit("close", { code: 1000, reason: "local close" });
	}
	emit(type: string, ev: Record<string, unknown> = {}): void {
		for (const cb of this.listeners[type] ?? []) cb(ev);
	}
	open(): void {
		this.readyState = 1;
		this.emit("open", {});
	}
}

function createFakeTimers() {
	let now = 0;
	let nextId = 1;
	const timers = new Map<number, { at: number; cb: () => void }>();
	const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
	return {
		setTimeoutFn: ((cb: () => void, ms: number) => {
			const id = nextId++;
			timers.set(id, { at: now + ms, cb });
			return id;
		}) as unknown as typeof setTimeout,
		clearTimeoutFn: ((id: unknown) => {
			timers.delete(id as number);
		}) as unknown as typeof clearTimeout,
		/** Advance fake time, firing due timers in order and letting promises settle. */
		async advance(ms: number): Promise<void> {
			const target = now + ms;
			for (;;) {
				const due = [...timers.entries()]
					.filter(([, t]) => t.at <= target)
					.sort((a, b) => a[1].at - b[1].at)[0];
				if (!due) break;
				now = due[1].at;
				timers.delete(due[0]);
				due[1].cb();
				await flush();
			}
			now = target;
			await flush();
		},
		flush,
		pendingCount: () => timers.size,
	};
}

type FetchOutcome = { ok: boolean; status: number } | "network-error";

function createHarness(opts: {
	qrToken?: string | null;
	accessCode?: string | null;
	authMode?: "cookie" | "none";
	exchange?: FetchOutcome;
	refresh?: FetchOutcome | FetchOutcome[];
} = {}) {
	const timers = createFakeTimers();
	const sockets: FakeSocket[] = [];
	const states: RemoteSessionState[] = [];
	const fetchCalls: { url: string; at: number }[] = [];
	const onExpired = vi.fn();
	const onSocketOpen = vi.fn();
	const onSocketClosed = vi.fn();

	const refreshOutcomes = Array.isArray(opts.refresh) ? [...opts.refresh] : null;
	// Mutable so a test can fail the boot exchange and then answer the sign-in
	// screen's submission differently, which is the whole point of the code path.
	let exchangeOutcome: FetchOutcome | undefined = opts.exchange;

	async function fetchFn(url: string): Promise<{ ok: boolean; status: number }> {
		fetchCalls.push({ url, at: Date.now() });
		let outcome: FetchOutcome | undefined;
		if (url.includes("exchange")) {
			outcome = exchangeOutcome ?? { ok: true, status: 200 };
		} else {
			outcome = refreshOutcomes ? (refreshOutcomes.length > 1 ? refreshOutcomes.shift() : refreshOutcomes[0]) : (opts.refresh as FetchOutcome | undefined) ?? { ok: true, status: 200 };
		}
		if (outcome === "network-error") throw new TypeError("Failed to fetch");
		return outcome!;
	}

	const session = createRemoteSession({
		qrToken: opts.qrToken ?? null,
		accessCode: opts.accessCode ?? null,
		authMode: opts.authMode ?? "cookie",
		fetchFn,
		createSocket: () => {
			const s = new FakeSocket();
			sockets.push(s);
			return s;
		},
		setTimeoutFn: timers.setTimeoutFn,
		clearTimeoutFn: timers.clearTimeoutFn,
		callbacks: {
			onStateChange: (s) => states.push(s),
			onExpired,
			onSocketOpen,
			onSocketClosed,
		},
	});

	return {
		session, timers, sockets, states, fetchCalls, onExpired, onSocketOpen, onSocketClosed,
		setExchange: (outcome: FetchOutcome) => { exchangeOutcome = outcome; },
	};
}

const refreshCalls = (h: ReturnType<typeof createHarness>) => h.fetchCalls.filter((c) => c.url.includes("refresh"));
const exchangeCalls = (h: ReturnType<typeof createHarness>) => h.fetchCalls.filter((c) => c.url.includes("exchange"));

// ── The headline bug: dead session must terminate the reconnect loop ─

describe("reconnect loop termination on dead session", () => {
	it("socket close + refresh 401 → expired, no further reconnect attempts", async () => {
		const h = createHarness({ qrToken: "qr", exchange: { ok: true, status: 200 }, refresh: { ok: false, status: 401 } });
		h.session.start();
		await h.timers.flush();
		expect(h.sockets).toHaveLength(1);
		h.sockets[0].open();

		// The desktop app restarts: socket dies, and the session token no
		// longer verifies (secret rotated / expired).
		h.sockets[0].emit("close", { code: 1006, reason: "" });
		await h.timers.flush();

		expect(h.session.getState()).toBe("expired");
		expect(h.onExpired).toHaveBeenCalledOnce();

		// The old transport looped forever here. Advance far past any backoff:
		// no new sockets, no more probes.
		const probesSoFar = refreshCalls(h).length;
		await h.timers.advance(10 * 60 * 1000);
		expect(h.sockets).toHaveLength(1);
		expect(refreshCalls(h).length).toBe(probesSoFar);
	});

	it("socket close + refresh network error → keeps retrying with backoff", async () => {
		const h = createHarness({ qrToken: "qr", refresh: "network-error" });
		h.session.start();
		await h.timers.flush();
		h.sockets[0].open();
		h.sockets[0].emit("close", { code: 1006, reason: "" });
		await h.timers.flush();

		expect(h.session.getState()).toBe("reconnecting");
		expect(h.onExpired).not.toHaveBeenCalled();

		// Backoff fires → a fresh socket attempt.
		await h.timers.advance(2_000);
		expect(h.sockets).toHaveLength(2);
	});
});

// ── Boot flows ───────────────────────────────────────────────────────

describe("boot with a QR token", () => {
	it("exchange ok → connects and reaches connected on socket open", async () => {
		const h = createHarness({ qrToken: "qr" });
		h.session.start();
		await h.timers.flush();
		expect(exchangeCalls(h)).toHaveLength(1);
		expect(h.sockets).toHaveLength(1);
		h.sockets[0].open();
		expect(h.session.getState()).toBe("connected");
		expect(h.onSocketOpen).toHaveBeenCalledWith(h.sockets[0]);
	});
});

describe("boot without a QR token", () => {
	it("no session → expired immediately, never an eternal spinner", async () => {
		const h = createHarness({ refresh: { ok: false, status: 401 } });
		h.session.start();
		await h.timers.flush();
		expect(h.session.getState()).toBe("expired");
		expect(h.sockets).toHaveLength(0);
	});
});

// ── Reconnect backoff ────────────────────────────────────────────────

// ── Rolling refresh ──────────────────────────────────────────────────

describe("periodic session refresh", () => {
	it("a 401 on periodic refresh expires the session and closes the socket", async () => {
		const h = createHarness({ qrToken: "qr", refresh: { ok: false, status: 401 } });
		h.session.start();
		await h.timers.flush();
		h.sockets[0].open();
		await h.timers.advance(15 * 60 * 1000);
		expect(h.session.getState()).toBe("expired");
		expect(h.sockets[0].readyState).toBe(3);
	});
});

// ── Vite dev mode (no auth endpoints) ────────────────────────────────

// ── kick() (resume / Retry button) ───────────────────────────────────

// ── The sign-in screen: the owner's permanent access code ────────────
//
// `expired` is terminal for every automatic path. Typing the access code is the
// ONLY way out of it, so these tests pin that it actually revives the session.

describe("submitAccessCode", () => {
	async function expiredHarness() {
		const h = createHarness({ qrToken: null, refresh: { ok: false, status: 401 } });
		h.session.start();
		await h.timers.flush();
		expect(h.session.getState()).toBe("expired");
		expect(h.sockets).toHaveLength(0);
		return h;
	}

	it("a wrong code is rejected and NOT terminal — the user may type it again", async () => {
		const h = await expiredHarness();
		h.setExchange({ ok: false, status: 401 });

		await expect(h.session.submitAccessCode("nope")).resolves.toBe("rejected");
		expect(h.session.getState()).toBe("expired");
		expect(h.sockets).toHaveLength(0);

		h.setExchange({ ok: true, status: 200 });
		await expect(h.session.submitAccessCode("sesame")).resolves.toBe("ok");
		await h.timers.flush();
		expect(h.sockets).toHaveLength(1);
	});

	it("a destroyed session never revives", async () => {
		const h = await expiredHarness();
		h.setExchange({ ok: true, status: 200 });
		h.session.destroy();
		await expect(h.session.submitAccessCode("sesame")).resolves.toBe("network");
		expect(h.sockets).toHaveLength(0);
	});
});

// ── The bookmarked sign-in link (#code=…) ────────────────────────────
//
// The point of the link is "click the bookmark, you are in" — so the tests
// below pin the ORDER: a live cookie is never spent to use the code, and a bad
// code in an old bookmark still lands on the sign-in screen rather than looping.

describe("access code from a bookmarked link", () => {
	it("a stale code in an old bookmark ends on the sign-in screen, not in a loop", async () => {
		const h = createHarness({
			accessCode: "rotated-away",
			exchange: { ok: false, status: 401 },
			refresh: { ok: false, status: 401 },
		});
		h.session.start();
		await h.timers.flush();

		expect(h.onExpired).toHaveBeenCalledOnce();
		expect(h.onExpired.mock.calls[0][0]).toMatchObject({ reason: "link-code-rejected" });
		expect(exchangeCalls(h)).toHaveLength(1);
		expect(h.sockets).toHaveLength(0);
	});

	it("a QR token in the same URL still wins — it is one-time and must be spent fresh", async () => {
		const h = createHarness({
			qrToken: "qr",
			accessCode: "sesame",
			exchange: { ok: true, status: 200 },
		});
		h.session.start();
		await h.timers.flush();

		expect(exchangeCalls(h)).toHaveLength(1);
		expect(h.sockets).toHaveLength(1);
	});
});
