import { describe, expect, it, vi } from "vitest";
import { applyChatgptCatalogs, type CatalogModel, type CatalogRuntime, CHATGPT_CATALOG_RETRY_MS, CHATGPT_CATALOG_SOURCES, CODEX_MODELS_CLIENT_VERSION, type ChatgptCatalogState, fetchChatgptModels } from "../chatgpt-catalog";

const builtin: CatalogModel[] = [
	{ id: "gpt-5.6-sol", name: "GPT-5.6 Sol", contextWindow: 200_000 },
	{ id: "gpt-6.2-astra", name: "GPT-6.2 Astra", contextWindow: 400_000 },
	{ id: "gpt-6.2-sol", name: "GPT-6.2 Sol", contextWindow: 300_000 },
];

function jwt(claims: unknown): string {
	return `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;
}

const codexSource = CHATGPT_CATALOG_SOURCES.find((source) => source.provider === "openai-codex")!;
const openaiSource = CHATGPT_CATALOG_SOURCES.find((source) => source.provider === "openai")!;

const listed = (slug: string, extra: Record<string, unknown> = {}) => ({ slug, display_name: slug.toUpperCase(), visibility: "list", ...extra });

describe("fetchChatgptModels", () => {
	it("asks <base>/codex/models with the client version, the token and the account id", async () => {
		const token = jwt({ "https://api.openai.com/auth": { chatgpt_account_id: "acc-1" } });
		const fetchMock = vi.fn(async () => new Response(JSON.stringify({ models: [listed("gpt-6.3-astra")] })));
		const models = await fetchChatgptModels({ source: codexSource, baseUrl: "https://chatgpt.example/backend-api/", token, fetch: fetchMock as never });
		expect(models.map((model) => model.slug)).toEqual(["gpt-6.3-astra"]);
		const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe(`https://chatgpt.example/backend-api/codex/models?client_version=${CODEX_MODELS_CLIENT_VERSION}`);
		expect(init.headers).toMatchObject({ Authorization: `Bearer ${token}`, "chatgpt-account-id": "acc-1", originator: "pi" });
	});
});

describe("applyChatgptCatalogs", () => {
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

	it("on a failure uses the floor and does not ask again until the retry window has passed", async () => {
		const { runtime, registered } = fakeRuntime();
		const fetchMock = vi.fn(async () => new Response("down", { status: 503 }));
		const onError = vi.fn();
		const state: ChatgptCatalogState = {};
		let now = 1_000;
		await applyChatgptCatalogs(runtime, state, { refresh: true, fetch: fetchMock as never, now: () => now, onError });
		await applyChatgptCatalogs(runtime, state, { refresh: false, fetch: fetchMock as never, now: () => now, onError });
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(onError).toHaveBeenCalledTimes(1);
		expect(registered[registered.length - 1].map((model) => model.id)).toEqual(["gpt-5.6-sol", "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.3-astra"]);
		now += CHATGPT_CATALOG_RETRY_MS + 1;
		await applyChatgptCatalogs(runtime, state, { refresh: false, fetch: fetchMock as never, now: () => now, onError });
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});
});

/** What `GET https://api.openai.com/v1/models` answered a ChatGPT-subscription token on 2026-12-20: the Codex shape (modalities as observed: only 6.3 Astra's were recorded). */
const OPENAI_CHATGPT_ANSWER = {
	models: [
		{ slug: "gpt-6.3-astra", display_name: "GPT-6.3 Astra", visibility: "list", context_window: 272_000, max_context_window: 872_000, input_modalities: ["text", "image", "audio"] },
		{ slug: "gpt-6.2-astra", display_name: "GPT-6.2 Astra", visibility: "list", context_window: 272_000 },
		{ slug: "gpt-6.2-sol", display_name: "GPT-6.2 Sol", visibility: "list", context_window: 500_000 },
		{ slug: "gpt-reserve", display_name: "Reserve", visibility: "hide" },
		{ slug: "gpt-6.1-terra", display_name: "GPT-6.1 Terra", visibility: "list", context_window: 500_000 },
		{ slug: "gpt-6.1-sol", display_name: "GPT-6.1 Sol", visibility: "list", context_window: 500_000 },
		{ slug: "gpt-6-astra", display_name: "GPT-6 Astra", visibility: "list", context_window: 272_000 },
		{ slug: "gpt-6-sol", display_name: "GPT-6 Sol", visibility: "list", context_window: 272_000 },
		{ slug: "gpt-6-luna", display_name: "GPT-6 Luna", visibility: "list", context_window: 272_000 },
		{ slug: "gpt-5.6-sol", display_name: "GPT-5.6 Sol", visibility: "hide" },
		{ slug: "gpt-5.6-terra", display_name: "GPT-5.6 Terra", visibility: "hide" },
		{ slug: "gpt-5.6-luna", display_name: "GPT-5.6 Luna", visibility: "list", context_window: 272_000 },
		{ slug: "codex-auto-review", display_name: "Auto review", visibility: "hide" },
	],
};

describe("the openai ChatGPT-subscription sign-in", () => {
	const piOpenai: CatalogModel[] = [
		{ id: "gpt-5.5", name: "GPT-5.5", contextWindow: 400_000, input: ["text", "image"] },
		{ id: "gpt-6.2-astra", name: "GPT-6.2 Astra", contextWindow: 400_000, input: ["text", "image"] },
		{ id: "gpt-6.2-astra-healthcare", name: "GPT-6.2 Astra Healthcare", contextWindow: 400_000, input: ["text", "image"] },
		{ id: "gpt-6.1-terra", name: "GPT-6.1 Terra", contextWindow: 400_000, input: ["text", "image"] },
	];

	function openaiRuntime(type: "oauth" | "api_key", alsoCodex = false) {
		const registered: { provider: string; models: CatalogModel[] }[] = [];
		const runtime: CatalogRuntime = {
			listCredentials: async () => [{ providerId: "openai", type }, ...(alsoCodex ? [{ providerId: "openai-codex", type: "oauth" }] : [])],
			getProvider: (id) => ({ baseUrl: id === "openai" ? "https://api.openai.com/v1" : "https://chatgpt.example/backend-api" }),
			getModels: (id) => (id === "openai" ? piOpenai : builtin),
			getAuth: async () => ({ auth: { apiKey: "chatgpt-token" } }),
			registerProvider: (provider, config) => registered.push({ provider, models: config.models as CatalogModel[] }),
		};
		return { runtime, registered };
	}

	it("asks <openai base>/models with the token alone: no Codex account id, no originator", async () => {
		const fetchMock = vi.fn(async () => new Response(JSON.stringify(OPENAI_CHATGPT_ANSWER)));
		await fetchChatgptModels({ source: openaiSource, baseUrl: "https://api.openai.com/v1/", token: "chatgpt-token", fetch: fetchMock as never });
		const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe("https://api.openai.com/v1/models");
		expect(init.headers).toEqual({ Authorization: "Bearer chatgpt-token", Accept: "application/json" });
	});

	it("leaves an openai API key on pi's own list, untouched and unasked", async () => {
		const { runtime, registered } = openaiRuntime("api_key");
		const fetchMock = vi.fn(async () => new Response(JSON.stringify(OPENAI_CHATGPT_ANSWER)));
		await applyChatgptCatalogs(runtime, {}, { refresh: true, fetch: fetchMock as never });
		expect(fetchMock).not.toHaveBeenCalled();
		expect(registered).toEqual([]);
	});
});

