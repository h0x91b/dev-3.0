import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessTranscriptMessage } from "../../../shared/harness-conversation";
import { type HarnessProviderFailure, PROVIDER_FAILURE_KINDS, providerFailureDetails, readProviderFailure } from "../../../shared/harness-provider-failure";
import { harnessTurnFailure } from "../board";
import { askWithRenewal, listBacksOff } from "../chatgpt-catalog";
import type { LedgerRecord } from "../ledger";
import type { CatalogAuth } from "../provider-auth";
import { failureOf } from "../provider-auth";
import { recoveryFor, saveInput } from "../recovery";

const rejected: HarnessProviderFailure = { kind: "sign-in", provider: "openai-codex", credential: "oauth", status: 401, phase: "before-reply", transport: "websocket, then sse", renewal: "refused" };

describe("the stored failure", () => {
	it("keeps the known fields and drops everything else, whatever was put beside them", () => {
		const dirty = { ...rejected, token: "secret-token", message: "raw body", retryAt: "2026-12-23T18:00:00Z" };
		expect(readProviderFailure(dirty)).toEqual({ ...rejected, retryAt: "2026-12-23T18:00:00.000Z" });
		expect(providerFailureDetails(readProviderFailure(dirty)!)).toBe(
			["failure: sign-in", "provider: openai-codex", "credential: oauth", "http status: 401", "phase: before-reply", "transport: websocket, then sse", "sign-in renewal: refused", "retry at: 2026-12-23T18:00:00.000Z"].join("\n"),
		);
	});

	it("reads free text in a known field as unknown", () => {
		expect(readProviderFailure({ ...rejected, transport: "secret", renewal: "secret", status: "secret", retryAt: "secret" })).toEqual({ kind: "sign-in", provider: "openai-codex", credential: "oauth", phase: "before-reply" });
		for (const bad of [null, "sign-in", {}, { ...rejected, kind: "expired" }, { ...rejected, provider: "https://user@host/path" }]) expect(readProviderFailure(bad)).toBeUndefined();
	});

	it("is the newest one dev3 noted on the reply", () => {
		const note = (details: unknown) => ({ type: "dev3_provider_failure", details });
		expect(failureOf({ diagnostics: [note({ ...rejected, kind: "renewal" }), { type: "other" }, note(rejected)] })).toEqual(rejected);
		expect(failureOf({ diagnostics: [{ type: "provider_transport_failure", details: rejected }] })).toBeUndefined();
	});
});

describe("the board's reason", () => {
	it("names each kind in dev3's words, never the provider's text", () => {
		const reasons = PROVIDER_FAILURE_KINDS.map((kind) => harnessTurnFailure({ kind: "ended", outcome: "error", error: "raw provider body", failure: { ...rejected, kind } }));
		expect(new Set(reasons).size).toBe(PROVIDER_FAILURE_KINDS.length);
		for (const reason of reasons) expect(reason).not.toContain("raw provider body");
	});
});

describe("what a refused run may offer", () => {
	const runId = "r";
	let dir = "";
	beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "refused-")); });
	afterEach(() => rmSync(dir, { recursive: true, force: true }));
	const at = new Date().toISOString();
	const user: HarnessTranscriptMessage = { id: "u", at, role: "user", text: "stored text" };
	const refusedReply: HarnessTranscriptMessage = { id: "a", at, role: "assistant", blocks: [], error: "401" };
	const plan = (over: { start?: object; end?: object; extra?: LedgerRecord[]; messages?: HarnessTranscriptMessage[]; input?: string } = {}) => {
		const checkpoint = saveInput(dir, { text: over.input ?? "stored text", images: [], pastes: [] }, "binding", at);
		return recoveryFor(dir, [
			{ type: "run-start", at, runId, instance: "old", pid: -1, checkpoint, ...over.start } as LedgerRecord,
			...(over.extra ?? []),
			{ type: "run-end", at, runId, outcome: "error", error: "401", failure: rejected, ...over.end } as LedgerRecord,
		], over.messages ?? [user, refusedReply]);
	};

	it("offers the user a Retry and says nothing ran, but never sends it by itself", () => {
		expect(plan()).toMatchObject({ view: { action: "retry", reason: "auth", nothingRan: true, failure: rejected }, plan: { automatic: false } });
		for (const over of [{ start: { inbox: ["n1"] } }, { input: "what pi stored with a note" }]) expect(plan(over)).toMatchObject({ view: { action: "retry" }, plan: { automatic: false, untouched: true } });
	});

	it("asks for a review once anything was answered, or the run did not end in order", () => {
		const said: HarnessTranscriptMessage = { ...refusedReply, blocks: [{ kind: "text", text: "Half" }] } as HarnessTranscriptMessage;
		expect(plan({ messages: [user, said], end: { failure: { ...rejected, phase: "during-reply" } } })?.view).toEqual({ runId, action: "review", reason: "auth", retries: 0, failure: { ...rejected, phase: "during-reply" } });
		expect(plan({ start: { inbox: ["n1"] }, end: { stopCause: "worker-stopped" } })?.view).not.toHaveProperty("nothingRan");
		expect(plan({ start: { inbox: ["n1"], reviewOnly: true } })?.view.action).toBe("review");
	});

	it("leaves a run with no known reason as it was", () => {
		expect(plan({ start: { inbox: ["n1"] }, end: { failure: undefined } })?.view).toMatchObject({ action: "review", reason: "auth" });
	});
});

describe("a model list and a rejected token", () => {
	const auth = (over: Partial<CatalogAuth> = {}): CatalogAuth => ({ stored: async () => "old", ready: async () => true, renew: async () => "new", ...over });
	const ask = (good: string, status = 401) => vi.fn(async (token: string) => {
		if (token !== good) throw new Error(`ChatGPT model list: HTTP ${status}`);
		return "listed";
	});

	it("asks once more with the renewed token, and only after a 401", async () => {
		const renewed = ask("new");
		await expect(askWithRenewal("p", "old", auth(), renewed)).resolves.toBe("listed");
		expect(renewed.mock.calls).toEqual([["old"], ["new"]]);
		const denied = ask("new", 403);
		await expect(askWithRenewal("p", "old", auth(), denied)).rejects.toThrow("HTTP 403");
		expect(denied).toHaveBeenCalledTimes(1);
		const useless = ask("never");
		await expect(askWithRenewal("p", "old", auth(), useless)).rejects.toThrow("HTTP 401");
		expect(useless).toHaveBeenCalledTimes(2);
		await expect(askWithRenewal("p", "old", auth({ renew: async () => undefined }), ask("new"))).rejects.toThrow("HTTP 401");
	});

	it("waits out a failure only while the token that failed is the stored one", async () => {
		const state = { failedAt: 1_000, failedToken: "old" };
		expect(await listBacksOff("p", state, 2_000, auth())).toBe(true);
		expect(await listBacksOff("p", state, 2_000, auth({ stored: async () => "new" }))).toBe(false);
		expect(await listBacksOff("p", {}, 2_000, auth())).toBe(false);
	});
});
