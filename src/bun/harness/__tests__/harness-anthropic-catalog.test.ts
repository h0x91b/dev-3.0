import { describe, expect, it, vi } from "vitest";
import { type AnthropicCatalogState, anthropicUnlisted, applyAnthropicCatalog, applyAnthropicFloor } from "../anthropic-catalog";
import { CHATGPT_CATALOG_RETRY_MS, CHATGPT_CATALOG_TTL_MS } from "../chatgpt-catalog";

const builtin = [
	{ id: "claude-fable-5-2", name: "Claude Fable 5.2" },
	{ id: "claude-opus-5-5", name: "Claude Opus 5.5", contextWindow: 1_000_000, input: ["text", "image"] },
];

function runtime(over: { token?: string; credentials?: string[]; models?: typeof builtin } = {}) {
	return {
		listCredentials: async () => (over.credentials ?? ["anthropic"]).map((providerId) => ({ providerId })),
		getProvider: () => ({ baseUrl: "https://claude.example/" }),
		getModels: () => over.models ?? builtin,
		getAuth: async () => ({ auth: { apiKey: over.token ?? "sk-ant-api-x" } }),
		registerProvider: vi.fn(),
	};
}
const answers = (...ids: string[]) => vi.fn(async () => Response.json({ data: ids.map((id) => ({ id })) })) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
const added = (rt: ReturnType<typeof runtime>) => (rt.registerProvider.mock.calls[0]?.[1].models as { id: string }[] | undefined)?.map((model) => model.id);

describe("applyAnthropicCatalog", () => {
	it("adds Opus 5.6 as a copy of Opus 5.5 when the account's API lists it", async () => {
		const rt = runtime();
		const fetch = answers("claude-opus-5-6", "claude-opus-5-5");
		await applyAnthropicCatalog(rt, {}, { fetch });
		expect(rt.registerProvider).toHaveBeenCalledWith("anthropic", { models: [...builtin, { ...builtin[1], id: "claude-opus-5-6", name: "Claude Opus 5.6" }] });
		expect(fetch.mock.calls[0][0]).toBe("https://claude.example/v1/models?limit=1000");
		expect(fetch.mock.calls[0][1].headers).toMatchObject({ "x-api-key": "sk-ant-api-x" });
	});

	it("sends a subscription token as a bearer, never as a key", async () => {
		const fetch = answers("claude-opus-5-5");
		await applyAnthropicCatalog(runtime({ token: "sk-ant-oat01-x" }), {}, { fetch });
		const { headers } = fetch.mock.calls[0][1];
		expect(headers).toMatchObject({ Authorization: "Bearer sk-ant-oat01-x", "anthropic-beta": "oauth-2025-04-20" });
		expect(headers).not.toHaveProperty("x-api-key");
	});

	it("adds nothing when the account does not list it", async () => {
		const rt = runtime();
		await applyAnthropicCatalog(rt, {}, { fetch: answers("claude-opus-5-5") });
		expect(rt.registerProvider).not.toHaveBeenCalled();
	});

	it("asks nothing without a Claude sign-in", async () => {
		const fetch = answers("claude-opus-5-6");
		await applyAnthropicCatalog(runtime({ credentials: ["amazon-bedrock"] }), {}, { fetch });
		expect(fetch).not.toHaveBeenCalled();
	});

	it("tells which Claude models the account's list lacks, a dated id counting as the model", async () => {
		const state: AnthropicCatalogState = {};
		const rt = runtime();
		await applyAnthropicCatalog(rt, state, { fetch: answers("claude-fable-5-2", "claude-opus-5-6-20261221", "claude-opus-5-5-fast") });
		expect(added(rt)).toContain("claude-opus-5-6");
		const unlisted = (id: string, provider = "anthropic") => anthropicUnlisted(state, { provider, id });
		expect([unlisted("claude-opus-5-6"), unlisted("claude-fable-5-2"), unlisted("claude-opus-5-5"), unlisted("claude-opus-5-5", "amazon-bedrock")]).toEqual([false, false, true, false]);
	});

	it.each([
		["a denial", async () => new Response("", { status: 403 })],
		["an empty list", async () => Response.json({ data: [] })],
		["a body that is no list", async () => Response.json({ error: "x" })],
		["a timeout", async () => Promise.reject(new DOMException("timed out", "TimeoutError"))],
	])("knows nothing after %s, so no model counts as missing", async (_name, answer) => {
		const state: AnthropicCatalogState = {};
		const onError = vi.fn();
		const rt = runtime();
		await applyAnthropicCatalog(rt, state, { fetch: answer as unknown as typeof fetch, onError });
		expect(onError).toHaveBeenCalledTimes(1);
		expect(rt.registerProvider).not.toHaveBeenCalled();
		expect(anthropicUnlisted(state, { provider: "anthropic", id: "claude-opus-5-5" })).toBe(false);
	});

	it("adds nothing on a failure, backs off, and keeps a list it already read", async () => {
		const state: AnthropicCatalogState = {};
		const onError = vi.fn();
		const refused = vi.fn(async () => new Response("", { status: 403 })) as unknown as typeof fetch;
		let at = 1_000;
		const now = () => at;
		const failed = runtime();
		await applyAnthropicCatalog(failed, state, { fetch: refused, now, onError });
		await applyAnthropicCatalog(failed, state, { fetch: refused, now, onError });
		expect(refused).toHaveBeenCalledTimes(1);
		expect(onError).toHaveBeenCalledTimes(1);
		expect(failed.registerProvider).not.toHaveBeenCalled();
		at += CHATGPT_CATALOG_RETRY_MS + 1;
		await applyAnthropicCatalog(runtime(), state, { fetch: answers("claude-opus-5-6"), now });
		at += CHATGPT_CATALOG_TTL_MS + 1;
		const later = runtime();
		await applyAnthropicCatalog(later, state, { fetch: refused, now, onError });
		expect(added(later)).toContain("claude-opus-5-6");
	});
});

describe("applyAnthropicFloor", () => {
	it("resolves a picked Opus 5.6 for a turn without asking", () => {
		const rt = runtime();
		applyAnthropicFloor(rt);
		expect(added(rt)).toContain("claude-opus-5-6");
	});
});
