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
		expect(named("early-openai").renewalNamed).toBe("synthetic@example.com");
	});

	it("shares one renewal between the model list, four turns and two workers, and repeats no tool", () => {
		expect(named("early-list").calls).toEqual(["models 401 stale", "token 200 refresh-1", "models 200 fresh", "websocket 200 fresh"]);
		expect(named("concurrent")).toEqual({ outcomes: ["settled", "settled", "settled", "settled"], refreshes: ["token 200 refresh-1"], effects: 1, rotated: "refresh-2" });
		expect(named("rotated-elsewhere")).toMatchObject({ end: { outcome: "settled" }, refreshes: [] });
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

	it("never repeats a request once part of its reply arrived, and goes on after a finished tool without running it again", () => {
		const partial = named("partial");
		expect(partial.calls).toEqual(["websocket 200 stale"]);
		expect(partial.view.recovery).toMatchObject({ action: "review", failure: { phase: "during-reply" } });
		expect(partial.view.recovery).not.toHaveProperty("nothingRan");
		expect(partial.retried).toBeNull();
		expect(named("after-tool")).toMatchObject({ first: { outcome: "settled" }, effects: 1 });
	});

	it("sends on Codex's borrowed token only while it is good, never renews it, and goes on with a newer one of Codex's", () => {
		const borrowed = named("borrowed");
		expect(borrowed).toMatchObject({ first: { outcome: "settled" }, calls: ["websocket 200 codex-1"], ended: null, untouched: true, keptSecrets: [] });
		expect(borrowed.refused).toMatchObject({ outcome: "error", failure: { kind: "sign-in", borrowed: "codex", phase: "before-reply" } });
		expect(borrowed.refusedCalls).toEqual(["websocket 401 codex-1", "sse 401 codex-1"]);
		expect(borrowed.retried).toBe("settled");
		expect(borrowed.retriedCalls).toEqual(["sse 200 codex-2"]);
		// Minutes from its end nothing is sent: the message waits for a sign-in.
		expect(borrowed.expired).toMatchObject({ outcome: "error", failure: { kind: "sign-in", borrowed: "codex" } });
		expect(borrowed.expiredCalls).toEqual([]);
		expect(borrowed.view.recovery).toMatchObject({ action: "retry" });
	});

	it("lets no token reach a push, the ledger or the history", () => {
		const { found, scanned } = (observed as { leaks: { found: string[]; scanned: number } }).leaks;
		expect(found).toEqual([]);
		// Ledgers and sessions of some twenty cases: an empty scan would prove nothing.
		expect(scanned).toBeGreaterThan(60);
	});
});
