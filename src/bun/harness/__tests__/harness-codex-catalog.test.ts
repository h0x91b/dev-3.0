import { describe, expect, it, vi } from "vitest";
import {
	applyCodexCatalog,
	catalogFailureReason,
	type CatalogModel,
	type CatalogRuntime,
	CODEX_CATALOG_RETRY_MS,
	CODEX_CATALOG_TTL_MS,
	CODEX_MODELS_CLIENT_VERSION,
	chatgptAccountId,
	codexProviderModels,
	type CodexCatalogState,
	fetchCodexModels,
	parseCodexModels,
} from "../codex-catalog";
import { CODEX_MODEL_MIN_CLI_VERSION, isCliVersionAtLeast, parseCliVersion } from "../../../shared/agent-model-cli-requirements";

const builtin: CatalogModel[] = [
	{ id: "gpt-5.6-sol", name: "GPT-5.6 Sol", contextWindow: 200_000 },
	{ id: "gpt-6.2-astra", name: "GPT-6.2 Astra", contextWindow: 400_000 },
	{ id: "gpt-6.2-sol", name: "GPT-6.2 Sol", contextWindow: 300_000 },
];

function jwt(claims: unknown): string {
	return `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;
}

const listed = (slug: string, extra: Record<string, unknown> = {}) => ({ slug, display_name: slug.toUpperCase(), visibility: "list", ...extra });

describe("parseCodexModels", () => {
	it("keeps only listed models and reads the fields dev3 uses", () => {
		const models = parseCodexModels({
			models: [
				listed("gpt-6.3-astra", { context_window: 500_000 }),
				listed("gpt-6.2-sol", { display_name: "" }),
				{ slug: "gpt-hidden", display_name: "Hidden", visibility: "hide" },
				{ slug: "gpt-none", visibility: "none" },
				{ display_name: "no slug", visibility: "list" },
				null,
			],
		});
		expect(models).toEqual([
			{ slug: "gpt-6.3-astra", displayName: "GPT-6.3-ASTRA", contextWindow: 500_000 },
			{ slug: "gpt-6.2-sol", displayName: "gpt-6.2-sol" },
		]);
	});

	it("refuses an answer without a models array", () => {
		expect(() => parseCodexModels({ data: [] })).toThrow(/no models array/);
	});
});

describe("chatgptAccountId", () => {
	it("reads the account id claim, and null for anything else", () => {
		expect(chatgptAccountId(jwt({ "https://api.openai.com/auth": { chatgpt_account_id: "acc-1" } }))).toBe("acc-1");
		expect(chatgptAccountId(jwt({}))).toBeNull();
		expect(chatgptAccountId("not-a-jwt")).toBeNull();
	});
});

describe("fetchCodexModels", () => {
	it("asks <base>/codex/models with the client version, the token and the account id", async () => {
		const token = jwt({ "https://api.openai.com/auth": { chatgpt_account_id: "acc-1" } });
		const fetchMock = vi.fn(async () => new Response(JSON.stringify({ models: [listed("gpt-6.3-astra")] })));
		const models = await fetchCodexModels({ baseUrl: "https://chatgpt.example/backend-api/", token, fetch: fetchMock as never });
		expect(models.map((model) => model.slug)).toEqual(["gpt-6.3-astra"]);
		const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe(`https://chatgpt.example/backend-api/codex/models?client_version=${CODEX_MODELS_CLIENT_VERSION}`);
		expect(init.headers).toMatchObject({ Authorization: `Bearer ${token}`, "chatgpt-account-id": "acc-1", originator: "pi" });
	});

	it("fails on an HTTP error instead of returning an empty list", async () => {
		const fetchMock = vi.fn(async () => new Response("no", { status: 401 }));
		await expect(fetchCodexModels({ baseUrl: "https://x", token: "t", fetch: fetchMock as never })).rejects.toThrow(/HTTP 401/);
	});
});

describe("codexProviderModels", () => {
	it("without a live list, adds the floor's models pi lacks to pi's own", () => {
		const models = codexProviderModels(builtin, null);
		expect(models?.map((model) => model.id)).toEqual(["gpt-5.6-sol", "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.3-astra"]);
		expect(models?.[models.length - 1]).toEqual({ id: "gpt-6.3-astra", name: "GPT-6.3 Astra", contextWindow: 400_000 });
	});

	it("without a live list and nothing missing, changes nothing", () => {
		expect(codexProviderModels([...builtin, { id: "gpt-6.3-astra", name: "x" }], null)).toBeNull();
		expect(codexProviderModels([], null)).toBeNull();
	});

	it("with a live list, offers exactly those models in the backend's order and drops the retired ones", () => {
		const models = codexProviderModels(builtin, [
			{ slug: "gpt-6.3-astra", displayName: "GPT-6.3 Astra (live)", contextWindow: 500_000 },
			{ slug: "gpt-6.2-sol", displayName: "ignored for a known model" },
			{ slug: "gpt-7-sol", displayName: "GPT-7 Sol" },
		]);
		expect(models).toEqual([
			{ id: "gpt-6.3-astra", name: "GPT-6.3 Astra (live)", contextWindow: 500_000 },
			{ id: "gpt-6.2-sol", name: "GPT-6.2 Sol", contextWindow: 300_000 },
			// Unknown to pi and the floor: a copy of the newest built-in of its tier.
			{ id: "gpt-7-sol", name: "GPT-7 Sol", contextWindow: 300_000 },
		]);
	});

	it("falls back to pi's list plus the floor when the live list is empty", () => {
		expect(codexProviderModels(builtin, [])?.map((model) => model.id)).toContain("gpt-6.3-astra");
	});
});

describe("applyCodexCatalog", () => {
	function fakeRuntime(signedIn = true) {
		const registered: CatalogModel[][] = [];
		const runtime: CatalogRuntime = {
			listCredentials: async () => (signedIn ? [{ providerId: "openai-codex" }] : [{ providerId: "fake" }]),
			getProvider: () => ({ baseUrl: "https://chatgpt.example/backend-api" }),
			getModels: () => builtin,
			getAuth: async () => ({ auth: { apiKey: "token" } }),
			registerProvider: (_id, config) => registered.push(config.models as CatalogModel[]),
		};
		return { runtime, registered };
	}
	const answer = () => new Response(JSON.stringify({ models: [listed("gpt-6.3-astra")] }));

	it("does nothing for an account without a ChatGPT sign-in", async () => {
		const { runtime, registered } = fakeRuntime(false);
		const fetchMock = vi.fn(answer);
		await applyCodexCatalog(runtime, { cache: null }, { refresh: true, fetch: fetchMock as never });
		expect(fetchMock).not.toHaveBeenCalled();
		expect(registered).toEqual([]);
	});

	it("fetches once, reuses the list within the TTL, and asks again after it on a listing only", async () => {
		const { runtime, registered } = fakeRuntime();
		const fetchMock = vi.fn(answer);
		const state: CodexCatalogState = { cache: null };
		let now = 1_000;
		await applyCodexCatalog(runtime, state, { refresh: true, fetch: fetchMock as never, now: () => now });
		await applyCodexCatalog(runtime, state, { refresh: true, fetch: fetchMock as never, now: () => now });
		expect(fetchMock).toHaveBeenCalledTimes(1);
		now += CODEX_CATALOG_TTL_MS + 1;
		await applyCodexCatalog(runtime, state, { refresh: false, fetch: fetchMock as never, now: () => now });
		expect(fetchMock).toHaveBeenCalledTimes(1);
		await applyCodexCatalog(runtime, state, { refresh: true, fetch: fetchMock as never, now: () => now });
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(registered[registered.length - 1].map((model) => model.id)).toEqual(["gpt-6.3-astra"]);
	});

	it("on a failure uses the floor and does not ask again until the retry window has passed", async () => {
		const { runtime, registered } = fakeRuntime();
		const fetchMock = vi.fn(async () => new Response("down", { status: 503 }));
		const onError = vi.fn();
		const state: CodexCatalogState = { cache: null };
		let now = 1_000;
		await applyCodexCatalog(runtime, state, { refresh: true, fetch: fetchMock as never, now: () => now, onError });
		await applyCodexCatalog(runtime, state, { refresh: false, fetch: fetchMock as never, now: () => now, onError });
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(onError).toHaveBeenCalledTimes(1);
		expect(registered[registered.length - 1].map((model) => model.id)).toEqual(["gpt-5.6-sol", "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.3-astra"]);
		now += CODEX_CATALOG_RETRY_MS + 1;
		await applyCodexCatalog(runtime, state, { refresh: false, fetch: fetchMock as never, now: () => now, onError });
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});
});

describe("CODEX_MODELS_CLIENT_VERSION (review 2661 N5)", () => {
	it("is the newest client version any known Codex model needs, so the backend hides none of them", () => {
		const needed = Object.values(CODEX_MODEL_MIN_CLI_VERSION)
			.flatMap((version) => (version ? [parseCliVersion(version)] : []))
			.filter((version) => version !== null);
		const newest = needed.reduce((max, version) => (isCliVersionAtLeast(version, max) ? version : max));
		const ours = parseCliVersion(CODEX_MODELS_CLIENT_VERSION);
		expect(ours).toEqual(newest);
	});
});

describe("catalogFailureReason (review 2661 N3)", () => {
	it("keeps an HTTP status and known causes, and only the class of anything else", () => {
		expect(catalogFailureReason(new Error("ChatGPT model list: HTTP 401"))).toBe("HTTP 401");
		expect(catalogFailureReason(new Error("ChatGPT model list: no models array"))).toBe("unexpected answer");
		expect(catalogFailureReason(new Error("ChatGPT model list: the account has no usable sign-in"))).toBe("no usable sign-in");
		const network = new TypeError("fetch failed: https://chatgpt.com/backend-api/codex/models?token=secret");
		expect(catalogFailureReason(network)).toBe("TypeError");
		expect(catalogFailureReason("boom")).toBe("string");
	});
});
