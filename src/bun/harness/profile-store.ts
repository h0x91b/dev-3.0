/**
 * `dev3-profile.json` in an account's dir: whose each sign-in is, where its token does not say. The host fills it for
 * Claude (`account-profile.ts`); the account's worker for "Sign in with ChatGPT", from the `id_token` OpenAI sends with
 * its tokens, which pi drops. No logger: the worker loads this. See decisions/2026/12/26/chatgpt-sign-in-named-by-id-token.md.
 */
import { createHash } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { claimsOwner, jwtClaims, type SignInTeam } from "../../shared/harness-accounts";

export const PROFILE_FILE = "dev3-profile.json";
const OPENAI = "openai";
/** pi's token endpoint for "Sign in with ChatGPT": a sign-in's code exchange and every renewal. */
const OPENAI_TOKEN_URL = "https://auth.openai.com/api/accounts/oauth/token";

/** One sign-in's owner. `null`: the provider was asked and named none. */
export interface SignInProfile {
	email?: string;
	team?: SignInTeam | null;
	planLabel?: string | null;
	/** When the provider last answered. */
	checkedAt?: number;
	/** Hash of the subject it is about, where the sign-in's token names one: another person's token never gets it. */
	subject?: string;
	/** Digest of the person and the organization (`claudeSubscriptionKey`): the same subscription in a terminal has the same one. Absent: a dev3 that did not keep it asked. */
	subscription?: string | null;
}

type Profiles = Record<string, SignInProfile>;

function profileFile(agentDir: string): string {
	return join(agentDir, PROFILE_FILE);
}

export const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

function storedTeam(value: unknown): SignInTeam | null {
	const { kind, name } = record(value);
	if (kind === "personal") return { kind };
	return kind === "team" ? { kind, ...(typeof name === "string" && name ? { name } : {}) } : null;
}

/** Provider id → its owner, as last looked up; a missing or unreadable file reads as none. */
export function readProfiles(agentDir: string): Profiles {
	const profiles: Profiles = {};
	try {
		const { emails, teams, plans, checked, subjects, subscriptions } = record(JSON.parse(readFileSync(profileFile(agentDir), "utf8")));
		for (const [provider, email] of Object.entries(record(emails))) if (typeof email === "string" && email.includes("@")) profiles[provider] = { email };
		for (const [provider, team] of Object.entries(record(teams))) profiles[provider] = { ...profiles[provider], team: storedTeam(team) };
		for (const [provider, plan] of Object.entries(record(plans))) profiles[provider] = { ...profiles[provider], planLabel: typeof plan === "string" && plan ? plan : null };
		for (const [provider, at] of Object.entries(record(checked))) if (typeof at === "number") profiles[provider] = { ...profiles[provider], checkedAt: at };
		for (const [provider, subject] of Object.entries(record(subjects))) if (typeof subject === "string") profiles[provider] = { ...profiles[provider], subject };
		for (const [provider, key] of Object.entries(record(subscriptions))) profiles[provider] = { ...profiles[provider], subscription: typeof key === "string" && key ? key : null };
	} catch {
		// Never looked up, or damaged: the lookup writes it again.
	}
	return profiles;
}

/** `emails` keeps the shape older versions of dev3 read; one that rewrites the file drops the rest. */
export function writeProfiles(agentDir: string, profiles: Profiles): void {
	const target = profileFile(agentDir);
	const tmp = `${target}.${process.pid}.tmp`;
	const each = <K extends keyof SignInProfile>(key: K) => Object.fromEntries(Object.entries(profiles).flatMap(([provider, profile]) => (profile[key] !== undefined ? [[provider, profile[key]]] : [])));
	writeFileSync(tmp, JSON.stringify({ emails: each("email"), teams: each("team"), plans: each("planLabel"), checked: each("checkedAt"), subjects: each("subject"), subscriptions: each("subscription") }, null, 2), { mode: 0o600 });
	renameSync(tmp, target);
}

type OAuthToken = { access: string; expires?: number };

export function oauthAccessTokens(agentDir: string): Record<string, OAuthToken> {
	try {
		const auth = JSON.parse(readFileSync(join(agentDir, "auth.json"), "utf8")) as Record<string, { type?: unknown; access?: unknown; expires?: unknown }>;
		const tokens: Record<string, OAuthToken> = {};
		for (const [provider, credential] of Object.entries(auth ?? {})) {
			if (credential?.type !== "oauth" || typeof credential.access !== "string" || !credential.access) continue;
			tokens[provider] = { access: credential.access, ...(typeof credential.expires === "number" ? { expires: credential.expires } : {}) };
		}
		return tokens;
	} catch {
		return {};
	}
}

/** Names a token or a subject without keeping it. */
export function shortHash(value: string): string {
	return createHash("sha256").update(value).digest("hex").slice(0, 16);
}

const subjectOf = (access: unknown): string | null => {
	const sub = jwtClaims(access)?.sub;
	return typeof sub === "string" && sub ? shortHash(sub) : null;
};

/** What is known of an OpenAI sign-in's owner; null for a profile about anyone but the token's own subject. */
export function openaiProfile(profiles: Profiles, access: unknown): SignInProfile | null {
	const profile = profiles[OPENAI];
	return profile?.subject && profile.subject === subjectOf(access) ? profile : null;
}

/** A new sign-in may be another person's account: only what is bound to the token now stored may outlive the old one. */
export function forgetProfiles(agentDir: string): void {
	const profiles = readProfiles(agentDir);
	if (Object.keys(profiles).length === 0) return;
	const kept = openaiProfile(profiles, oauthAccessTokens(agentDir)[OPENAI]?.access);
	writeProfiles(agentDir, kept ? { [OPENAI]: kept } : {});
}

/** Keeps whose the tokens of one answer are. A renewal need not name anybody, and then says nothing new. */
function noteOwner(agentDir: string, answer: unknown, signIn: boolean): void {
	const { access_token: access, id_token: idToken } = record(answer);
	const claims = jwtClaims(idToken);
	const subject = subjectOf(access);
	if (!claims || !subject || subject !== subjectOf(idToken)) return;
	const { email, team, planLabel } = claimsOwner(claims);
	if (!email && !signIn) return;
	const profiles = readProfiles(agentDir);
	writeProfiles(agentDir, { ...profiles, [OPENAI]: { ...(email ? { email } : {}), team: team ?? null, planLabel: planLabel ?? null, checkedAt: Date.now(), subject } });
}

/** Reads the `id_token` of every OpenAI token answer this worker gets for the account; it asks for nothing itself. */
export function watchIdTokens(agentDir: string): void {
	const send = globalThis.fetch;
	const watched = async (...[input, init]: Parameters<typeof fetch>): Promise<Response> => {
		const response = await send(input, init);
		if (input !== OPENAI_TOKEN_URL || !response.ok) return response;
		try {
			noteOwner(agentDir, await response.clone().json(), new URLSearchParams(String(init?.body)).get("grant_type") === "authorization_code");
		} catch {
			// The name is a nicety: the sign-in or the renewal goes on without it.
		}
		return response;
	};
	globalThis.fetch = Object.assign(watched, { preconnect: send.preconnect });
}
