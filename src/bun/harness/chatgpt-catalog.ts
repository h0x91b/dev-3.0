/**
 * The model list of a ChatGPT sign-in on a dev3 account, from the provider itself (H8 item 2).
 *
 * pi's own catalog is what pi-ai shipped with, and the pi.dev overlay stays off (`privacy.ts`). So the account asks
 * the backend it already talks to for the models it may use. Two sign-ins carry a ChatGPT subscription:
 * - `openai-codex`: the ChatGPT backend, asked the way the Codex CLI does
 *   (codex-rs `codex-api/src/endpoint/models.rs`: `GET <base>/codex/models?client_version=…`);
 * - `openai` signed in with ChatGPT (an OAuth credential): `GET <base>/models` on the OpenAI API, which answers that
 *   token in the same Codex shape. An `openai` API key keeps pi's list untouched.
 * Both answer `{ models: ModelInfo[] }`. When asking fails, `CHATGPT_FLOOR_MODELS` adds what dev3 knows pi's catalog lacks.
 * Decision: `decisions/2026/12/18/harness-account-models.md`.
 */

import { CHATGPT_ASTRA_ID, CHATGPT_ASTRA_WINDOW } from "../../shared/harness-context-limits";
import type { CatalogAuth } from "./provider-auth";

export const CODEX_PROVIDER = "openai-codex";
export const OPENAI_PROVIDER = "openai";

/**
 * Sent as `client_version`: the backend hides a model whose `minimal_client_version` is newer. The highest version any
 * model in `agent-model-cli-requirements.ts` needs, so every model dev3 knows of is offered.
 */
export const CODEX_MODELS_CLIENT_VERSION = "0.177.0";

const FETCH_TIMEOUT_MS = 8_000;
/** How long a fetched list is reused before the next listing asks again. */
export const CHATGPT_CATALOG_TTL_MS = 60 * 60 * 1000;
/** After a failed request, how long nothing asks again: offline, every turn would otherwise wait out the timeout. */
export const CHATGPT_CATALOG_RETRY_MS = 5 * 60 * 1000;
const JWT_CLAIM_PATH = "https://api.openai.com/auth";

export interface ChatgptModel {
	slug: string;
	displayName: string;
	/** The window the backend suggests. */
	contextWindow?: number;
	/** The largest window it says the model takes, where it says so. */
	maxContextWindow?: number;
	/**
	 * The backend's `input_modalities`, as it sent them. Its "audio" is not what a subscription token may send: on the
	 * ChatGPT-subscription route `/v1/responses` refuses audio input (400 `subscription_sharing_unsupported_capability`),
	 * so no audio flag is derived from it here.
	 */
	inputModalities?: string[];
}

/** pi's chat model definition, as far as this module reads and writes it. */
export interface CatalogModel {
	id: string;
	name: string;
	contextWindow?: number;
	input?: string[];
}

/** Models dev3 knows pi's built-in catalog lacks: each copies a built-in sibling and overrides what differs. */
export const CHATGPT_FLOOR_MODELS: readonly { id: string; name: string; from: string }[] = [
	{ id: "gpt-6.3-astra", name: "GPT-6.3 Astra", from: "gpt-6.2-astra" },
];

/** One provider whose ChatGPT sign-in can list its own models. */
export interface ChatgptCatalogSource {
	provider: string;
	/** Only an OAuth credential gets the live list; an API key keeps pi's list as it is. */
	oauthOnly: boolean;
	modelsUrl(baseUrl: string): string;
	headers(token: string): Record<string, string>;
}

export const CHATGPT_CATALOG_SOURCES: readonly ChatgptCatalogSource[] = [
	{
		provider: CODEX_PROVIDER,
		oauthOnly: false,
		modelsUrl: (baseUrl) => `${baseUrl}/codex/models?client_version=${CODEX_MODELS_CLIENT_VERSION}`,
		headers: (token) => {
			const accountId = chatgptAccountId(token);
			// Like pi's own Codex requests: the backend expects an originator; it is not attribution.
			return { originator: "pi", ...(accountId ? { "chatgpt-account-id": accountId } : {}) };
		},
	},
	{ provider: OPENAI_PROVIDER, oauthOnly: true, modelsUrl: (baseUrl) => `${baseUrl}/models`, headers: () => ({}) },
];

/**
 * Why a listing failed, safe for the log: an HTTP status, a known cause, or the error's class name. Never its message,
 * which could carry a URL (review 2661 N3).
 */
export function catalogFailureReason(error: unknown): string {
	const message = error instanceof Error ? error.message : "";
	const status = message.match(/^(?:ChatGPT|Anthropic) model list: (HTTP \d{3})$/);
	if (status) return status[1];
	if (message === "ChatGPT model list: no models array" || message === "Anthropic model list: no data array") return "unexpected answer";
	if (/^(?:ChatGPT|Anthropic) model list: the account has no usable sign-in$/.test(message)) return "no usable sign-in";
	return error instanceof Error ? error.name : typeof error;
}

/** The listed models of a Codex-shaped answer; anything malformed is left out, never guessed. */
export function parseChatgptModels(body: unknown): ChatgptModel[] {
	const models = (body as { models?: unknown })?.models;
	if (!Array.isArray(models)) throw new Error("ChatGPT model list: no models array");
	const out: ChatgptModel[] = [];
	for (const entry of models as Record<string, unknown>[]) {
		if (!entry || typeof entry.slug !== "string" || !entry.slug) continue;
		// `hide` and `none` are models the account must not be offered (codex-rs `ModelVisibility`).
		if (entry.visibility !== "list") continue;
		const positive = (value: unknown) => (typeof value === "number" && value > 0 ? value : undefined);
		const contextWindow = positive(entry.context_window);
		const maxContextWindow = positive(entry.max_context_window);
		const modalities = Array.isArray(entry.input_modalities) ? entry.input_modalities.filter((m): m is string => typeof m === "string") : null;
		out.push({
			slug: entry.slug,
			displayName: typeof entry.display_name === "string" && entry.display_name ? entry.display_name : entry.slug,
			...(contextWindow ? { contextWindow } : {}),
			...(maxContextWindow ? { maxContextWindow } : {}),
			// An empty list says nothing: read like a missing one, never as "text only".
			...(modalities?.length ? { inputModalities: modalities } : {}),
		});
	}
	return out;
}

/** The ChatGPT account id the Codex backend wants beside the token, read from the access token's claims. */
export function chatgptAccountId(token: string): string | null {
	const payload = token.split(".")[1];
	if (!payload) return null;
	try {
		const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, { chatgpt_account_id?: unknown }>;
		const id = claims?.[JWT_CLAIM_PATH]?.chatgpt_account_id;
		return typeof id === "string" && id ? id : null;
	} catch {
		return null;
	}
}

export async function fetchChatgptModels(options: {
	source: ChatgptCatalogSource;
	baseUrl: string;
	token: string;
	fetch?: typeof fetch;
	signal?: AbortSignal;
}): Promise<ChatgptModel[]> {
	const doFetch = options.fetch ?? fetch;
	const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
	const response = await doFetch(options.source.modelsUrl(options.baseUrl.replace(/\/+$/, "")), {
		headers: { Authorization: `Bearer ${options.token}`, Accept: "application/json", ...options.source.headers(options.token) },
		signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
	});
	if (!response.ok) throw new Error(`ChatGPT model list: HTTP ${response.status}`);
	return parseChatgptModels(await response.json());
}

const versionOf = (id: string) => (id.match(/\d+(?:\.\d+)*/)?.[0] ?? "0").split(".").map(Number);
const tierOf = (id: string) => id.replace(/^.*\d-?/, "");

export function newerFirst(a: Pick<CatalogModel, "id">, b: Pick<CatalogModel, "id">): number {
	const [va, vb] = [versionOf(a.id), versionOf(b.id)];
	for (let i = 0; i < Math.max(va.length, vb.length); i++) {
		const diff = (vb[i] ?? 0) - (va[i] ?? 0);
		if (diff !== 0) return diff;
	}
	return 0;
}

/** A built-in model to copy for an id pi does not know: the newest of the same tier (`astra`, `sol`, …), else the newest. */
function templateFor(id: string, builtin: readonly CatalogModel[]): CatalogModel | undefined {
	const sorted = [...builtin].sort(newerFirst);
	return sorted.find((model) => tierOf(model.id) === tierOf(id)) ?? sorted[0];
}

/**
 * pi's input types for a listed model. A model pi knows keeps its own and only gains an image the backend lists; a model
 * copied from a sibling takes the backend's word, since the sibling's input says nothing about it.
 */
function inputFor(entry: ChatgptModel, base: CatalogModel, known: boolean): { input?: string[] } {
	const image = entry.inputModalities?.includes("image");
	if (image === undefined) return {};
	if (known) return image && base.input && !base.input.includes("image") ? { input: [...base.input, "image"] } : {};
	return { input: image ? ["text", "image"] : ["text"] };
}

/** GPT-6.3 Astra runs dev3's own window, unless the backend names a lower maximum; every other model the listed one. */
function windowFor(id: string, listed: ChatgptModel | null): { contextWindow?: number } {
	if (id === CHATGPT_ASTRA_ID) return { contextWindow: Math.min(CHATGPT_ASTRA_WINDOW, listed?.maxContextWindow ?? CHATGPT_ASTRA_WINDOW) };
	return listed?.contextWindow ? { contextWindow: listed.contextWindow } : {};
}

/**
 * The provider's model list: with `live`, exactly the models the account may use, in the backend's order; without it,
 * pi's built-ins plus the floor. Null when nothing would change, so pi's provider stays untouched.
 */
export function chatgptProviderModels(builtin: readonly CatalogModel[], live: readonly ChatgptModel[] | null): CatalogModel[] | null {
	if (builtin.length === 0) return null;
	const byId = new Map(builtin.map((model) => [model.id, model]));
	if (!live) {
		const extra = CHATGPT_FLOOR_MODELS.filter((floor) => !byId.has(floor.id) && byId.has(floor.from)).map((floor) => ({
			...(byId.get(floor.from) as CatalogModel),
			id: floor.id,
			name: floor.name,
		}));
		const all = [...builtin, ...extra].map((model) => ({ ...model, ...windowFor(model.id, null) }));
		return extra.length > 0 || byId.has(CHATGPT_ASTRA_ID) ? all : null;
	}
	const floorById = new Map(CHATGPT_FLOOR_MODELS.map((floor) => [floor.id, floor]));
	const models: CatalogModel[] = [];
	for (const entry of live) {
		const floor = floorById.get(entry.slug);
		const base = byId.get(entry.slug) ?? (floor && byId.get(floor.from)) ?? templateFor(entry.slug, builtin);
		if (!base) continue;
		models.push({
			...base,
			id: entry.slug,
			name: byId.has(entry.slug) ? base.name : entry.displayName,
			...windowFor(entry.slug, entry),
			...inputFor(entry, base, byId.has(entry.slug)),
		});
	}
	// An empty answer would leave the account with nothing to run: keep pi's list instead.
	return models.length > 0 ? models : chatgptProviderModels(builtin, null);
}

/** The slice of pi's `ModelRuntime` the catalog needs. */
export interface CatalogRuntime {
	listCredentials(): Promise<readonly { providerId: string; type?: string }[]>;
	getProvider(providerId: string): { baseUrl?: string } | undefined;
	getModels(providerId?: string): readonly unknown[];
	getAuth(providerId: string): Promise<{ auth: { apiKey?: string } } | undefined>;
	/** pi's own config type; the models handed over are copies of pi's own built-ins, so the cast holds. */
	registerProvider(providerId: string, config: { models: never[] }): void;
}

interface ProviderCatalogState {
	cache: { models: ChatgptModel[]; fetchedAt: number } | null;
	failedAt?: number;
	/** The token the failed request went out with: another one is worth asking with at once. */
	failedToken?: string;
}

/** One account's fetched lists, by provider id. */
export type ChatgptCatalogState = Record<string, ProviderCatalogState>;

/** The largest window the account's own list names for a model; undefined when it names none or was never read. */
export const listedMaxWindow = (state: ChatgptCatalogState, provider: string, id: string): number | undefined =>
	state[provider]?.cache?.models.find((model) => model.slug === id)?.maxContextWindow;

/** The provider's own list was asked for and never read, so its models are pi's catalog plus the floor. */
export const chatgptUnconfirmed = (state: ChatgptCatalogState, model: { provider: string }): boolean =>
	state[model.provider]?.cache === null && state[model.provider].failedAt !== undefined;

/** The provider's own list was read, so its models are the account's. */
export const chatgptConfirmed = (state: ChatgptCatalogState, model: { provider: string }): boolean => !!state[model.provider]?.cache;

/** Asks for a list with `token`, and once more with a renewed one when the provider rejects it. */
export async function askWithRenewal<T>(provider: string, token: string, auth: CatalogAuth | undefined, ask: (token: string) => Promise<T>): Promise<T> {
	try {
		return await ask(token);
	} catch (error) {
		const renewed = auth && error instanceof Error && / model list: HTTP 401$/.test(error.message) ? await auth.renew(provider, token) : undefined;
		if (!renewed) throw error;
		return ask(renewed);
	}
}

/** Whether a failed list waits before it is asked for again: not once the account holds another token. */
export async function listBacksOff(provider: string, state: { failedAt?: number; failedToken?: string }, now: number, auth: CatalogAuth | undefined): Promise<boolean> {
	if (state.failedAt === undefined || now - state.failedAt >= CHATGPT_CATALOG_RETRY_MS) return false;
	return !auth || (await auth.stored(provider)) === state.failedToken;
}

async function applySource(
	runtime: CatalogRuntime,
	source: ChatgptCatalogSource,
	state: ProviderCatalogState,
	options: { refresh: boolean; fetch?: typeof fetch; now: () => number; onError?: (error: unknown) => void; auth?: CatalogAuth },
): Promise<void> {
	const builtin = runtime.getModels(source.provider) as CatalogModel[];
	const { now, auth } = options;
	const stale = !state.cache || (options.refresh && now() - state.cache.fetchedAt > CHATGPT_CATALOG_TTL_MS);
	if (stale && !(await listBacksOff(source.provider, state, now(), auth))) {
		try {
			if (auth && !(await auth.ready(source.provider))) throw new Error("ChatGPT model list: the account has no usable sign-in");
			const token = (await runtime.getAuth(source.provider))?.auth.apiKey;
			const baseUrl = runtime.getProvider(source.provider)?.baseUrl;
			if (!token || !baseUrl) throw new Error("ChatGPT model list: the account has no usable sign-in");
			state.cache = { models: await askWithRenewal(source.provider, token, auth, (each) => fetchChatgptModels({ source, baseUrl, token: each, fetch: options.fetch })), fetchedAt: now() };
			state.failedAt = undefined;
		} catch (error) {
			state.failedAt = now();
			state.failedToken = await auth?.stored(source.provider);
			options.onError?.(error);
		}
	}
	const models = chatgptProviderModels(builtin, state.cache?.models ?? null);
	if (models) runtime.registerProvider(source.provider, { models: models as never[] });
}

/**
 * Puts the account's ChatGPT model lists into its runtime, one per signed-in source. `refresh` asks the backend when the
 * cache is older than the TTL; without it a cached list is reused and only a missing one is fetched. Any failure leaves
 * pi's list plus the floor.
 */
export async function applyChatgptCatalogs(
	runtime: CatalogRuntime,
	state: ChatgptCatalogState,
	options: { refresh: boolean; fetch?: typeof fetch; now?: () => number; onError?: (error: unknown) => void; auth?: CatalogAuth },
): Promise<void> {
	const credentials = await runtime.listCredentials();
	const now = options.now ?? Date.now;
	// In parallel: each provider has its own state, and offline one would otherwise wait out the other's timeout.
	await Promise.all(
		CHATGPT_CATALOG_SOURCES.map((source) => {
			const credential = credentials.find((entry) => entry.providerId === source.provider);
			if (!credential || (source.oauthOnly && credential.type !== "oauth")) return undefined;
			state[source.provider] ??= { cache: null };
			return applySource(runtime, source, state[source.provider], { ...options, now });
		}),
	);
}
