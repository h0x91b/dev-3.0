import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cappedModel, CONTEXT_CAP_TTL_MS, CONTEXT_CAPS_FILE, forgetContextCaps, readContextCaps, refusedWindow, writeContextCap } from "../context-cap";
import { oversizedError } from "../context-guard";

const KEY = "openai/gpt-6.3-astra";
const dir = () => mkdtempSync(join(tmpdir(), "context-cap-"));

describe("refusedWindow", () => {
	const sizes = { window: 600_000, refused: 300_000, accepted: 250_000 };

	it("takes the number the provider names, when it is below the window", () => {
		const named = (tokens: string) => refusedWindow(`This model's maximum context length is ${tokens} tokens. However, your messages resulted in 300000 tokens.`, sizes);
		expect(named("272000")).toBe(272_000);
		expect(named("400,000")).toBe(400_000);
		expect(named("600000")).toBeNull();
		expect(named("12")).toBeNull();
	});

	it("without a number falls back to the suggested 272k, but not under what a reply already used", () => {
		const unnamed = (over: object) => refusedWindow("Your input exceeds the context window of this model.", { ...sizes, ...over });
		expect(unnamed({})).toBe(272_000);
		expect(unnamed({ refused: 420_000, accepted: 390_000 })).toBe(390_000);
		// Refused below 272k: it proves nothing about a larger window.
		expect(unnamed({ refused: 150_000, accepted: 100_000 })).toBeNull();
		expect(unnamed({ window: 272_000 })).toBeNull();
	});
});

describe("the stored caps", () => {
	it("lower the model's window until they expire, and keep each other's age", () => {
		const account = dir();
		writeContextCap(account, KEY, 272_000, 1_000);
		writeContextCap(account, "openai-codex/gpt-6.3-astra", 300_000, 1_000 + CONTEXT_CAP_TTL_MS - 1);
		expect([...readContextCaps(account, 1_000 + CONTEXT_CAP_TTL_MS - 1).values()]).toEqual([272_000, 300_000]);
		expect([...readContextCaps(account, 1_000 + CONTEXT_CAP_TTL_MS).values()]).toEqual([300_000]);
		expect(readdirSync(account)).toEqual([CONTEXT_CAPS_FILE]);
		const model = { provider: "openai", id: "gpt-6.3-astra", contextWindow: 600_000 };
		expect(cappedModel(model, readContextCaps(account, 2_000)).contextWindow).toBe(272_000);
		expect(cappedModel({ ...model, contextWindow: 200_000 }, readContextCaps(account, 2_000)).contextWindow).toBe(200_000);
		expect(cappedModel({ ...model, id: "gpt-6.2-sol" }, readContextCaps(account, 2_000)).contextWindow).toBe(600_000);
	});

	it("are one account's, and go with its provider's sign-in", () => {
		const [first, second] = [dir(), dir()];
		writeContextCap(first, KEY, 272_000);
		writeContextCap(first, "openai-codex/gpt-6.3-astra", 300_000);
		expect(readContextCaps(second).size).toBe(0);
		forgetContextCaps(first, "openai");
		expect([...readContextCaps(first).keys()]).toEqual(["openai-codex/gpt-6.3-astra"]);
		forgetContextCaps(second, "openai");
		expect(readdirSync(second)).toEqual([]);
	});

	it("read a missing or damaged file as nothing learnt", () => {
		const account = dir();
		expect(readContextCaps(account).size).toBe(0);
		writeFileSync(join(account, CONTEXT_CAPS_FILE), "{ not json");
		expect(readContextCaps(account).size).toBe(0);
		writeFileSync(join(account, CONTEXT_CAPS_FILE), JSON.stringify({ [KEY]: { tokens: "272000", at: Date.now() }, other: null }));
		expect(readContextCaps(account).size).toBe(0);
	});
});

describe("oversizedError", () => {
	it("says what was too large, that nothing was sent and what to do", () => {
		expect(oversizedError(600_100, { name: "GPT-6.3 Astra", contextWindow: 600_000 }, true)).toBe(
			"This request is about 600k tokens. dev3 sends GPT-6.3 Astra at most 584k, to leave room for the answer, and compacting the conversation did not make enough room. Nothing was sent. Send a shorter message, or run /compact first.",
		);
		expect(oversizedError(600_100, { name: "GPT-6.3 Astra", contextWindow: 600_000 }, false)).toContain("automatic compaction is off");
	});
});
