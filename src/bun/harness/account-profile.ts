/**
 * The email behind a dev3 harness sign-in whose token does not carry one. A Claude subscription token
 * is opaque, so two Claude accounts looked the same; Anthropic's own profile endpoint names the email.
 * It is kept in dev3's own file in the account dir: pi rewrites auth.json on every token refresh.
 */
import { createHash } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createLogger } from "../logger";

const log = createLogger("harness-profile");

const PROFILE_FILE = "dev3-profile.json";
const ANTHROPIC_PROFILE_URL = "https://api.anthropic.com/api/oauth/profile";
const FETCH_TIMEOUT_MS = 10_000;

type Emails = Record<string, string>;

function profileFile(agentDir: string): string {
	return join(agentDir, PROFILE_FILE);
}

/** Provider id → email, as last looked up; a missing or unreadable file reads as none. */
export function readProfileEmails(agentDir: string): Emails {
	try {
		const data = JSON.parse(readFileSync(profileFile(agentDir), "utf8")) as { emails?: unknown };
		const emails = data && typeof data === "object" && data.emails && typeof data.emails === "object" ? (data.emails as Record<string, unknown>) : {};
		return Object.fromEntries(Object.entries(emails).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].includes("@")));
	} catch {
		return {};
	}
}

function writeProfileEmails(agentDir: string, emails: Emails): void {
	const target = profileFile(agentDir);
	const tmp = `${target}.${process.pid}.tmp`;
	writeFileSync(tmp, JSON.stringify({ emails }, null, 2), { mode: 0o600 });
	renameSync(tmp, target);
}

/** A new sign-in may be another person's account: the old emails must not outlive it. */
export function forgetProfileEmails(agentDir: string): void {
	if (Object.keys(readProfileEmails(agentDir)).length > 0) writeProfileEmails(agentDir, {});
}

/** Providers whose OAuth token is opaque but whose profile endpoint names the account. */
const PROFILE_LOOKUPS: Record<string, (access: string, fetchImpl: typeof fetch) => Promise<string | null>> = {
	anthropic: async (access, fetchImpl) => {
		const response = await fetchImpl(ANTHROPIC_PROFILE_URL, {
			headers: { Authorization: `Bearer ${access}`, "Content-Type": "application/json" },
			signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
		});
		if (!response.ok) throw new Error(`profile lookup answered ${response.status}`);
		const body = (await response.json()) as { account?: { email?: unknown } };
		const email = body?.account?.email;
		return typeof email === "string" && email.includes("@") ? email : null;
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
 * Looks up and stores the emails an account's sign-ins are missing. Resolves true when one was added.
 * Each token is tried once per `attempted` set, so a failing lookup is not retried on every list, yet
 * an expired token's 401 does not stick once pi refreshes it (never from here: refresh tokens
 * rotate, so only the account's worker renews one, under pi's auth.json lock).
 */
export async function fillProfileEmails(
	accountId: string,
	agentDir: string,
	attempted: Set<string>,
	fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
	const known = readProfileEmails(agentDir);
	let added = false;
	for (const [provider, { access, expires }] of Object.entries(oauthAccessTokens(agentDir))) {
		const lookup = PROFILE_LOOKUPS[provider];
		const key = `${accountId}:${provider}:${tokenKey(access)}`;
		if (!lookup || known[provider] || attempted.has(key)) continue;
		// An expired token (pi stores `expires` in ms and refreshes on use) can only answer 401: wait for pi's refresh.
		if (expires !== undefined && expires <= Date.now()) continue;
		attempted.add(key);
		try {
			const email = await lookup(access, fetchImpl);
			if (!email) continue;
			// The sign-in may have changed while the lookup ran: an old token's email is not the new one's.
			if (oauthAccessTokens(agentDir)[provider]?.access !== access) continue;
			writeProfileEmails(agentDir, { ...readProfileEmails(agentDir), [provider]: email });
			added = true;
		} catch (error) {
			log.warn("Could not look up the email of a dev3 harness sign-in", { accountId, provider, error: String((error as Error)?.message ?? error) });
		}
	}
	return added;
}
