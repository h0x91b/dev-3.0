import { describe, expect, it, vi } from "vitest";
import {
	applyChatgptCatalogs,
	catalogFailureReason,
	type CatalogModel,
	type CatalogRuntime,
	CHATGPT_CATALOG_RETRY_MS,
	CHATGPT_CATALOG_SOURCES,
	CHATGPT_CATALOG_TTL_MS,
	CODEX_MODELS_CLIENT_VERSION,
	chatgptAccountId,
	chatgptProviderModels,
	type ChatgptCatalogState,
	fetchChatgptModels,
	parseChatgptModels,
} from "../chatgpt-catalog";
import { CODEX_MODEL_MIN_CLI_VERSION, isCliVersionAtLeast, parseCliVersion } from "../../../shared/agent-model-cli-requirements";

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

describe("parseChatgptModels", () => {
	it("keeps only listed models and reads the fields dev3 uses", () => {
		const models = parseChatgptModels({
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
		expect(() => parseChatgptModels({ data: [] })).toThrow(/no models array/);
	});
});

describe("chatgptAccountId", () => {
	it("reads the account id claim, and null for anything else", () => {
		expect(chatgptAccountId(jwt({ "https://api.openai.com/auth": { chatgpt_account_id: "acc-1" } }))).toBe("acc-1");
		expect(chatgptAccountId(jwt({}))).toBeNull();
		expect(chatgptAccountId("not-a-jwt")).toBeNull();
	});
});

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

	it("fails on an HTTP error instead of returning an empty list", async () => {
		const fetchMock = vi.fn(async () => new Response("no", { status: 401 }));
		await expect(fetchChatgptModels({ source: codexSource, baseUrl: "https://x", token: "t", fetch: fetchMock as never })).rejects.toThrow(/HTTP 401/);
	});
});

describe("chatgptProviderModels", () => {
	it("without a live list, adds the floor's models pi lacks to pi's own", () => {
		const models = chatgptProviderModels(builtin, null);
		expect(models?.map((model) => model.id)).toEqual(["gpt-5.6-sol", "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.3-astra"]);
		expect(models?.[models.length - 1]).toEqual({ id: "gpt-6.3-astra", name: "GPT-6.3 Astra", contextWindow: 600_000 });
		// Every other model keeps pi's own window.
		expect(models?.slice(0, 3)).toEqual(builtin);
	});

	it("without a live list and nothing missing, changes nothing", () => {
		expect(chatgptProviderModels([], null)).toBeNull();
	});

	it("without a live list, gives a GPT-6.3 Astra pi already ships dev3's window", () => {
		expect(chatgptProviderModels([...builtin, { id: "gpt-6.3-astra", name: "x", contextWindow: 272_000 }], null)).toEqual([...builtin, { id: "gpt-6.3-astra", name: "x", contextWindow: 600_000 }]);
	});

	it("takes the backend's suggested window for every model but GPT-6.3 Astra, and its lower maximum for that one", () => {
		const windows = (max?: number) =>
			chatgptProviderModels(builtin, ["gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.2-sol"].map((slug) => ({ slug, displayName: slug, contextWindow: 272_000, ...(max ? { maxContextWindow: max } : {}) })))?.map((model) => model.contextWindow);
		expect(windows()).toEqual([600_000, 272_000, 272_000]);
		expect(windows(872_000)).toEqual([600_000, 272_000, 272_000]);
		expect(windows(500_000)).toEqual([500_000, 272_000, 272_000]);
	});

	it("with a live list, offers exactly those models in the backend's order and drops the retired ones", () => {
		const models = chatgptProviderModels(builtin, [
			{ slug: "gpt-6.3-astra", displayName: "GPT-6.3 Astra (live)", contextWindow: 500_000 },
			{ slug: "gpt-6.2-sol", displayName: "ignored for a known model" },
			{ slug: "gpt-7-sol", displayName: "GPT-7 Sol" },
		]);
		expect(models).toEqual([
			{ id: "gpt-6.3-astra", name: "GPT-6.3 Astra (live)", contextWindow: 600_000 },
			{ id: "gpt-6.2-sol", name: "GPT-6.2 Sol", contextWindow: 300_000 },
			// Unknown to pi and the floor: a copy of the newest built-in of its tier.
			{ id: "gpt-7-sol", name: "GPT-7 Sol", contextWindow: 300_000 },
		]);
	});

	it("falls back to pi's list plus the floor when the live list is empty", () => {
		expect(chatgptProviderModels(builtin, [])?.map((model) => model.id)).toContain("gpt-6.3-astra");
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
	const answer = () => new Response(JSON.stringify({ models: [listed("gpt-6.3-astra")] }));

	it("does nothing for an account without a ChatGPT sign-in", async () => {
		const { runtime, registered } = fakeRuntime(false);
		const fetchMock = vi.fn(answer);
		await applyChatgptCatalogs(runtime, {}, { refresh: true, fetch: fetchMock as never });
		expect(fetchMock).not.toHaveBeenCalled();
		expect(registered).toEqual([]);
	});

	it("fetches once, reuses the list within the TTL, and asks again after it on a listing only", async () => {
		const { runtime, registered } = fakeRuntime();
		const fetchMock = vi.fn(answer);
		const state: ChatgptCatalogState = {};
		let now = 1_000;
		await applyChatgptCatalogs(runtime, state, { refresh: true, fetch: fetchMock as never, now: () => now });
		await applyChatgptCatalogs(runtime, state, { refresh: true, fetch: fetchMock as never, now: () => now });
		expect(fetchMock).toHaveBeenCalledTimes(1);
		now += CHATGPT_CATALOG_TTL_MS + 1;
		await applyChatgptCatalogs(runtime, state, { refresh: false, fetch: fetchMock as never, now: () => now });
		expect(fetchMock).toHaveBeenCalledTimes(1);
		await applyChatgptCatalogs(runtime, state, { refresh: true, fetch: fetchMock as never, now: () => now });
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(registered[registered.length - 1].map((model) => model.id)).toEqual(["gpt-6.3-astra"]);
	});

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
const OPENAI_LISTED = ["gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6.1-sol", "gpt-6-astra", "gpt-6-sol", "gpt-6-luna", "gpt-5.6-luna"];

describe("input from the backend's modalities (review 2705 B1)", () => {
	const known: CatalogModel[] = [
		{ id: "gpt-6.2-astra", name: "GPT-6.2 Astra", input: ["text", "image"] },
		{ id: "gpt-text", name: "GPT Text", input: ["text"] },
	];
	const live = (slug: string, inputModalities?: string[]) => ({ slug, displayName: slug, ...(inputModalities ? { inputModalities } : {}) });
	const inputOf = (models: CatalogModel[] | null, id: string) => models?.find((model) => model.id === id)?.input;

	it("never takes image away from a model pi lists with it", () => {
		expect(inputOf(chatgptProviderModels(known, [live("gpt-6.2-astra", ["text"])]), "gpt-6.2-astra")).toEqual(["text", "image"]);
	});

	it("adds image to a model pi knows only when the backend lists it", () => {
		expect(inputOf(chatgptProviderModels(known, [live("gpt-text", ["text", "image"])]), "gpt-text")).toEqual(["text", "image"]);
		expect(inputOf(chatgptProviderModels(known, [live("gpt-text", ["text", "audio"])]), "gpt-text")).toEqual(["text"]);
	});

	it("lets the backend decide alone for a model copied from a sibling", () => {
		expect(inputOf(chatgptProviderModels(known, [live("gpt-7-astra", ["text"])]), "gpt-7-astra")).toEqual(["text"]);
		expect(inputOf(chatgptProviderModels(known, [live("gpt-6.3-astra", ["text", "image"])]), "gpt-6.3-astra")).toEqual(["text", "image"]);
	});

	it("reads an empty modalities list like a missing one, so no model turns text-only", () => {
		const parsed = parseChatgptModels({ models: [listed("gpt-6.2-astra", { input_modalities: [] }), listed("gpt-7-astra", { input_modalities: [] })] });
		expect(parsed.every((model) => model.inputModalities === undefined)).toBe(true);
		const models = chatgptProviderModels(known, parsed);
		expect(inputOf(models, "gpt-6.2-astra")).toEqual(["text", "image"]);
		expect(inputOf(models, "gpt-7-astra")).toEqual(["text", "image"]);
	});
});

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

	it("parses the answer the OpenAI API gives that token: listed models only, in order, with their input", () => {
		const models = parseChatgptModels(OPENAI_CHATGPT_ANSWER);
		expect(models.map((model) => model.slug)).toEqual(OPENAI_LISTED);
		expect(models[0]).toEqual({ slug: "gpt-6.3-astra", displayName: "GPT-6.3 Astra", contextWindow: 272_000, maxContextWindow: 872_000, inputModalities: ["text", "image", "audio"] });
		expect(models.find((model) => model.slug === "gpt-6.1-terra")).toEqual({ slug: "gpt-6.1-terra", displayName: "GPT-6.1 Terra", contextWindow: 500_000 });
	});

	it("asks <openai base>/models with the token alone: no Codex account id, no originator", async () => {
		const fetchMock = vi.fn(async () => new Response(JSON.stringify(OPENAI_CHATGPT_ANSWER)));
		await fetchChatgptModels({ source: openaiSource, baseUrl: "https://api.openai.com/v1/", token: "chatgpt-token", fetch: fetchMock as never });
		const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe("https://api.openai.com/v1/models");
		expect(init.headers).toEqual({ Authorization: "Bearer chatgpt-token", Accept: "application/json" });
	});

	it("replaces pi's openai list with the account's own, taking the backend's window and input", async () => {
		const { runtime, registered } = openaiRuntime("oauth");
		const fetchMock = vi.fn(async () => new Response(JSON.stringify(OPENAI_CHATGPT_ANSWER)));
		await applyChatgptCatalogs(runtime, {}, { refresh: true, fetch: fetchMock as never });
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(registered).toHaveLength(1);
		expect(registered[0].provider).toBe("openai");
		expect(registered[0].models.map((model) => model.id)).toEqual(OPENAI_LISTED);
		expect(registered[0].models.some((model) => model.id.includes("healthcare"))).toBe(false);
		expect(registered[0].models[0]).toEqual({ id: "gpt-6.3-astra", name: "GPT-6.3 Astra", contextWindow: 600_000, input: ["text", "image"] });
		// Known to pi: pi's name and input stay, the backend's window wins.
		expect(registered[0].models.find((model) => model.id === "gpt-6.1-terra")).toEqual({ id: "gpt-6.1-terra", name: "GPT-6.1 Terra", contextWindow: 500_000, input: ["text", "image"] });
	});

	it("leaves an openai API key on pi's own list, untouched and unasked", async () => {
		const { runtime, registered } = openaiRuntime("api_key");
		const fetchMock = vi.fn(async () => new Response(JSON.stringify(OPENAI_CHATGPT_ANSWER)));
		await applyChatgptCatalogs(runtime, {}, { refresh: true, fetch: fetchMock as never });
		expect(fetchMock).not.toHaveBeenCalled();
		expect(registered).toEqual([]);
	});

	it("on a failure keeps pi's list plus the floor, and backs off like the Codex list", async () => {
		const { runtime, registered } = openaiRuntime("oauth");
		const fetchMock = vi.fn(async () => new Response("no", { status: 403 }));
		const onError = vi.fn();
		const state: ChatgptCatalogState = {};
		await applyChatgptCatalogs(runtime, state, { refresh: true, fetch: fetchMock as never, now: () => 1_000, onError });
		await applyChatgptCatalogs(runtime, state, { refresh: true, fetch: fetchMock as never, now: () => 2_000, onError });
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(catalogFailureReason(onError.mock.calls[0][0])).toBe("HTTP 403");
		expect(registered[0].models.map((model) => model.id)).toEqual([...piOpenai.map((model) => model.id), "gpt-6.3-astra"]);
	});

	it("keeps each sign-in's list apart when an account has both, and keeps the backend's input modalities", async () => {
		const { runtime, registered } = openaiRuntime("oauth", true);
		const fetchMock = vi.fn(async (url: string) =>
			new Response(JSON.stringify(url.includes("/codex/models") ? { models: [listed("gpt-6.2-sol")] } : OPENAI_CHATGPT_ANSWER)),
		);
		const state: ChatgptCatalogState = {};
		await applyChatgptCatalogs(runtime, state, { refresh: true, fetch: fetchMock as never });
		expect(fetchMock).toHaveBeenCalledTimes(2);
		const byProvider = new Map(registered.map((entry) => [entry.provider, entry.models]));
		expect(registered).toHaveLength(2);
		expect(byProvider.get("openai-codex")?.length).toBe(1);
		expect(byProvider.get("openai")?.length).toBe(OPENAI_LISTED.length);
		expect(state.openai.cache?.models[0].inputModalities).toEqual(["text", "image", "audio"]);
		// A subscription token may not send audio (400 subscription_sharing_unsupported_capability): nothing offers it.
		expect(byProvider.get("openai")?.[0].input).toEqual(["text", "image"]);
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
