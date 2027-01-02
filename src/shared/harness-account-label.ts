/**
 * How dev3 names one of its accounts, everywhere: who serves and pays for the chosen model (provider, email, team or
 * personal), then the name the user typed. An automatic name is never shown as a fact: it was made from the first sign-in
 * and an account can hold several. See decisions/2026/12/24/name-accounts-by-their-sign-in.md.
 */
import { type HarnessSignIn, harnessProviderName, harnessSignInName, providerFamily } from "./harness-accounts";

/** What a label is made from; `label` is the stored name, automatic or typed. */
export interface NamedAccount {
	label: string;
	/** Who chose the stored name; absent on accounts from before dev3 kept it, or after an older dev3 rewrote the file. */
	named?: "auto" | "user";
	signIns?: readonly HarnessSignIn[];
}

/** The label's few words, in the reader's language. */
export interface AccountLabelWords {
	apiKey: (provider: string) => string;
	awsProfile: (profile: string) => string;
	personal: string;
	team: (name: string) => string;
	unnamedTeam: string;
	/** Said instead of a bare provider word. */
	unknown: string;
	/** The same, where signing in again would tell. */
	signInAgain: string;
	/** Said of a sign-in that is another program's. */
	borrowed: string;
	ownName: (name: string) => string;
}

export interface AccountLabelPart {
	text: string;
	/** Names a person or a team: streamer mode blurs it, telemetry never gets it. */
	private?: true;
}

export interface AccountLabel {
	/** One list of facts for each sign-in it speaks of: one for a chosen model, else all of the account's. */
	signIns: AccountLabelPart[][];
	/** The name the user typed; null when the stored one is automatic or repeats a fact. */
	ownName: string | null;
}

/** Every name dev3 has given an account by itself: the first sign-in's button text, or its key's name. */
const AUTOMATIC_NAMES: ReadonlySet<string> = new Set([
	"Claude", "ChatGPT", "ChatGPT (Codex)", "ChatGPT (OpenAI)", "GitHub Copilot", "SuperGrok or X Premium", "Kimi Code", "Meta", "OpenRouter",
	"AWS credentials or bearer token", "Google Cloud credentials", "GitHub Copilot token", "Hugging Face token",
	...["Ant Ling", "Anthropic", "Azure OpenAI", "Baseten", "Cerebras", "Cloudflare", "DeepSeek", "Fireworks", "Gemini", "Groq", "Kimi", "Meta Model", "MiniMax", "MiniMax CN", "Mistral", "Moonshot AI", "NVIDIA", "OpenAI", "OpenCode", "OpenRouter", "Qwen Token Plan Team", "Qwen Token Plan Team CN", "Qwen Token Plan Individual", "Qwen Token Plan Individual CN", "Radius", "Together", "TypeSafe", "Vercel AI Gateway", "xAI", "Xiaomi", "Xiaomi Token Plan AMS", "Xiaomi Token Plan CN", "Xiaomi Token Plan SGP", "Z.AI", "Z.AI Coding CN"].map((name) => `${name} API key`),
].map((name) => name.toLowerCase()));

export function isAutomaticAccountName(name: string): boolean {
	const lower = name.trim().toLowerCase();
	return AUTOMATIC_NAMES.has(lower) || lower.startsWith("amazon bedrock · ");
}

/** The name the user gave the account; null for an automatic one. */
export function accountOwnName({ label, named }: NamedAccount): string | null {
	const name = label.trim();
	return !name || named === "auto" || (named === undefined && isAutomaticAccountName(name)) ? null : name;
}

/** The sign-in an account serves `provider` with; ChatGPT's two keys stand for each other, as they do for a model. */
export function signInOf(signIns: readonly HarnessSignIn[] | undefined, provider: string): HarnessSignIn | null {
	return signIns?.find((signIn) => signIn.provider === provider) ?? signIns?.find((signIn) => providerFamily(signIn.provider) === providerFamily(provider)) ?? null;
}

/** What one sign-in is, and whose. */
export function signInFacts(words: AccountLabelWords, signIn: HarnessSignIn): AccountLabelPart[] {
	const { email, awsProfile, team } = signIn;
	const name = harnessSignInName(signIn);
	const whose: AccountLabelPart[] = [
		...(email ? [{ text: email, private: true as const }] : []),
		...(awsProfile ? [{ text: words.awsProfile(awsProfile), private: true as const }] : []),
		...(team ? [team.kind === "personal" ? { text: words.personal } : team.name ? { text: words.team(team.name), private: true as const } : { text: words.unnamedTeam }] : []),
	];
	return [{ text: signIn.type === "api_key" && !awsProfile ? words.apiKey(name) : name }, ...(whose.length ? whose : [{ text: signIn.signInAgain ? words.signInAgain : words.unknown }]), ...(signIn.borrowed && words.borrowed ? [{ text: words.borrowed }] : [])];
}

/** The account as it serves `provider`; without one, everything it is signed in with. */
export function accountLabel(words: AccountLabelWords, account: NamedAccount, provider?: string | null): AccountLabel {
	const own = accountOwnName(account);
	const all = account.signIns ?? [];
	const found = provider ? signInOf(all, provider) : null;
	const named = found ? [found] : provider ? [] : all;
	if (!named.length && !provider) return { signIns: [[{ text: own ?? account.label, private: true }]], ownName: null };
	const signIns: AccountLabelPart[][] = named.length ? named.map((signIn) => signInFacts(words, signIn)) : [[{ text: harnessProviderName(provider!) }, { text: words.unknown }]];
	// People name an account by its email: beside it "no email known" would read as nonsense.
	const facts = own?.includes("@") ? signIns.map((parts) => parts.filter((part) => part.text !== words.unknown && part.text !== words.signInAgain)) : signIns;
	return { signIns: facts, ownName: own && !named.some((signIn) => signIn.email === own) ? own : null };
}

export function accountLabelText(words: AccountLabelWords, account: NamedAccount, provider?: string | null): string {
	const { signIns, ownName } = accountLabel(words, account, provider);
	const facts = signIns.map((parts) => parts.map((part) => part.text).join(" · ")).join(" + ");
	return ownName ? `${facts} · ${words.ownName(ownName)}` : facts;
}
