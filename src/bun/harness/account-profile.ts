/**
 * Whose a dev3 harness sign-in is when its token does not say. A Claude subscription token is opaque, so two Claude
 * accounts looked the same; Anthropic's own profile endpoint names the email and the organization. They are kept in dev3's own file in the account dir: pi rewrites auth.json on every token refresh.
 */
import { createHash } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SignInTeam } from "../../shared/harness-accounts";
import { createLogger } from "../logger";

const log = createLogger("harness-profile");

const PROFILE_FILE = "dev3-profile.json";
const ANTHROPIC_PROFILE_URL = "https://api.anthropic.com/api/oauth/profile";
const FETCH_TIMEOUT_MS = 10_000;

/** One sign-in's owner. `team: null`: the provider was asked and named none. */
export interface SignInProfile {
	email?: string;
	team?: SignInTeam | null;
}

type Profiles = Record<string, SignInProfile>;

function profileFile(agentDir: string): string {
	return join(agentDir, PROFILE_FILE);
}

const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

function storedTeam(value: unknown): SignInTeam | null {
	const { kind, name } = record(value);
	if (kind === "personal") return { kind };
	return kind === "team" ? { kind, ...(typeof name === "string" && name ? { name } : {}) } : null;
}

/** Provider id → its owner, as last looked up; a missing or unreadable file reads as none. */
export function readProfiles(agentDir: string): Profiles {
	const profiles: Profiles = {};
	try {
		const { emails, teams } = record(JSON.parse(readFileSync(profileFile(agentDir), "utf8")));
		for (const [provider, email] of Object.entries(record(emails))) if (typeof email === "string" && email.includes("@")) profiles[provider] = { email };
		for (const [provider, team] of Object.entries(record(teams))) profiles[provider] = { ...profiles[provider], team: storedTeam(team) };
	} catch {
		// Never looked up, or damaged: the lookup writes it again.
	}
	return profiles;
}

/** `emails` keeps the shape older versions of dev3 read; one that rewrites the file drops `teams`. */
function writeProfiles(agentDir: string, profiles: Profiles): void {
	const target = profileFile(agentDir);
	const tmp = `${target}.${process.pid}.tmp`;
	const emails = Object.fromEntries(Object.entries(profiles).flatMap(([provider, { email }]) => (email ? [[provider, email]] : [])));
	const teams = Object.fromEntries(Object.entries(profiles).flatMap(([provider, { team }]) => (team !== undefined ? [[provider, team]] : [])));
	writeFileSync(tmp, JSON.stringify({ emails, teams }, null, 2), { mode: 0o600 });
	renameSync(tmp, target);
}

/** The provider answered for both: an email from before dev3 kept teams is asked about once more. */
const answered = (profile: SignInProfile | undefined): boolean => !!profile?.email && profile.team !== undefined;

/** A new sign-in may be another person's account: what was known of the old one must not outlive it. */
export function forgetProfiles(agentDir: string): void {
	if (Object.keys(readProfiles(agentDir)).length > 0) writeProfiles(agentDir, {});
}

const PERSONAL_CLAUDE_PLANS: ReadonlySet<unknown> = new Set(["claude_free", "claude_pro", "claude_max"]);

/** Anthropic gives every person an organization of their own, named after the email: that one is no team. */
function claudeTeam(organization: unknown, email: string): SignInTeam | null {
	const { name, organization_type: type } = record(organization);
	if (PERSONAL_CLAUDE_PLANS.has(type) || name === `${email}'s Organization`) return { kind: "personal" };
	if (typeof name === "string" && name.trim()) return { kind: "team", name: name.trim() };
	return type === "claude_team" || type === "claude_enterprise" ? { kind: "team" } : null;
}

/** Providers whose OAuth token is opaque but whose profile endpoint names the account. */
const PROFILE_LOOKUPS: Record<string, (access: string, fetchImpl: typeof fetch) => Promise<Required<SignInProfile> | null>> = {
	anthropic: async (access, fetchImpl) => {
		const response = await fetchImpl(ANTHROPIC_PROFILE_URL, {
			headers: { Authorization: `Bearer ${access}`, "Content-Type": "application/json" },
			signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
		});
		if (!response.ok) throw new Error(`profile lookup answered ${response.status}`);
		const { account, organization } = record(await response.json());
		const { email } = record(account);
		return typeof email === "string" && email.includes("@") ? { email, team: claudeTeam(organization, email) } : null;
	},
};

type OAuthToken = { access: string; expires?: number };

function oauthAccessTokens(agentDir: string): Record<string, OAuthToken> {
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

/** Names one token without keeping it: pi's refresh writes a new token, which earns a new attempt. */
function tokenKey(access: string): string {
	return createHash("sha256").update(access).digest("hex").slice(0, 16);
}

/**
 * Looks up and stores the owners an account's sign-ins do not name. Resolves true when one was added.
 * Each token is tried once per `attempted` set, so a failing lookup is not retried on every list, yet
 * an expired token's 401 does not stick once pi refreshes it (never from here: refresh tokens
 * rotate, so only the account's worker renews one, under pi's auth.json lock).
 */
export async function fillProfiles(
	accountId: string,
	agentDir: string,
	attempted: Set<string>,
	fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
	const known = readProfiles(agentDir);
	let added = false;
	for (const [provider, { access, expires }] of Object.entries(oauthAccessTokens(agentDir))) {
		const lookup = PROFILE_LOOKUPS[provider];
		const key = `${accountId}:${provider}:${tokenKey(access)}`;
		if (!lookup || answered(known[provider]) || attempted.has(key)) continue;
		// An expired token (pi stores `expires` in ms and refreshes on use) can only answer 401: wait for pi's refresh.
		if (expires !== undefined && expires <= Date.now()) continue;
		attempted.add(key);
		try {
			const email = known[provider]?.email;
			const profile = (await lookup(access, fetchImpl)) ?? (email ? { email, team: null } : null);
			if (!profile) continue;
			// The sign-in may have changed while the lookup ran: an old token's owner is not the new one's.
			if (oauthAccessTokens(agentDir)[provider]?.access !== access) continue;
			writeProfiles(agentDir, { ...readProfiles(agentDir), [provider]: profile });
			added = true;
		} catch (error) {
			log.warn("Could not look up the owner of a dev3 harness sign-in", { accountId, provider, error: String((error as Error)?.message ?? error) });
		}
	}
	return added;
}
