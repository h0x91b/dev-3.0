/**
 * The ChatGPT (`openai-codex`) model list for a dev3 account, from the provider itself (H8 item 2).
 *
 * pi's own catalog is what pi-ai shipped with, and the pi.dev overlay stays off (`privacy.ts`). So the account asks
 * the ChatGPT backend it already talks to for the models it may use, the way the Codex CLI does
 * (codex-rs `codex-api/src/endpoint/models.rs`: `GET <base>/codex/models?client_version=…` → `{ models: ModelInfo[] }`).
 * When that fails, `CODEX_FLOOR_MODELS` adds what dev3 knows pi's catalog lacks.
 * Decision: `decisions/2026/12/18/harness-account-models.md`.
 */

export const CODEX_PROVIDER = "openai-codex";

/**
 * Sent as `client_version`: the backend hides a model whose `minimal_client_version` is newer. The highest version any
 * model in `agent-model-cli-requirements.ts` needs, so every model dev3 knows of is offered.
 */
export const CODEX_MODELS_CLIENT_VERSION = "0.177.0";

const FETCH_TIMEOUT_MS = 8_000;
/** How long a fetched list is reused before the next listing asks again. */
export const CODEX_CATALOG_TTL_MS = 60 * 60 * 1000;
/** After a failed request, how long nothing asks again: offline, every turn would otherwise wait out the timeout. */
export const CODEX_CATALOG_RETRY_MS = 5 * 60 * 1000;
const JWT_CLAIM_PATH = "https://api.openai.com/auth";

export interface CodexModel {
	slug: string;
	displayName: string;
	contextWindow?: number;
}

/** pi's chat model definition, as far as this module reads and writes it. */
export interface CatalogModel {
	id: string;
	name: string;
	contextWindow?: number;
}

/** Models dev3 knows pi's built-in catalog lacks: each copies a built-in sibling and overrides what differs. */
export const CODEX_FLOOR_MODELS: readonly { id: string; name: string; from: string }[] = [
	{ id: "gpt-6.3-astra", name: "GPT-6.3 Astra", from: "gpt-6.2-astra" },
];

/**
 * Why a listing failed, safe for the log: an HTTP status, a known cause, or the error's class name. Never its message,
 * which could carry a URL (review 2661 N3).
 */
export function catalogFailureReason(error: unknown): string {
	const message = error instanceof Error ? error.message : "";
	const status = message.match(/^ChatGPT model list: (HTTP \d{3})$/);
	if (status) return status[1];
	if (message === "ChatGPT model list: no models array") return "unexpected answer";
	if (message === "ChatGPT model list: the account has no usable sign-in") return "no usable sign-in";
	return error instanceof Error ? error.name : typeof error;
}

/** The listed models of a `/codex/models` answer; anything malformed is left out, never guessed. */
export function parseCodexModels(body: unknown): CodexModel[] {
	const models = (body as { models?: unknown })?.models;
	if (!Array.isArray(models)) throw new Error("ChatGPT model list: no models array");
	const out: CodexModel[] = [];
	for (const entry of models as Record<string, unknown>[]) {
		if (!entry || typeof entry.slug !== "string" || !entry.slug) continue;
		// `hide` and `none` are models the account must not be offered (codex-rs `ModelVisibility`).
		if (entry.visibility !== "list") continue;
		const contextWindow = typeof entry.context_window === "number" && entry.context_window > 0 ? entry.context_window : undefined;
		out.push({
			slug: entry.slug,
			displayName: typeof entry.display_name === "string" && entry.display_name ? entry.display_name : entry.slug,
			...(contextWindow ? { contextWindow } : {}),
		});
	}
	return out;
}

/** The ChatGPT account id the backend wants beside the token, read from the access token's claims. */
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

export async function fetchCodexModels(options: {
	baseUrl: string;
	token: string;
	fetch?: typeof fetch;
	signal?: AbortSignal;
}): Promise<CodexModel[]> {
	const doFetch = options.fetch ?? fetch;
	const url = `${options.baseUrl.replace(/\/+$/, "")}/codex/models?client_version=${CODEX_MODELS_CLIENT_VERSION}`;
	const accountId = chatgptAccountId(options.token);
	const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
	const response = await doFetch(url, {
		headers: {
			Authorization: `Bearer ${options.token}`,
			Accept: "application/json",
			// Like pi's own Codex requests: the backend expects an originator; it is not attribution.
			originator: "pi",
			...(accountId ? { "chatgpt-account-id": accountId } : {}),
		},
		signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
	});
	if (!response.ok) throw new Error(`ChatGPT model list: HTTP ${response.status}`);
	return parseCodexModels(await response.json());
}

const versionOf = (id: string) => (id.match(/\d+(?:\.\d+)*/)?.[0] ?? "0").split(".").map(Number);
const tierOf = (id: string) => id.replace(/^.*\d-?/, "");

function newerFirst(a: CatalogModel, b: CatalogModel): number {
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
 * The provider's model list: with `live`, exactly the models the account may use, in the backend's order; without it,
 * pi's built-ins plus the floor. Null when nothing would change, so pi's provider stays untouched.
 */
export function codexProviderModels(builtin: readonly CatalogModel[], live: readonly CodexModel[] | null): CatalogModel[] | null {
	if (builtin.length === 0) return null;
	const byId = new Map(builtin.map((model) => [model.id, model]));
	if (!live) {
		const extra = CODEX_FLOOR_MODELS.filter((floor) => !byId.has(floor.id) && byId.has(floor.from)).map((floor) => ({
			...(byId.get(floor.from) as CatalogModel),
			id: floor.id,
			name: floor.name,
		}));
		return extra.length > 0 ? [...builtin, ...extra] : null;
	}
	const floorById = new Map(CODEX_FLOOR_MODELS.map((floor) => [floor.id, floor]));
	const models: CatalogModel[] = [];
	for (const entry of live) {
		const floor = floorById.get(entry.slug);
		const base = byId.get(entry.slug) ?? (floor && byId.get(floor.from)) ?? templateFor(entry.slug, builtin);
		if (!base) continue;
		models.push({
			...base,
			id: entry.slug,
			name: byId.has(entry.slug) ? base.name : entry.displayName,
			...(entry.contextWindow ? { contextWindow: entry.contextWindow } : {}),
		});
	}
	// An empty answer would leave the account with nothing to run: keep pi's list instead.
	return models.length > 0 ? models : codexProviderModels(builtin, null);
}

/** The slice of pi's `ModelRuntime` the catalog needs. */
export interface CatalogRuntime {
	listCredentials(): Promise<readonly { providerId: string }[]>;
	getProvider(providerId: string): { baseUrl?: string } | undefined;
	getModels(providerId?: string): readonly unknown[];
	getAuth(providerId: string): Promise<{ auth: { apiKey?: string } } | undefined>;
	/** pi's own config type; the models handed over are copies of pi's own built-ins, so the cast holds. */
	registerProvider(providerId: string, config: { models: never[] }): void;
}

export interface CodexCatalogState {
	cache: { models: CodexModel[]; fetchedAt: number } | null;
	failedAt?: number;
}

/**
 * Puts the account's ChatGPT model list into its runtime. `refresh` asks the backend when the cache is older than the
 * TTL; without it a cached list is reused and only a missing one is fetched. Any failure leaves pi's list plus the floor.
 */
export async function applyCodexCatalog(
	runtime: CatalogRuntime,
	state: CodexCatalogState,
	options: { refresh: boolean; fetch?: typeof fetch; now?: () => number; onError?: (error: unknown) => void },
): Promise<void> {
	const credentials = await runtime.listCredentials();
	if (!credentials.some((credential) => credential.providerId === CODEX_PROVIDER)) return;
	const builtin = runtime.getModels(CODEX_PROVIDER) as CatalogModel[];
	const now = options.now ?? Date.now;
	const stale = !state.cache || (options.refresh && now() - state.cache.fetchedAt > CODEX_CATALOG_TTL_MS);
	const backingOff = state.failedAt !== undefined && now() - state.failedAt < CODEX_CATALOG_RETRY_MS;
	if (stale && !backingOff) {
		try {
			const token = (await runtime.getAuth(CODEX_PROVIDER))?.auth.apiKey;
			const baseUrl = runtime.getProvider(CODEX_PROVIDER)?.baseUrl;
			if (!token || !baseUrl) throw new Error("ChatGPT model list: the account has no usable sign-in");
			state.cache = { models: await fetchCodexModels({ baseUrl, token, fetch: options.fetch }), fetchedAt: now() };
			state.failedAt = undefined;
		} catch (error) {
			state.failedAt = now();
			options.onError?.(error);
		}
	}
	const models = codexProviderModels(builtin, state.cache?.models ?? null);
	if (models) runtime.registerProvider(CODEX_PROVIDER, { models: models as never[] });
}
