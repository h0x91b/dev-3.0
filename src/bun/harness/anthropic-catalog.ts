/**
 * Claude models dev3 knows pi's built-in `anthropic` catalog lacks, offered only where the account may use them.
 * The API the account already talks to is asked (`GET /v1/models`), since an organisation can have a new model off and
 * the head of the list is what a chat with no model runs. Decision: `decisions/2026/12/22/dev3-agent-opus-5-6-default.md`.
 */
import { CHATGPT_CATALOG_RETRY_MS, CHATGPT_CATALOG_TTL_MS, type CatalogModel, type CatalogRuntime } from "./chatgpt-catalog";

export const ANTHROPIC_PROVIDER = "anthropic";

/** Each copies a built-in sibling with the same limits, price and request shape. */
export const ANTHROPIC_FLOOR_MODELS: readonly { id: string; name: string; from: string }[] = [
	{ id: "claude-opus-5-6", name: "Claude Opus 5.6", from: "claude-opus-5-5" },
];

/** Short: the first turn waits on it, and a list that is late only costs that chat the newer default. */
const FETCH_TIMEOUT_MS = 3_000;

export interface AnthropicCatalogState {
	cache?: { ids: ReadonlySet<string>; fetchedAt: number };
	failedAt?: number;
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
	return new Set(data.flatMap((entry) => (typeof entry?.id === "string" ? [entry.id] : [])));
}

/** For a listing: adds the floor models the account's own API lists. A list that cannot be read adds none. */
export async function applyAnthropicCatalog(
	runtime: CatalogRuntime,
	state: AnthropicCatalogState,
	options: { fetch?: typeof fetch; now?: () => number; onError?: (error: unknown) => void } = {},
): Promise<void> {
	const now = options.now ?? Date.now;
	if (missingFloors(runtime.getModels(ANTHROPIC_PROVIDER) as CatalogModel[]).length === 0) return;
	if (!(await runtime.listCredentials()).some((entry) => entry.providerId === ANTHROPIC_PROVIDER)) return;
	const stale = !state.cache || now() - state.cache.fetchedAt > CHATGPT_CATALOG_TTL_MS;
	const backingOff = state.failedAt !== undefined && now() - state.failedAt < CHATGPT_CATALOG_RETRY_MS;
	if (stale && !backingOff) {
		try {
			const token = (await runtime.getAuth(ANTHROPIC_PROVIDER))?.auth.apiKey;
			const baseUrl = runtime.getProvider(ANTHROPIC_PROVIDER)?.baseUrl;
			if (!token || !baseUrl) throw new Error("Anthropic model list: the account has no usable sign-in");
			state.cache = { ids: await fetchAnthropicModelIds({ baseUrl, token, fetch: options.fetch }), fetchedAt: now() };
			state.failedAt = undefined;
		} catch (error) {
			state.failedAt = now();
			options.onError?.(error);
		}
	}
	applyAnthropicFloor(runtime, (id) => state.cache?.ids.has(id) === true);
}
