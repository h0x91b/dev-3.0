import { beforeAll, describe, expect, it } from "vitest";
import { IN_MEMORY_LIMIT_MS, runScenarioInMemory } from "../fixtures/in-memory";

let observed: unknown;
beforeAll(async () => {
	observed = await runScenarioInMemory("provider-auth");
}, IN_MEMORY_LIMIT_MS);

describe("a sign-in the provider rejects, on the real host and worker", () => {
	interface Failure { kind: string; phase: string; renewal?: string; transport?: string; credential: string; status?: number; retryAt?: string }
	interface End { outcome: string; error: string | null; failure: Failure | null; recorded: Failure | null }
	interface View { recovery: { action: string; failure?: Failure; nothingRan?: boolean } | null; users: number; failed: { failure: Failure | null }[] }
	interface Case { first: End; calls: string[]; view: View; retried?: string | null; last?: View }
	const all = () => observed as Record<string, Case> & Record<string, any>;
	const named = (name: string): Case & Record<string, any> => all()[name];

	it("ran every case to its end", () => {
		for (const [name, result] of Object.entries(all())) expect(result, name).not.toHaveProperty("threw");
	});

	it("renews a token revoked before its stored expiry once, sends the message again and stays on the WebSocket", () => {
		const { first, calls, second, after, view, rotated } = named("early");
		expect(first).toMatchObject({ outcome: "settled", error: null, failure: null });
		expect(calls).toEqual(["websocket 401 stale", "sse 401 stale", "token 200 refresh-1", "websocket 200 fresh"]);
		expect(second.outcome).toBe("settled");
		expect(after).toEqual(["websocket 200 fresh"]);
		expect(view).toEqual({ recovery: null, users: 2, failed: [] });
		expect(rotated).toBe("refresh-2");
		expect(named("early-openai").calls).toEqual(["sse 401 stale", "token 200 refresh-1", "sse 200 fresh"]);
	});

	it("renews a sign-in for image generation once across workers, only when it is about to run out", () => {
		expect(named("renew-sign-in")).toMatchObject({ good: true, untouched: [], ready: [true, true], renewed: { calls: ["token 200 refresh-1"], access: "fresh", refresh: "refresh-2" }, refused: false });
	});

	it("shares one renewal between the model list, four turns and two workers, and repeats no tool", () => {
		expect(named("early-list").calls).toEqual(["models 401 stale", "token 200 refresh-1", "models 200 fresh", "websocket 200 fresh"]);
		expect(named("concurrent")).toEqual({ outcomes: ["settled", "settled", "settled", "settled"], refreshes: ["token 200 refresh-1"], effects: 1, rotated: "refresh-2" });
		expect(named("rotated-elsewhere")).toMatchObject({ end: { outcome: "settled" }, refreshes: [] });
	});

	it("tells a refused sign-in at once, in the ledger, in the history and to another window alike, and Retry works after signing in", () => {
		const { first, view, reloaded, again, retried, last, attention } = named("refused");
		const failure = { kind: "sign-in", provider: "openai-codex", credential: "oauth", status: 401, phase: "before-reply", transport: "websocket, then sse", renewal: "refused" };
		expect(first).toMatchObject({ outcome: "error", failure, recorded: failure });
		expect(view).toMatchObject({ recovery: { action: "retry", nothingRan: true, failure }, failed: [{ failure }] });
		expect(reloaded).toEqual(view);
		// The spent refresh token is not offered again.
		expect(again.some((call: string) => call.startsWith("token"))).toBe(false);
		expect(retried).toBe("settled");
		expect(last?.recovery).toBeNull();
		expect(attention[0]).toMatchObject({ failure: { kind: "sign-in" } });
	});

	it("offers Retry for a delivered message and for one whose picture pi made smaller, and stores neither twice", () => {
		for (const name of ["delivered", "resized-image"]) {
			const { view, retried, last } = named(name);
			expect(view.recovery, name).toMatchObject({ action: "retry", nothingRan: true });
			expect(retried, name).toBe("settled");
			expect(last, name).toMatchObject({ recovery: null, users: 1 });
		}
	});

	it("keeps a sign-in service that is down apart from one that refused", () => {
		const down = named("refresh-down");
		expect(down.first.failure).toMatchObject({ kind: "renewal", renewal: "unavailable" });
		expect(down.retried).toBe("settled");
		expect(named("expired").first.failure).toMatchObject({ kind: "sign-in", renewal: "refused" });
		expect(named("expired").calls).toEqual(["token 400 refresh-1"]);
	});

	it("never sends the message on another account or an API key by itself", () => {
		expect(named("other-account")).toMatchObject({ first: { failure: { kind: "account-changed" } }, calls: ["websocket 401 stale", "sse 401 stale"] });
		expect(named("became-key")).toMatchObject({ first: { failure: { kind: "account-changed" } }, calls: ["sse 401 stale"] });
		expect(named("rejected-key")).toMatchObject({ first: { failure: { kind: "sign-in", credential: "api_key" } }, calls: ["sse 401 sk-dead"] });
	});

	it("stops after one renewal when the new token is rejected too", () => {
		const { first, calls } = named("always-401");
		expect(calls).toEqual(["websocket 401 stale", "sse 401 stale", "token 200 refresh-1", "websocket 401 dud", "sse 401 dud"]);
		expect(first.failure).toMatchObject({ kind: "sign-in", renewal: "accepted" });
	});

	it("tells access, a rate limit and a used-up plan apart, renews for none, and gives the time only the provider gave", () => {
		expect(named("denied")).toMatchObject({ first: { failure: { kind: "access", status: 403 } }, refreshes: [] });
		const limited = named("rate-limit");
		expect(limited.first.failure).toMatchObject({ kind: "rate-limit", status: 429, retryAt: expect.any(String) });
		expect(limited.calls).toEqual(["websocket 429 stale", "sse 429 stale"]);
		const used = named("usage-limit");
		expect(used.first.failure).toMatchObject({ kind: "usage-limit", retryAt: used.resetsAt });
	});

	it("never repeats a request once part of its reply arrived, and goes on after a finished tool without running it again", () => {
		const partial = named("partial");
		expect(partial.calls).toEqual(["websocket 200 stale"]);
		expect(partial.view.recovery).toMatchObject({ action: "review", failure: { phase: "during-reply" } });
		expect(partial.view.recovery).not.toHaveProperty("nothingRan");
		expect(partial.retried).toBeNull();
		expect(named("after-tool")).toMatchObject({ first: { outcome: "settled" }, effects: 1 });
	});

	it("lists the account's models again as soon as it is signed in, without waiting out the retry window", () => {
		expect(named("models")).toMatchObject({ calls: ["models 401 stale", "token 200 refresh-1", "models 200 fresh"], unconfirmed: 0 });
		expect(named("models-after-sign-in")).toMatchObject({ backedOff: [], after: 0, asked: ["models 200 fresh"] });
	});

	it("lets a chat in another worker go on once a neighbour renewed the token both held, though the tokens name no account", () => {
		const { ends, calls, workers, tokensInFile } = named("two-workers");
		expect(workers).toBe(2);
		expect(ends).toEqual([expect.objectContaining({ outcome: "settled", failure: null }), expect.objectContaining({ outcome: "settled", failure: null })]);
		expect(calls.filter((call: string) => call === "sse 401 old")).toHaveLength(2);
		expect(calls.filter((call: string) => call.startsWith("token"))).toEqual(["token 200 refresh-1"]);
		expect(tokensInFile).toEqual([]);
	});

	it("lets no token reach a push, the ledger or the history", () => {
		const { found, scanned } = (observed as { leaks: { found: string[]; scanned: number } }).leaks;
		expect(found).toEqual([]);
		// Ledgers and sessions of some twenty cases: an empty scan would prove nothing.
		expect(scanned).toBeGreaterThan(60);
	});
});
