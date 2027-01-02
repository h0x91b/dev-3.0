/**
 * dev3 harness accounts: the own harness's own sign-ins, kept apart from every terminal agent's
 * accounts (pi's included). Registry and dirs live under `~/.dev3.0/harness-accounts/`.
 * See decisions/2026/12/12/dev3-harness-account-kind.md.
 */
import { AUTO_ACCOUNT_ID, codexPlanLabel } from "./agent-accounts";

/** Whose plan a sign-in runs on. A team without a name: the provider told dev3 the plan only. */
export type SignInTeam = { kind: "personal" } | { kind: "team"; name?: string };

/** A sign-in that belongs to another program: dev3 uses it while it lasts and never renews it. */
export interface BorrowedSignIn {
	from: "codex";
	/** When it ends, ms; null once it has ended or was refused. */
	endsAt: number | null;
}
/** Offered with at least this much left. */
export const BORROW_OFFER_MS = 60 * 60_000;
/** Closer to its end than this, the user is told before they give it work. */
export const BORROW_WARN_MS = 15 * 60_000;
/** Minutes left while they are few enough to tell; null otherwise, and once it has ended. */
export function borrowMinutesLeft(borrowed: BorrowedSignIn | undefined, now = Date.now()): number | null {
	const left = borrowed?.endsAt ? borrowed.endsAt - now : 0;
	return left > 0 && left < BORROW_WARN_MS ? Math.max(1, Math.floor(left / 60_000)) : null;
}

/** One provider the account is signed in to, and whose sign-in it is. Never a key or token. */
export interface HarnessSignIn {
	provider: string;
	type: "oauth" | "api_key";
	/** The provider account's email, when its sign-in carries one (a ChatGPT token does). Personal: streamer-masked. */
	email?: string;
	/** Absent when the provider did not say. A team's name is masked like the email. */
	team?: SignInTeam;
	/** The subscription's plan ("Max 5x"), named as for a terminal agent's account; absent when the provider did not say. */
	planLabel?: string;
	/** The AWS profile a Bedrock sign-in uses. Masked too: it often names a company. */
	awsProfile?: string;
	/** Signed in before dev3 kept whose it is: the next sign-in, or a token renewal, can tell. */
	signInAgain?: true;
	borrowed?: BorrowedSignIn;
}

/** A sign-in without its email: enough to name what the account is signed in with. */
export type HarnessSignInKind = Pick<HarnessSignIn, "provider" | "type">;

export interface HarnessAccountInfo {
	id: string;
	/** The stored name. Never shown on its own: `harness-account-label.ts` names an account. */
	label: string;
	named?: "auto" | "user";
	signIns: HarnessSignIn[];
	/** Also once it has ended, when `signIns` no longer has it. */
	borrowed?: BorrowedSignIn;
	createdAt: number;
}

export interface HarnessAccountsState {
	accounts: HarnessAccountInfo[];
	/** The account new harness tasks start on; null picks the first signed-in one. */
	defaultId: string | null;
	/** Auto is the default, so no account is. Kept in the settings, never in the registry: `GlobalSettings.defaultLaunchAccountId`. */
	autoDefault?: true;
}

/** The one row that is the default for new launches: `"auto"`, or the account a launch with no pick would really run on. */
export function dev3DefaultChoice(state: HarnessAccountsState): string | null {
	return state.autoDefault ? AUTO_ACCOUNT_ID : (dev3FallbackAccount(state.accounts, state.defaultId, (account) => account.signIns.length > 0)?.id ?? null);
}

/** Auto earns its row once two accounts hold a subscription of one provider, and keeps it while it is the default. */
export function dev3AutoOffered({ accounts, autoDefault }: HarnessAccountsState): boolean {
	const held = accounts.flatMap(({ signIns }) => signIns.filter(({ provider, type }) => isSubscriptionSignIn(provider, type)).map(({ provider }) => provider));
	return !!autoDefault || new Set(held).size < held.length;
}

/** The one rule for the account a dev3 launch with no pick runs on, host and renderer alike: the default while it exists, else the first signed in. */
export function dev3FallbackAccount<T extends { id: string }>(accounts: readonly T[], defaultId: string | null | undefined, signedIn: (account: T) => boolean): T | null {
	return accounts.find((account) => account.id === defaultId) ?? accounts.find(signedIn) ?? null;
}

/** A way into one provider, from the bundled runtime's own capabilities. */
export interface HarnessSignInProvider {
	id: string;
	name: string;
	/** Present when the provider offers an account sign-in (a subscription, usually). */
	oauth?: { name: string; label: string | null; subscription: boolean };
	/** Present when the provider takes an API key. */
	apiKey?: { name: string };
}

export type HarnessSignInMethod = "oauth" | "api_key";

/** What the running sign-in asks the user for; the answer goes back with `id`. */
export interface HarnessSignInPrompt {
	id: string;
	type: "text" | "secret" | "select" | "manual_code";
	message: string;
	placeholder?: string;
	options?: { id: string; label: string; description?: string }[];
	/** Set where dev3 shows its own form instead of a plain field: Bedrock's AWS profile name. */
	kind?: "aws-profile";
}

export type HarnessSignInPhase = "loading" | "choose" | "running" | "succeeded" | "failed" | "cancelled";

/**
 * One sign-in session (the modal): it lists providers, runs a sign-in, and on success the account
 * exists. Holds no secret: answers go straight to the worker and are never kept.
 */
export interface HarnessSignInState {
	sessionId: string;
	/** The account the sign-in lands in; for a new account it is registered only on success. */
	accountId: string;
	isNew: boolean;
	phase: HarnessSignInPhase;
	providers: HarnessSignInProvider[];
	providerId: string | null;
	method: HarnessSignInMethod | null;
	authUrl: { url: string; instructions?: string } | null;
	deviceCode: { userCode: string; verificationUri: string } | null;
	progress: string | null;
	info: { message: string; links: { url: string; label?: string }[] } | null;
	prompt: HarnessSignInPrompt | null;
	error: string | null;
	/** Set when the sign-in failed because its local callback port is taken. */
	busyPort: number | null;
}

/** Providers with a name a user recognises before the runtime's own `name`. */
const SIGN_IN_NAMES: Record<string, string> = {
	anthropic: "Claude",
	"openai-codex": "ChatGPT (Codex)",
	openai: "ChatGPT (OpenAI)",
	"github-copilot": "GitHub Copilot",
};

/** The button text for a provider's account sign-in. */
export function harnessSignInLabel(provider: HarnessSignInProvider): string {
	const known = SIGN_IN_NAMES[provider.id];
	if (known) return known;
	const label = provider.oauth?.label?.replace(/^Sign in with\s+/i, "");
	return label || provider.oauth?.name || provider.name;
}

/** The line under a sign-in button, or null when it would only repeat the button. */
export function harnessSignInDetail(provider: HarnessSignInProvider): string | null {
	const detail = provider.oauth?.name;
	if (!detail) return null;
	return detail.toLowerCase() === harnessSignInLabel(provider).toLowerCase() ? null : detail;
}

/** API-key providers by name; two that share a key name get their provider name added. */
export function harnessApiKeyOptions(providers: readonly HarnessSignInProvider[]): { id: string; label: string }[] {
	const withKey = providers.filter((p) => p.apiKey);
	const count = new Map<string, number>();
	for (const p of withKey) count.set(p.apiKey!.name, (count.get(p.apiKey!.name) ?? 0) + 1);
	return withKey
		.map((p) => ({ id: p.id, label: count.get(p.apiKey!.name)! > 1 ? `${p.apiKey!.name} (${p.name})` : p.apiKey!.name }))
		.sort((a, b) => a.label.localeCompare(b.label));
}

/** The subscription sign-ins offered, in the order a user expects. Others the runtime has stay API-key only. */
const SUBSCRIPTION_SIGN_INS = ["anthropic", "openai-codex", "openai", "github-copilot", "xai", "kimi-coding", "meta", "openrouter"];
/** OpenRouter's sign-in issues an API key that draws on pay-as-you-go credits (pi-ai `openRouterOAuth`). */
const PAY_AS_YOU_GO_SIGN_INS: ReadonlySet<string> = new Set(["openrouter"]);
/** A sign-in the user pays for as a subscription, where a model's list price is not what they pay. */
export function isSubscriptionSignIn(provider: string, type: string): boolean {
	return type === "oauth" && SUBSCRIPTION_SIGN_INS.includes(provider) && !PAY_AS_YOU_GO_SIGN_INS.has(provider);
}

export const hasSubscription = (signIns: readonly HarnessSignInKind[] | undefined, provider: string): boolean =>
	!!signIns?.some((signIn) => signIn.provider === provider && isSubscriptionSignIn(provider, signIn.type));

/** What pays for a request: a subscription, or an API key (pay-as-you-go sign-ins included). */
export type PaymentKind = "subscription" | "api";

/** What pays on the account now; null when none of its known sign-ins is for `provider`. */
export function paymentOf(signIns: readonly HarnessSignInKind[] | undefined, provider: string): PaymentKind | null {
	if (hasSubscription(signIns, provider)) return "subscription";
	return signIns?.some((signIn) => signIn.provider === provider) ? "api" : null;
}

/**
 * What paid when the user chose a chat's account, or what they allowed since. It counts only for that account and
 * provider: an older dev3 may move the chat and leave this as it was.
 */
export interface ChatPayment {
	accountId: string;
	/** Absent: the chat was left on the account's default model. */
	provider?: string;
	kind: PaymentKind;
	at: string;
	/** The user was asked and said no to an API key. */
	declined?: true;
}

/** The payment of a choice made now. Null when it cannot be told: no such sign-in, or a default model on an account that has both kinds. */
export function paymentNow(accountId: string, provider: string | null | undefined, signIns: readonly HarnessSignInKind[] | undefined): ChatPayment | null {
	const kinds = new Set(provider ? [paymentOf(signIns, provider)] : signIns?.map((signIn) => paymentOf(signIns, signIn.provider)));
	const [kind] = kinds;
	return kinds.size === 1 && kind ? { accountId, ...(provider ? { provider } : {}), kind, at: new Date().toISOString() } : null;
}

/** ChatGPT signs in under both keys and serves the same ids on both; no other pair of providers is known to match. */
export const providerFamily = (provider: string): string => (provider === "openai-codex" ? "openai" : provider);

/** Runtime-internal providers a user would not recognise (Radius is the runtime's own message gateway). */
const HIDDEN_PROVIDERS = new Set(["radius"]);

/** What the sign-in offers: known subscriptions first, in a stable order, then API-key providers by name. */
export function harnessSignInChoices(providers: readonly HarnessSignInProvider[]): HarnessSignInProvider[] {
	const choices = providers.flatMap((p) => {
		if (HIDDEN_PROVIDERS.has(p.id)) return [];
		const { oauth, ...rest } = p;
		const choice: HarnessSignInProvider = oauth && SUBSCRIPTION_SIGN_INS.includes(p.id) ? { ...rest, oauth } : rest;
		return choice.oauth || choice.apiKey ? [choice] : [];
	});
	const rank = (p: HarnessSignInProvider) => {
		const i = p.oauth ? SUBSCRIPTION_SIGN_INS.indexOf(p.id) : -1;
		return i === -1 ? SUBSCRIPTION_SIGN_INS.length : i;
	};
	return choices.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

/** `auth.json` → its sign-ins: top-level provider ids with a credential type. Values never leave this function. */
export function parseHarnessSignIns(json: unknown): HarnessSignIn[] {
	if (!json || typeof json !== "object" || Array.isArray(json)) return [];
	const signIns: HarnessSignIn[] = [];
	for (const [provider, credential] of Object.entries(json as Record<string, unknown>)) {
		const type = credential && typeof credential === "object" ? (credential as { type?: unknown }).type : undefined;
		if (type !== "oauth" && type !== "api_key") continue;
		signIns.push({ provider, type, ...(type === "oauth" ? oauthOwner(credential as Record<string, unknown>) : keyOwner(credential as Record<string, unknown>)) });
	}
	return signIns;
}

/** Claims of a JWT, without checking it: only read for display. */
export function jwtClaims(token: unknown): Record<string, unknown> | null {
	if (typeof token !== "string") return null;
	const payload = token.split(".")[1];
	if (!payload) return null;
	try {
		const base64 = payload.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(payload.length / 4) * 4, "=");
		const claims = JSON.parse(atob(base64)) as unknown;
		return claims && typeof claims === "object" ? (claims as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}

/** ChatGPT plans one person pays for. Any other named plan is a workspace's. */
const PERSONAL_CHATGPT_PLANS: ReadonlySet<string> = new Set(["free", "go", "plus", "pro", "prolite", "promax"]);

export function chatgptTeam(plan: unknown): SignInTeam | null {
	return typeof plan !== "string" || !plan ? null : { kind: PERSONAL_CHATGPT_PLANS.has(plan) ? "personal" : "team" };
}

type SignInOwner = Pick<HarnessSignIn, "email" | "team" | "planLabel">;

/** Whose a token is, by its own claims (OpenAI keeps the email and the plan under claims of its own). */
export function claimsOwner(claims: Record<string, unknown> | null): SignInOwner {
	const profile = claims?.["https://api.openai.com/profile"] as { email?: unknown } | undefined;
	const plan = (claims?.["https://api.openai.com/auth"] as { chatgpt_plan_type?: unknown } | undefined)?.chatgpt_plan_type;
	const email = [profile?.email, claims?.email].find(isEmail);
	const team = chatgptTeam(plan);
	const planLabel = typeof plan === "string" ? codexPlanLabel(plan) : null;
	return { ...(email ? { email } : {}), ...(team ? { team } : {}), ...(planLabel ? { planLabel } : {}) };
}

const isEmail = (value: unknown): value is string => typeof value === "string" && value.includes("@");

/**
 * Whose OAuth sign-in it is, from what it stores: an email pi kept, else the token's own claims; a Copilot sign-in on a
 * company's GitHub names that company's domain.
 */
function oauthOwner(credential: Record<string, unknown>): SignInOwner {
	const company = typeof credential.enterpriseUrl === "string" ? credential.enterpriseUrl.replace(/^https?:\/\//, "").replace(/\/.*$/, "") : "";
	return {
		...claimsOwner(jwtClaims(credential.access) ?? jwtClaims(credential.idToken)),
		...(isEmail(credential.email) ? { email: credential.email } : {}),
		...(company ? { team: { kind: "team" as const, name: company } } : {}),
	};
}

function keyOwner(credential: Record<string, unknown>): Pick<HarnessSignIn, "awsProfile"> {
	const profile = (credential.env as { AWS_PROFILE?: unknown } | null | undefined)?.AWS_PROFILE;
	return typeof profile === "string" && profile.trim() ? { awsProfile: profile.trim() } : {};
}

/** A signed-in provider's name on an account row; the runtime's provider list is not at hand there. */
const PROVIDER_NAMES: Record<string, string> = {
	anthropic: "Claude",
	"openai-codex": "ChatGPT (Codex)",
	openai: "OpenAI",
	"github-copilot": "GitHub Copilot",
	google: "Gemini",
	"google-vertex": "Vertex AI",
	openrouter: "OpenRouter",
	xai: "xAI",
	"amazon-bedrock": "Amazon Bedrock",
	"ant-ling": "Ant Ling",
	azure: "Azure OpenAI",
	baseten: "Baseten",
	cerebras: "Cerebras",
	"cloudflare-ai-gateway": "Cloudflare AI Gateway",
	"cloudflare-workers-ai": "Cloudflare Workers AI",
	deepseek: "DeepSeek",
	fireworks: "Fireworks",
	groq: "Groq",
	huggingface: "Hugging Face",
	"kimi-coding": "Kimi Code",
	meta: "Meta",
	minimax: "MiniMax",
	"minimax-cn": "MiniMax CN",
	mistral: "Mistral",
	moonshotai: "Moonshot AI",
	"moonshotai-cn": "Moonshot AI CN",
	nvidia: "NVIDIA",
	opencode: "OpenCode Zen",
	"opencode-go": "OpenCode Go",
	"qwen-token-plan": "Qwen Token Plan Team",
	"qwen-token-plan-cn": "Qwen Token Plan Team CN",
	"qwen-token-plan-individual": "Qwen Token Plan Individual",
	"qwen-token-plan-individual-cn": "Qwen Token Plan Individual CN",
	together: "Together",
	typesafe: "TypeSafe",
	"vercel-ai-gateway": "Vercel AI Gateway",
	xiaomi: "Xiaomi",
	"xiaomi-token-plan-ams": "Xiaomi Token Plan AMS",
	"xiaomi-token-plan-cn": "Xiaomi Token Plan CN",
	"xiaomi-token-plan-sgp": "Xiaomi Token Plan SGP",
	zai: "Z.AI",
	"zai-coding-cn": "Z.AI Coding CN",
};

export function harnessProviderName(providerId: string): string {
	return PROVIDER_NAMES[providerId] ?? providerId;
}

/** A sign-in's name where it differs by credential: OpenAI signed in with ChatGPT is a ChatGPT subscription, not an API key. */
const OAUTH_SIGN_IN_NAMES: Record<string, string> = { openai: SIGN_IN_NAMES.openai };

/** What one sign-in is, named the way the sign-in button named it; an API key sign-in gets "API key" added by the view. */
export function harnessSignInName(signIn: HarnessSignInKind): string {
	return (signIn.type === "oauth" ? OAUTH_SIGN_IN_NAMES[signIn.provider] : undefined) ?? harnessProviderName(signIn.provider);
}
