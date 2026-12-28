/**
 * Whose a dev3 harness sign-in is when its token does not say. A Claude subscription token is opaque, so two Claude
 * accounts looked the same; Anthropic's own profile endpoint names the email, the organization and the plan. They are kept in dev3's own file in the account dir: pi rewrites auth.json on every token refresh.
 */
import { claudePlanLabel } from "../../shared/agent-accounts";
import { claudeSubscriptionKey } from "../../shared/claude-config-dir";
import type { SignInTeam } from "../../shared/harness-accounts";
import { createLogger } from "../logger";
import { oauthAccessTokens, readProfiles, record, type SignInProfile, shortHash, writeProfiles } from "./profile-store";

const log = createLogger("harness-profile");

const ANTHROPIC_PROFILE_URL = "https://api.anthropic.com/api/oauth/profile";
const FETCH_TIMEOUT_MS = 10_000;

/** A plan changes under the same sign-in, so an answer is asked for again after this long. */
const PROFILE_FRESH_MS = 24 * 60 * 60_000;

/** The provider answered for all of it, lately: what was stored before dev3 kept teams, plans or subscription ids is asked about once more. */
const answered = (profile: SignInProfile | undefined): boolean => !!profile?.email && profile.team !== undefined && profile.planLabel !== undefined && profile.subscription !== undefined && Date.now() - (profile.checkedAt ?? 0) < PROFILE_FRESH_MS;

const PERSONAL_CLAUDE_PLANS: ReadonlySet<unknown> = new Set(["claude_free", "claude_pro", "claude_max"]);

/** Anthropic gives every person an organization of their own, named after the email: that one is no team. */
function claudeTeam(organization: unknown, email: string): SignInTeam | null {
	const { name, organization_type: type } = record(organization);
	if (PERSONAL_CLAUDE_PLANS.has(type) || name === `${email}'s Organization`) return { kind: "personal" };
	if (typeof name === "string" && name.trim()) return { kind: "team", name: name.trim() };
	return type === "claude_team" || type === "claude_enterprise" ? { kind: "team" } : null;
}

/** The answer names the organization's tier only. That is the person's plan in an organization of their own; in a team it says nothing of the seat's. */
function claudePlan(organization: unknown, team: SignInTeam | null): string | null {
	if (team?.kind !== "personal") return null;
	const { rate_limit_tier: tier, organization_type: type } = record(organization);
	if (typeof tier === "string" && tier.startsWith("default_claude_")) return claudePlanLabel(tier);
	return type === "claude_max" ? "Max" : type === "claude_pro" ? "Pro" : null;
}

/** Providers whose OAuth token is opaque but whose profile endpoint names the account. */
const PROFILE_LOOKUPS: Record<string, (access: string, fetchImpl: typeof fetch) => Promise<Required<Omit<SignInProfile, "checkedAt" | "subject">> | null>> = {
	anthropic: async (access, fetchImpl) => {
		const response = await fetchImpl(ANTHROPIC_PROFILE_URL, {
			headers: { Authorization: `Bearer ${access}`, "Content-Type": "application/json" },
			signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
		});
		if (!response.ok) throw new Error(`profile lookup answered ${response.status}`);
		const { account, organization } = record(await response.json());
		const { email, uuid } = record(account);
		const { uuid: organizationUuid } = record(organization);
		if (typeof email !== "string" || !email.includes("@")) return null;
		const team = claudeTeam(organization, email);
		const id = (value: unknown) => (typeof value === "string" && value ? value : null);
		return { email, team, planLabel: claudePlan(organization, team), subscription: claudeSubscriptionKey({ accountId: id(uuid), organizationId: id(organizationUuid) }) };
	},
};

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
		const key = `${accountId}:${provider}:${shortHash(access)}`;
		if (!lookup || answered(known[provider]) || attempted.has(key)) continue;
		// An expired token (pi stores `expires` in ms and refreshes on use) can only answer 401: wait for pi's refresh.
		if (expires !== undefined && expires <= Date.now()) continue;
		attempted.add(key);
		try {
			const before = known[provider];
			const profile = (await lookup(access, fetchImpl)) ?? (before?.email ? { ...before, team: before.team ?? null, planLabel: before.planLabel ?? null, subscription: before.subscription ?? null } : null);
			if (!profile) continue;
			// The sign-in may have changed while the lookup ran: an old token's owner is not the new one's.
			if (oauthAccessTokens(agentDir)[provider]?.access !== access) continue;
			writeProfiles(agentDir, { ...readProfiles(agentDir), [provider]: { ...profile, checkedAt: Date.now() } });
			added = true;
		} catch (error) {
			log.warn("Could not look up the owner of a dev3 harness sign-in", { accountId, provider, error: String((error as Error)?.message ?? error) });
		}
	}
	return added;
}
