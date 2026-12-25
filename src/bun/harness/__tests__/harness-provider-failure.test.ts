import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessTranscriptMessage } from "../../../shared/harness-conversation";
import { type HarnessProviderFailure, providerFailureDetails, readProviderFailure } from "../../../shared/harness-provider-failure";
import { askWithRenewal } from "../chatgpt-catalog";
import type { LedgerRecord } from "../ledger";
import type { CatalogAuth } from "../provider-auth";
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
});
