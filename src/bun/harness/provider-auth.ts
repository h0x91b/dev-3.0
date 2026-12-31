/**
 * Renews a sign-in the provider rejects before its stored expiry, and says why a provider did not answer.
 *
 * pi trusts `expires` in auth.json, so a token revoked early is sent again on every request. Here a 401 renews it once,
 * under pi's own auth.json lock and only while the rejected token is still the stored one, and the request goes out again
 * once. Never onto another account or an API key, and never after any part of the reply arrived.
 * Decision: `decisions/2026/12/23/provider-auth-recovery.md`.
 */
import type { AssistantMessage, AssistantMessageEvent, AssistantMessageEventStream, SimpleStreamOptions } from "@earendil-works/pi-ai";
import { type HarnessProviderFailure, readProviderFailure } from "../../shared/harness-provider-failure";
import { noteRefusedBorrow } from "./borrowed-codex";
import { chatgptAccountId } from "./chatgpt-catalog";
import { type Renewals, renewalsOf } from "./renewal-lineage";
import { retryAfterMs } from "./retry";
import type { PiModule } from "./turn";

type Runtime = Awaited<ReturnType<PiModule["ModelRuntime"]["create"]>>;
type RefreshArgs = Parameters<PiModule["refreshStoredOAuthCredential"]>;
type OAuthCredential = NonNullable<Awaited<ReturnType<PiModule["refreshStoredOAuthCredential"]>>>;
type Pi = Pick<PiModule, "refreshStoredOAuthCredential" | "resetOpenAICodexWebSocketDebugStats" | "createAssistantMessageEventStream" | "isVirtualModel">;

/** What one worker remembers about its account's sign-ins, across turns and model listings. Never leaves the worker. */
export interface ProviderAuthState {
	/** The account's token renewals, by this worker and every other one. */
	renewals: Renewals;
	/** By provider, the refresh token its sign-in service refused: asking again cannot help. */
	refused: Map<string, string>;
	/** A borrowed sign-in's token was refused: it is not sent again, whatever its date says. */
	borrowRefused(provider: string, access: string): void;
}
export const providerAuthState = (agentDir: string): ProviderAuthState => ({ renewals: renewalsOf(agentDir), refused: new Map(), borrowRefused: (provider, access) => noteRefusedBorrow(agentDir, provider, access) });

export type Renewal =
	/** `by`: this call renewed it, or the store already held a newer token of the same sign-in. */
	| { ok: true; by: "refresh" | "store"; credential: OAuthCredential }
	| { ok: false; why: "refused" | "unavailable" | "changed" };

/** pi renews a token with less than this left before it sends anything. */
const EXPIRY_MARGIN_MS = 5 * 60_000;
const DIAGNOSTIC = "dev3_provider_failure";
const CODEX_API = "openai-codex-responses";
const MAX_ERROR_BODY_CHARS = 64 * 1024;

const expiring = (credential: OAuthCredential): boolean => Date.now() + EXPIRY_MARGIN_MS >= credential.expires;
const store = (runtime: Runtime): RefreshArgs[0] => (runtime as unknown as { credentials: RefreshArgs[0] }).credentials;

async function storedOAuth(runtime: Runtime, provider: string): Promise<OAuthCredential | undefined> {
	const credential = await store(runtime).read(provider).catch(() => undefined);
	return credential?.type === "oauth" ? credential : undefined;
}

const subject = (token: string): string | null => {
	try {
		const { sub } = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as { sub?: unknown };
		return typeof sub === "string" ? sub : null;
	} catch {
		return null;
	}
};

/** Whether two access tokens are one sign-in: dev3 renewed one to the other, or both name the same account and user. */
function sameSignIn(state: ProviderAuthState, before: string, after: string): boolean {
	if (before === after || state.renewals.led(before, after)) return true;
	const [a, b] = [chatgptAccountId(before), chatgptAccountId(after)];
	return a !== null && a === b && subject(before) === subject(after);
}

/** Whether the sign-in service answered and refused, rather than failing or staying silent. */
function wasRefused(error: unknown): boolean {
	const texts: string[] = [];
	for (let each: unknown = error, i = 0; each instanceof Error && i < 5; each = each.cause, i++) texts.push(each.message);
	const status = /(?:\(|status[ =:]+|HTTP )(\d{3})\b/i.exec(texts.join("\n"))?.[1];
	return status === "400" || status === "401" || status === "403";
}

/** Renews the sign-in whose access token `rejected` was. Concurrent callers, in any worker or process, renew it once. */
export async function renewSignIn(pi: Pi, runtime: Runtime, state: ProviderAuthState, provider: string, rejected: string, signal: AbortSignal): Promise<Renewal> {
	const oauth = runtime.getProvider(provider)?.auth?.oauth;
	let stored = await storedOAuth(runtime, provider);
	if (!oauth || !stored) return { ok: false, why: "changed" };
	let by = "store" as "refresh" | "store";
	if (stored.access === rejected) {
		let spent = stored.refresh;
		const noting: typeof oauth = Object.assign(Object.create(oauth), {
			refresh: async (...args: Parameters<typeof oauth.refresh>) => {
				const next = await oauth.refresh(...args);
				state.renewals.note(args[0].access, next.access);
				return next;
			},
		});
		if (state.refused.get(provider) === spent) return { ok: false, why: "refused" };
		try {
			stored = await pi.refreshStoredOAuthCredential(store(runtime), provider, noting, (current) => {
				if (current.access !== rejected) return false;
				by = "refresh";
				spent = current.refresh;
				return true;
			}, signal);
		} catch (error) {
			if (!wasRefused(error)) return { ok: false, why: "unavailable" };
			state.refused.set(provider, spent);
			return { ok: false, why: "refused" };
		}
		if (!stored) return { ok: false, why: "changed" };
		// A service that hands the same token back has nothing newer to try.
		if (stored.access === rejected) {
			state.borrowRefused(provider, rejected);
			return { ok: false, why: "refused" };
		}
	}
	return sameSignIn(state, rejected, stored.access) ? { ok: true, by, credential: stored } : { ok: false, why: "changed" };
}

/** For a model list: the token it would be asked with, and a newer one after a 401. */
export interface CatalogAuth {
	stored(provider: string): Promise<string | undefined>;
	/** Renews a sign-in about to expire, as a turn would; false when that failed and the list cannot be asked for. */
	ready(provider: string): Promise<boolean>;
	renew(provider: string, rejected: string): Promise<string | undefined>;
}
export function catalogAuth(pi: Pi, runtime: Runtime, state: ProviderAuthState): CatalogAuth {
	const renew = async (provider: string, rejected: string) => {
		const renewal = await renewSignIn(pi, runtime, state, provider, rejected, new AbortController().signal);
		return renewal.ok ? renewal.credential.access : undefined;
	};
	return {
		stored: async (provider) => (await storedOAuth(runtime, provider))?.access,
		ready: async (provider) => {
			const credential = await storedOAuth(runtime, provider);
			return !credential || !expiring(credential) || (await renew(provider, credential.access)) !== undefined;
		},
		renew,
	};
}

/** The AWS SDK's words, before any request goes out, for an SSO session that ended or never began; the last is AWS's own for one it closed. */
const AWS_SESSION_ENDED = /\baws sso login\b|Session token not found or invalid/i;
/** AWS's names for keys it does not know, that ended, or that do not match: it sends them as a 403, the region is not to blame. */
const AWS_KEYS_REJECTED = /^(?:UnrecognizedClient|ExpiredToken|InvalidSignature|IncompleteSignature|InvalidClientTokenId|MissingAuthenticationToken)(?:Exception)?\b/;

/** What one attempt showed of the provider's answer. */
interface Seen {
	status?: number;
	headers?: Record<string, string>;
	/** Error codes and types the provider sent, never its text. */
	codes: string[];
	/** It named the token as the problem, with or without a status. */
	rejected?: boolean;
	resetsAt?: number;
	/** A 401 the turn's own hook has not heard of yet. */
	held?: () => unknown;
}

function noteError(seen: Seen, value: unknown): void {
	if (!value || typeof value !== "object") return;
	const event = value as Record<string, unknown>;
	const response = event.response as { error?: unknown } | undefined;
	const error = (event.error ?? response?.error ?? {}) as Record<string, unknown>;
	for (const code of [event.code, error.code, error.type]) if (typeof code === "string") seen.codes.push(code);
	const status = event.status ?? event.status_code ?? error.status;
	if (typeof status === "number" && status >= 400) seen.status = status;
	seen.rejected = seen.codes.some((code) => /^(?:token_(?:expired|invalidated|revoked)|invalid_token)$/i.test(code));
	const inSeconds = Number(error.resets_in_seconds);
	if (Number(error.resets_at) > 0) seen.resetsAt = Number(error.resets_at) * 1000;
	else if (inSeconds > 0) seen.resetsAt = Date.now() + inSeconds * 1000;
}

const USAGE_CODE = /usage_limit|insufficient_quota|quota_exceeded|billing|out_of_budget|credit/i;
const RATE_CODE = /rate_limit|too_many_requests|slow_down/i;
const PLAN_CODE = /usage_not_included/i;

function limitKind(seen: Seen, text: string, api: string): "rate-limit" | "usage-limit" | "access" | undefined {
	const codes = seen.codes.join(" ");
	if (PLAN_CODE.test(codes)) return "access";
	if (USAGE_CODE.test(codes) || seen.status === 402) return "usage-limit";
	// pi words every Codex 429 as a usage limit, so its text proves nothing there.
	if (seen.status === 429 && api !== CODEX_API && /insufficient[_ ]quota|quota exceeded|usage limit|out of budget|credit balance/i.test(text)) return "usage-limit";
	return seen.status === 429 || RATE_CODE.test(codes) ? "rate-limit" : undefined;
}

function retryAt(seen: Seen): string | undefined {
	const header = (name: string) => Object.entries(seen.headers ?? {}).find(([key]) => key.toLowerCase() === name)?.[1];
	const ms = Number(header("retry-after-ms"));
	const at = seen.resetsAt ?? Date.now() + (ms > 0 ? ms : retryAfterMs(header("retry-after")));
	// A date object holds no more than this, and a time already past says nothing.
	return at > Date.now() && at < 8.64e15 ? new Date(at).toISOString() : undefined;
}

/** The failure dev3 noted on a reply, if any. */
export function failureOf(message: { diagnostics?: readonly { type: string; details?: unknown }[] } | undefined): HarnessProviderFailure | undefined {
	const noted = message?.diagnostics?.filter((each) => each.type === DIAGNOSTIC) ?? [];
	return readProviderFailure(noted[noted.length - 1]?.details);
}

const wsFailed = (message: AssistantMessage): boolean => !!message.diagnostics?.some((each) => each.type === "provider_transport_failure" && each.details?.phase === "before_message_stream_start");

/** Wraps every model request of `runtime` for one turn. `last` is the failure the newest request ended on. */
export function guardProviderAuth(pi: Pi, runtime: Runtime, state: ProviderAuthState): { last(): HarnessProviderFailure | undefined } {
	const send = runtime.streamSimple.bind(runtime);
	let last: HarnessProviderFailure | undefined;

	const observed = (options: SimpleStreamOptions | undefined, api: string, seen: Seen, hold: boolean): SimpleStreamOptions => ({
		...options,
		onResponse: async (info, model) => {
			seen.status = info.status;
			seen.headers = info.headers;
			// The turn stops retrying on a 401; it must not hear of one that is about to be answered.
			if (hold && info.status === 401) seen.held = () => options?.onResponse?.(info, model);
			else await options?.onResponse?.(info, model);
		},
		onProviderStreamEvent: async (event, model) => {
			const { type } = event as { type?: string };
			if (type === "error" || type === "response.failed") noteError(seen, event);
			await options?.onProviderStreamEvent?.(event, model);
		},
		// pi drops the Codex error code before it throws; only its body tells a rate limit from a used-up plan.
		...(api === CODEX_API
			? {
					fetch: (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
						const response = await (options?.fetch ?? globalThis.fetch)(input, init);
						if (response.ok) return response;
						const text = await response.text();
						try {
							if (text.length <= MAX_ERROR_BODY_CHARS) noteError(seen, { error: (JSON.parse(text) as { error?: unknown }).error });
						} catch {
							// Not JSON: the status alone speaks.
						}
						return new Response(text, { status: response.status, statusText: response.statusText, headers: response.headers });
					}) as typeof fetch,
				}
			: {}),
	});

	const relay = async (out: AssistantMessageEventStream, model: Parameters<typeof send>[0], context: Parameters<typeof send>[1], options: SimpleStreamOptions | undefined): Promise<void> => {
		const signal = options?.signal ?? new AbortController().signal;
		const { provider, api } = model;
		let credential = options?.apiKey ? undefined : await storedOAuth(runtime, provider);
		let started = false;
		let renewal: Renewal | undefined;
		const tried = new Set<string>();
		const renew = async (rejected: string): Promise<Renewal | undefined> => {
			const answer = renewSignIn(pi, runtime, state, provider, rejected, signal);
			// The renewal itself goes on and is stored: its refresh token works once.
			const aborted = new Promise<undefined>((done) => (signal.aborted ? done(undefined) : signal.addEventListener("abort", () => done(undefined), { once: true })));
			const got = await Promise.race([answer.catch((): Renewal => ({ ok: false, why: "unavailable" })), aborted]);
			if (got?.ok) credential = got.credential;
			return got;
		};
		const fail = (message: AssistantMessage, seen: Seen, output: boolean, event?: AssistantMessageEvent) => {
			const text = message.errorMessage ?? "";
			const status = seen.status ?? (Number(/^(?:\D{0,40}\()?([45]\d\d)\b/.exec(text)?.[1]) || undefined);
			const limit = limitKind({ ...seen, status }, text, api);
			const awsSession = api === "bedrock-converse-stream" && AWS_SESSION_ENDED.test(text);
			const kind = awsSession ? "sign-in" : renewal && !renewal.ok ? (renewal.why === "changed" ? "account-changed" : renewal.why === "refused" ? "sign-in" : "renewal") : (limit ?? (status === 401 || seen.rejected || AWS_KEYS_REJECTED.test(text) ? "sign-in" : status === 403 || /^AccessDeniedException\b/.test(text) ? "access" : undefined));
			if (message.stopReason === "error" && kind) {
				const at = kind === "rate-limit" || kind === "usage-limit" ? retryAt(seen) : undefined;
				last = {
					kind,
					provider,
					credential: credential || renewal ? "oauth" : "api_key",
					...(status ? { status } : {}),
					phase: output ? "during-reply" : "before-reply",
					...(event ? { transport: api !== CODEX_API ? "http" : wsFailed(message) ? "websocket, then sse" : seen.headers ? "sse" : "websocket" } : {}),
					...(renewal?.ok ? { renewal: "accepted" } : renewal && renewal.why !== "changed" ? { renewal: renewal.why } : {}),
					...(awsSession ? { session: "aws-sso" } : {}),
					// Only a borrowed sign-in comes without a refresh token.
					...(kind === "sign-in" && credential?.refresh === "" ? { borrowed: "codex" } : {}),
					...(at ? { retryAt: at } : {}),
				};
				message.diagnostics = [...(message.diagnostics ?? []), { type: DIAGNOSTIC, timestamp: Date.now(), details: { ...last } }];
			}
			out.push(event ?? { type: "error", reason: message.stopReason === "aborted" ? "aborted" : "error", error: message });
			out.end(message);
		};
		const unsent = (stopReason: "error" | "aborted"): AssistantMessage => ({
			role: "assistant",
			content: [],
			api,
			provider,
			model: model.id,
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason,
			errorMessage: stopReason === "aborted" ? "Request was aborted" : `The sign-in for ${provider} could not be renewed`,
			timestamp: Date.now(),
		});

		last = undefined;
		if (credential && expiring(credential)) {
			renewal = await renew(credential.access);
			if (!renewal?.ok) return fail(unsent(renewal ? "error" : "aborted"), { codes: [] }, false);
			renewal = undefined;
		}
		for (;;) {
			const seen: Seen = { codes: [] };
			let output = false;
			let failed: Extract<AssistantMessageEvent, { type: "error" }> | undefined;
			for await (const event of send(model, context, observed(options, api, seen, credential !== undefined))) {
				if (event.type === "error") failed = event;
				else if (event.type === "start") {
					if (!started) out.push(event);
					started = true;
				} else {
					output = true;
					out.push(event);
				}
			}
			if (!failed) {
				out.end();
				return;
			}
			const { error: message } = failed;
			// Each round needs a token not tried before, so this ends: the stored one, one renewal, one another process stored.
			if ((seen.status === 401 || seen.rejected) && credential && !output && message.stopReason === "error" && !signal.aborted && tried.size < 2 && !(renewal?.ok && renewal.by === "refresh")) {
				tried.add(credential.access);
				renewal = await renew(credential.access);
				if (renewal?.ok && !tried.has(renewal.credential.access)) {
					// The WebSocket failed on the token alone: without this the session stays on SSE for the worker's life.
					if (wsFailed(message) && options?.sessionId) pi.resetOpenAICodexWebSocketDebugStats(options.sessionId);
					continue;
				}
				if (!renewal) {
					message.stopReason = "aborted";
					message.errorMessage = "Request was aborted";
					return fail(message, seen, output);
				}
			}
			await seen.held?.();
			// pi puts the sign-in service's whole answer in this text, which may repeat the refresh token.
			if (/^OAuth refresh failed for /.test(message.errorMessage ?? "")) {
				renewal = { ok: false, why: wasRefused(new Error(message.errorMessage)) ? "refused" : "unavailable" };
				message.errorMessage = `The sign-in for ${provider} could not be renewed`;
			}
			return fail(message, seen, output, failed);
		}
	};

	runtime.streamSimple = ((model, context, options) => {
		// pi routes a virtual model to a real one through this same method.
		if (pi.isVirtualModel(model)) return send(model, context, options);
		const out = pi.createAssistantMessageEventStream();
		relay(out, model, context, options).catch((error: unknown) => {
			const message = { role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "error", errorMessage: String((error as Error)?.message ?? error), timestamp: Date.now() } satisfies AssistantMessage;
			out.push({ type: "error", reason: "error", error: message });
			out.end(message);
		});
		return out;
	}) as Runtime["streamSimple"];
	return { last: () => last };
}
