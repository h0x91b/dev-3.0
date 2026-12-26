/**
 * Claude models dev3 knows pi's built-in `anthropic` catalog lacks, offered only where the account may use them.
 * The API the account already talks to is asked (`GET /v1/models`), since an organisation can have a new model off and
 * a chat with no model runs only an Opus the account may use. Decisions: `decisions/2026/12/22/dev3-agent-opus-5-6-default.md`,
 * `decisions/2026/12/22/dev3-agent-opus-only-claude-default.md`, `decisions/2026/12/26/dev3-agent-sonnet-5-6.md`.
 */
import { askWithRenewal, CHATGPT_CATALOG_TTL_MS, type CatalogModel, type CatalogRuntime, listBacksOff } from "./chatgpt-catalog";
import type { CatalogAuth } from "./provider-auth";

export const ANTHROPIC_PROVIDER = "anthropic";

/** Each copies a built-in sibling with the same limits, price and request shape. */
export const ANTHROPIC_FLOOR_MODELS: readonly { id: string; name: string; from: string }[] = [
	{ id: "claude-opus-5-6", name: "Claude Opus 5.6", from: "claude-opus-5-5" },
	{ id: "claude-sonnet-5-6", name: "Claude Sonnet 5.6", from: "claude-sonnet-5-5" },
];

/** Short: the first turn waits on it, and a list that is late only costs that chat the newer default. */
const FETCH_TIMEOUT_MS = 3_000;

export interface AnthropicCatalogState {
	cache?: { ids: ReadonlySet<string>; fetchedAt: number };
	failedAt?: number;
	failedToken?: string;
}

type FloorRuntime = Pick<CatalogRuntime, "getModels" | "registerProvider">;

function missingFloors(builtin: readonly CatalogModel[]) {
	const ids = new Set(builtin.map((model) => model.id));
	return ANTHROPIC_FLOOR_MODELS.filter((floor) => !ids.has(floor.id) && ids.has(floor.from));
}

/** pi's Claude list plus the missing floor models `available` allows; null when nothing would change. */
export function anthropicProviderModels(builtin: readonly CatalogModel[], available: (id: string) => boolean): CatalogModel[] | null {
	const extra = missingFloors(builtin)
		.filter((floor) => available(floor.id))
		.map((floor) => ({ ...(builtin.find((model) => model.id === floor.from) as CatalogModel), id: floor.id, name: floor.name }));
	return extra.length > 0 ? [...builtin, ...extra] : null;
}

/** For a turn: its model was settled when it was listed, so a picked floor model resolves without asking again. */
export function applyAnthropicFloor(runtime: FloorRuntime, available: (id: string) => boolean = () => true): void {
	const models = anthropicProviderModels(runtime.getModels(ANTHROPIC_PROVIDER) as CatalogModel[], available);
	if (models) runtime.registerProvider(ANTHROPIC_PROVIDER, { models: models as never[] });
}

export async function fetchAnthropicModelIds(options: { baseUrl: string; token: string; fetch?: typeof fetch }): Promise<Set<string>> {
	// The same split pi makes for a turn: a Claude subscription's token is a bearer, a key goes in `x-api-key`.
	const auth: Record<string, string> = options.token.includes("sk-ant-oat")
		? { Authorization: `Bearer ${options.token}`, "anthropic-beta": "oauth-2025-04-20" }
		: { "x-api-key": options.token };
	const response = await (options.fetch ?? fetch)(`${options.baseUrl.replace(/\/+$/, "")}/v1/models?limit=1000`, {
		headers: { ...auth, "anthropic-version": "2023-06-01", Accept: "application/json" },
		signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
	});
	if (!response.ok) throw new Error(`Anthropic model list: HTTP ${response.status}`);
	const data = ((await response.json()) as { data?: unknown })?.data;
	if (!Array.isArray(data)) throw new Error("Anthropic model list: no data array");
	const ids = data.flatMap((entry) => (typeof entry?.id === "string" ? [entry.id] : []));
	if (ids.length === 0) throw new Error("Anthropic model list: it names no model");
	return new Set(ids);
}

/** The API may name a model by its dated id (`claude-opus-5-5-20260922`) where pi has the plain one. */
function offers(ids: ReadonlySet<string>, id: string): boolean {
	return ids.has(id) || [...ids].some((listed) => listed.startsWith(`${id}-`) && /^\d{8}$/.test(listed.slice(id.length + 1)));
}

/** The account's own list was read and lacks this Claude model; false while nothing is known. */
export function anthropicUnlisted(state: AnthropicCatalogState, model: { provider: string; id: string }): boolean {
	return model.provider === ANTHROPIC_PROVIDER && state.cache !== undefined && !offers(state.cache.ids, model.id);
}

/** The account's own list was asked for and never read, so its Claude models are pi's catalog, not its own. */
export function anthropicUnconfirmed(state: AnthropicCatalogState, model: { provider: string }): boolean {
	return model.provider === ANTHROPIC_PROVIDER && state.cache === undefined && state.failedAt !== undefined;
}

/** The account's own list was read, so what it says about a Claude model is the account's answer. */
export const anthropicConfirmed = (state: AnthropicCatalogState, model: { provider: string }): boolean => model.provider === ANTHROPIC_PROVIDER && state.cache !== undefined;

/** For a listing: reads what the account may use and adds the floor models it lists. A list that cannot be read adds none. */
export async function applyAnthropicCatalog(
	runtime: CatalogRuntime,
	state: AnthropicCatalogState,
	options: { fetch?: typeof fetch; now?: () => number; onError?: (error: unknown) => void; auth?: CatalogAuth } = {},
): Promise<void> {
	const now = options.now ?? Date.now;
	if (!(await runtime.listCredentials()).some((entry) => entry.providerId === ANTHROPIC_PROVIDER)) return;
	const stale = !state.cache || now() - state.cache.fetchedAt > CHATGPT_CATALOG_TTL_MS;
	const { auth } = options;
	if (stale && !(await listBacksOff(ANTHROPIC_PROVIDER, state, now(), auth))) {
		try {
			if (auth && !(await auth.ready(ANTHROPIC_PROVIDER))) throw new Error("Anthropic model list: the account has no usable sign-in");
			const token = (await runtime.getAuth(ANTHROPIC_PROVIDER))?.auth.apiKey;
			const baseUrl = runtime.getProvider(ANTHROPIC_PROVIDER)?.baseUrl;
			if (!token || !baseUrl) throw new Error("Anthropic model list: the account has no usable sign-in");
			state.cache = { ids: await askWithRenewal(ANTHROPIC_PROVIDER, token, auth, (each) => fetchAnthropicModelIds({ baseUrl, token: each, fetch: options.fetch })), fetchedAt: now() };
			state.failedAt = undefined;
		} catch (error) {
			state.failedAt = now();
			state.failedToken = await auth?.stored(ANTHROPIC_PROVIDER);
			options.onError?.(error);
		}
	}
	applyAnthropicFloor(runtime, (id) => state.cache !== undefined && offers(state.cache.ids, id));
}
