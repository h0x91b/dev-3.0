/**
 * Agent account switcher — pure types + identity parsing shared by the bun
 * process and the renderer. No fs / API calls here; everything operates on
 * already-read JSON payloads.
 *
 * Data sources (all local):
 * - Claude Code: `.claude.json` → `.oauthAccount` {emailAddress,
 *   organizationName, userRateLimitTier, accountUuid, ...}.
 * - Codex: `auth.json` → `tokens.id_token` (JWT whose payload carries `email`
 *   and the `https://api.openai.com/auth` claim with `chatgpt_plan_type` +
 *   `chatgpt_account_id`) and `tokens.account_id`.
 * - Oh My Pi: `omp usage accounts --json` → `{accounts:[{provider,
 *   identityKey, orgName?}]}` — omp's own token-free listing of its OAuth rows.
 * - Pi: the provider ids and credential types in the account's `auth.json`
 *   (pi's documented credential file); values are never read.
 * - Antigravity (agy): `id_token_email` of `antigravity-oauth-token` under the
 *   account's own HOME; no other key of that file is read.
 */

import { agentKey } from "./agent-adapters/families";
import type { AgentFamily } from "./types";

export type AgentAccountKind = "claude" | "codex" | "omp" | "pi" | "agy";
export const AGENT_ACCOUNT_KINDS: readonly AgentAccountKind[] = ["claude", "codex", "omp", "pi", "agy"];

/** Harnesses whose managed account is an agent dir passed as PI_CODING_AGENT_DIR. */
export type AgentDirAccountKind = "omp" | "pi";
export const AGENT_DIR_ACCOUNT_KINDS: readonly AgentDirAccountKind[] = ["omp", "pi"];

export function isAgentDirAccountKind(kind: AgentAccountKind): kind is AgentDirAccountKind {
	return kind === "omp" || kind === "pi";
}

/** Launch-time account choice meaning "let the usage-balanced router pick".
 *  Never persisted on a launched pane: the resolved account id replaces it.
 *  Real account ids are `crypto.randomUUID()`s, so it cannot collide. */
export const AUTO_ACCOUNT_ID = "auto";

export function isAutoAccountId(accountId: string | null | undefined): accountId is typeof AUTO_ACCOUNT_ID {
	return accountId === AUTO_ACCOUNT_ID;
}

/**
 * dev3 Agent only: the picked model needs another way to pay, and the user has not said which account that is. Kept in
 * the variant, so a redrawn dialog still asks; no launch starts on it.
 */
export const UNPICKED_ACCOUNT_ID = "unpicked";

/** Harnesses whose limits dev3 reads, so Auto can balance them. */
export type RoutableAccountKind = "claude" | "codex" | "agy";
export const ROUTABLE_ACCOUNT_KINDS: readonly RoutableAccountKind[] = ["claude", "codex", "agy"];

export function isRoutableAccountKind(kind: string | null | undefined): kind is RoutableAccountKind {
	return kind === "claude" || kind === "codex" || kind === "agy";
}

/** The account registry an agent draws from, keyed like the backend: a declared family wins over the
 *  command. Path prefixes and wrapper args ("/opt/bin/claude --foo") are tolerated. */
export function agentAccountKind(baseCommand: string, agentFamily?: AgentFamily): AgentAccountKind | null {
	const key = agentKey(baseCommand.trim().split(/\s+/)[0] ?? "", agentFamily);
	return AGENT_ACCOUNT_KINDS.find((kind) => kind === key) ?? null;
}

/** Set on an agy launch that runs on a managed account (HOME itself is set beside them). Every other
 *  agy launch unsets them: the long-lived tmux server keeps the env of earlier launches. */
export const AGY_FILE_TOKEN_ENV = "AGY_CLI_FORCE_FILE_TOKEN_STORAGE";
export const AGY_ACCOUNT_DIR_ENV = "DEV3_AGY_ACCOUNT_DIR";
export const AGY_ACCOUNT_ID_ENV = "DEV3_AGY_ACCOUNT_ID";
/** Set only by the sign-in of an account, never by a task launch or a resume. */
export const AGY_ACCOUNT_LOGIN_ENV = "DEV3_AGY_ACCOUNT_LOGIN";
export const AGY_ACCOUNT_ENV_KEYS: readonly string[] = [AGY_FILE_TOKEN_ENV, AGY_ACCOUNT_DIR_ENV, AGY_ACCOUNT_ID_ENV, AGY_ACCOUNT_LOGIN_ENV];

/** agy keeps `<home>/.gemini/antigravity-cli`; an account's HOME is `<account dir>/home`. */
export const AGY_ACCOUNT_HOME_DIR = "home";

/** One provider sign-in held inside a managed agent-dir account. A single agent
 *  dir can hold several (`/login` to ChatGPT and to Copilot, say). */
export interface ProviderLogin {
	/** Provider id, e.g. "openai-codex", "github-copilot". */
	provider: string;
	/** omp's `email:…|org:…` identity key; null when the provider reports none. */
	identityKey: string | null;
	orgName: string | null;
	/** pi only: how the provider is signed in. */
	authType?: "oauth" | "api_key";
}

/** How a managed account authenticates: an OAuth login (subscription) or an
 *  API profile (custom endpoint / API key / env vars, no login at all). */
export type AgentAccountAuth = "oauth" | "api";

/** The four Claude Code model-alias slots an API profile can override. Each maps
 *  to `ANTHROPIC_DEFAULT_<SLOT>_MODEL` (+ `_NAME` / `_DESCRIPTION`). Display order
 *  = most-capable first (Fable is currently the top model, above Opus). */
export type ClaudeModelSlot = "opus" | "sonnet" | "haiku" | "fable";
export const CLAUDE_MODEL_SLOTS: ClaudeModelSlot[] = ["fable", "opus", "sonnet", "haiku"];

/** Classify a concrete Claude model id into its alias slot. dev3 presets pass
 *  concrete ids, not the slot aliases, so slot-keyed env vars alone never bind. */
export function claudeModelFamily(modelId: string): ClaudeModelSlot | null {
	const m = modelId.toLowerCase();
	return CLAUDE_MODEL_SLOTS.find((slot) => m.includes(slot)) ?? null;
}

/** Per-slot model override: the provider model id plus optional display
 *  name/description surfaced by Claude Code's `/model` picker. */
export interface ClaudeSlotModel {
	id: string;
	name?: string;
	description?: string;
}

export type ClaudeSlotModels = Partial<Record<ClaudeModelSlot, ClaudeSlotModel>>;

/** Sentinel value in a session-env record meaning "actively unset this variable
 *  in the launched shell" (emitted as `unset KEY` instead of `export KEY=…`).
 *  Needed because a previously active API profile leaks its ANTHROPIC_* vars
 *  into the long-lived tmux server env — merely omitting them from the next
 *  launch is not enough, they must be explicitly removed. */
export const ENV_UNSET = "\u0000dev3:unset\u0000";

/** Every fixed env var the Claude API-profile mechanism can set. When the
 *  active selection does not set one of these, it is actively unset so a value
 *  leaked from a previously active profile (or the ambient shell) cannot hijack
 *  the session's auth or model routing. */
export function claudeApiProfileEnvKeys(): string[] {
	const keys = ["CLAUDE_CONFIG_DIR", "ANTHROPIC_BASE_URL", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_MODEL"];
	for (const slot of CLAUDE_MODEL_SLOTS) {
		const prefix = `ANTHROPIC_DEFAULT_${slot.toUpperCase()}_MODEL`;
		keys.push(prefix, `${prefix}_NAME`, `${prefix}_DESCRIPTION`);
	}
	return keys;
}

/** Display-safe description of a Claude API profile. `hasApiKey` tells the UI a
 *  key is stored; the key value travels only in the on-demand edit draft, never
 *  in the bulk accounts list. */
export interface AgentApiProfileInfo {
	baseUrl: string | null;
	/** Master override: one model id fanned out to every slot (wins over slotModels). */
	model: string | null;
	/** Per-slot overrides (ids + display metadata; used when no master is set). */
	slotModels: ClaudeSlotModels;
	hasApiKey: boolean;
	/** Names (not values) of extra env vars carried by the profile. */
	envKeys: string[];
}

export interface AgentAccountIdentity {
	/** Login email, when known. */
	email: string | null;
	/** Claude organization or resolved ChatGPT workspace name, when known. */
	organization: string | null;
	/** Raw plan/tier string (e.g. "default_claude_max_5x", "plus"). */
	plan: string | null;
	/** Human-readable plan label derived from `plan` (e.g. "Max 5x", "Plus"). */
	planLabel: string | null;
	/** Stable provider-side account id. For Codex, `account_id` is the selected
	 *  ChatGPT workspace id, while `chatgpt_user_id` identifies the person. */
	accountId: string | null;
	/** Codex only: the person's `chatgpt_user_id`, when the id_token carries it. */
	userId?: string | null;
	/** Claude only: `organizationUuid`. One person (`accountId`) can sign in to
	 *  several orgs with one email, and org names are not unique. */
	organizationId?: string | null;
}

export interface AgentAccount {
	id: string;
	kind: AgentAccountKind;
	/** User-editable display name (defaults to the login email). */
	label: string;
	/** Re-derived from the stored credentials on every list — never persisted. */
	identity: AgentAccountIdentity | null;
	/** "oauth" (default) or "api" for API/custom-endpoint profiles. */
	auth: AgentAccountAuth;
	/** Present only when auth === "api". */
	api: AgentApiProfileInfo | null;
	/** omp and pi accounts only: the provider sign-ins found at the last verification. */
	providerLogins?: ProviderLogin[];
	/** Names (never values) of the extra env vars every launch on this account gets.
	 *  Not set for a Claude API profile: its env lives in `api`. */
	envKeys?: string[];
	createdAt: number;
}

export interface AgentAccountsState {
	claude: {
		accounts: AgentAccount[];
		/** Active managed account; null = system login (~/.claude, no env override). */
		activeId: string | null;
		/** Claude Code's own default config dir (`<home>/.claude`), used by any
		 *  session no managed account or project pin redirects. Absolute. */
		systemConfigDir: string;
		/** Identity of the system login parsed from ~/.claude.json (null when absent). */
		systemIdentity: AgentAccountIdentity | null;
		/** New launches left on the default go to Auto (the usage-balanced router). */
		autoDefault?: boolean;
		/** Exclusion keys of the logins Auto never picks in any project. */
		autoExcluded?: string[];
	};
	codex: {
		accounts: AgentAccount[];
		/** Snapshot matching the current ~/.codex/auth.json; null = unmanaged/none. */
		activeId: string | null;
		/** Identity currently held by ~/.codex/auth.json (null when absent/unreadable). */
		currentIdentity: AgentAccountIdentity | null;
		/** New launches left on the default go to Auto (the usage-balanced router). */
		autoDefault?: boolean;
		/** Exclusion keys of the logins Auto never picks in any project. */
		autoExcluded?: string[];
	};
	omp: {
		accounts: AgentAccount[];
		/** Default account for new omp launches; null = omp's own ~/.omp/agent. */
		activeId: string | null;
	};
	pi: {
		accounts: AgentAccount[];
		/** Default account for new pi launches; null = pi's own ~/.pi/agent. */
		activeId: string | null;
	};
	agy: {
		accounts: AgentAccount[];
		/** Default account for new agy launches; null = the system login (the real HOME). */
		activeId: string | null;
		/** The host can run managed agy accounts; false on Windows. */
		supported: boolean;
		/** New launches left on the default go to Auto (the usage-balanced router). */
		autoDefault?: boolean;
		/** Exclusion keys of the accounts Auto never picks in any project. */
		autoExcluded?: string[];
	};
}

/**
 * Where an in-app sign-in stands. `running`/`exited`/`missing-executable` keep
 * watching the staging dir, so a login finished in any terminal still lands;
 * `succeeded`, `added-unsigned`, `failed` and `expired` are final.
 */
export type AccountLoginPhase =
	| "ready"
	| "running"
	| "verifying"
	| "succeeded"
	| "added-unsigned"
	| "exited"
	| "missing-executable"
	| "failed"
	| "expired";

/** Phases in which a sign-in still holds its CLI's single slot. */
export const ACTIVE_LOGIN_PHASES: ReadonlySet<AccountLoginPhase> = new Set(["ready", "running", "verifying", "exited", "missing-executable"]);

/** Why the host refuses "start" or "add without signing in" for a sign-in someone else already moved on. */
export const ACCOUNT_LOGIN_ENDED_MESSAGE = "This sign-in has already ended.";
export const ACCOUNT_LOGIN_STARTED_MESSAGE = "This sign-in has already started.";
export const ACCOUNT_LOGIN_NOT_ADDABLE_MESSAGE = "This sign-in can no longer be added without signing in.";
export const ACCOUNT_LOGIN_FOUND_MESSAGE = "A sign-in was found — wait for dev3 to confirm it.";

/** RPC errors cross as text, so a refusal is told apart by its fixed message: the record is no longer ours to close. */
export function isAccountLoginRefusal(err: unknown): boolean {
	const text = err instanceof Error ? err.message : String(err);
	return [ACCOUNT_LOGIN_ENDED_MESSAGE, ACCOUNT_LOGIN_STARTED_MESSAGE, ACCOUNT_LOGIN_NOT_ADDABLE_MESSAGE, ACCOUNT_LOGIN_FOUND_MESSAGE].some((m) => text.includes(m));
}

/** The provider wrote a login, but its own status does not confirm it (yet). */
export type AccountLoginPendingReason = "status-unavailable" | "status-mismatch";

/** One sign-in owned by the backend host. Never carries terminal output or credentials. */
export interface AccountLoginState {
	loginId: string;
	kind: AgentAccountKind;
	phase: AccountLoginPhase;
	/** PTY session key for the embedded terminal; null when no process could start. */
	sessionKey: string | null;
	/** The provider's device-code flow (URL + code) instead of a host-side browser callback. */
	deviceAuth: boolean;
	/** The account this sign-in renews; absent for an Add. */
	reloginOf?: string;
	/** Fallback for a host where the embedded process cannot start. */
	manualCommand: string;
	executable: string;
	installUrl: string | null;
	exitCode: number | null;
	error: string | null;
	/** Set while an identity exists but is not confirmed — shown, never treated as success. */
	pending: AccountLoginPendingReason | null;
	account: AgentAccount | null;
	startedAt: number;
	expiresAt: number;
}

function asRecord(v: unknown): Record<string, unknown> | null {
	return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function asString(v: unknown): string | null {
	return typeof v === "string" && v.length > 0 ? v : null;
}

function titleCaseToken(token: string): string {
	return token.length > 0 ? token[0].toUpperCase() + token.slice(1) : token;
}

/**
 * "default_claude_max_5x" → "Max 5x", "default_claude_pro" → "Pro",
 * "default" → null (no meaningful tier). Unknown shapes fall back to a
 * title-cased underscore split so new tiers still render something sane.
 */
export function claudePlanLabel(tier: string | null): string | null {
	if (!tier) return null;
	const stripped = tier.replace(/^default_claude_/, "").replace(/^default$/, "");
	if (!stripped) return null;
	return stripped.split("_").map(titleCaseToken).join(" ");
}

/** ChatGPT plan ids (codex-rs `KnownPlan`) by the name a person knows. How an organization is billed is noise on a badge. */
const CHATGPT_PLAN_NAMES: Readonly<Record<string, string>> = {
	free: "Free",
	go: "Go",
	plus: "Plus",
	pro: "Pro",
	prolite: "Pro Lite",
	promax: "Pro Max",
	team: "Team",
	business: "Business",
	self_serve_business_prolite: "Business Pro Lite",
	self_serve_business_usage_based: "Business",
	enterprise: "Enterprise",
	enterprise_cbp_automation: "Enterprise",
	enterprise_cbp_usage_based: "Enterprise",
	ent26: "Enterprise",
	hc: "Enterprise",
	hc_consumption: "Enterprise",
	edu: "Edu",
	education: "Edu",
	edu_plus: "Edu Plus",
	edu_pro: "Edu Pro",
};

/** "prolite" → "Pro Lite"; a plan dev3 does not know shows as the provider wrote it. */
export function codexPlanLabel(plan: string | null): string | null {
	if (!plan) return null;
	return CHATGPT_PLAN_NAMES[plan] ?? (plan.startsWith("enterprise_") ? "Enterprise" : plan);
}

/** What a project's own env changes about Claude that a named login drops: the backend,
 *  credentials, a gateway URL alone, or only the model ids. */
export type ProjectClaudeBackend = "bedrock" | "vertex" | "foundry" | "env-auth" | "gateway" | "model";

/** The Claude login a project's sessions really use when its env pins
 *  `CLAUDE_CONFIG_DIR`: the account then comes from that directory, not
 *  `~/.claude`. `configDir` is null when the project does not pin one. */
export interface ProjectClaudeLogin {
	configDir: string | null;
	identity: AgentAccountIdentity | null;
}

/** Where one launch-picker choice runs a Claude session, as the launcher resolves it. */
export interface ClaudePickLaunch {
	/** The session runs in the project's pinned Claude folder. */
	projectFolder: boolean;
	/** What the project env changes about Claude that reaches the session; null when it changes nothing or the pick drops it. */
	backend: ProjectClaudeBackend | null;
}

/** Each launch-picker row's answer for one project, and for one task's saved conversation on a resume. */
export interface ClaudePickLaunches {
	/** No pick: the launch keeps the default. */
	none: ClaudePickLaunch;
	/** Each managed Claude account, by id. A resume leaves out an account it would refuse to switch to. */
	accounts: Record<string, ClaudePickLaunch>;
}

/** One login pinned by at least one project's `CLAUDE_CONFIG_DIR`, with the
 *  names of the projects that pin it. Listed beside `~/.claude` because usage
 *  and identity come from that directory, not from the system login. */
export interface PinnedClaudeLogin {
	configDir: string;
	identity: AgentAccountIdentity | null;
	projectNames: string[];
	/** The managed account this folder is signed in to: its readings are that account's. */
	accountId: string | null;
}

/** `/home/me/x/.claude` -> `.../x/.claude`; short paths stay whole. */
export function shortClaudeConfigDir(dir: string): string {
	const parts = dir.replace(/\\/g, "/").replace(/\/+$/, "").split("/");
	return parts.length > 3 ? `…/${parts.slice(-2).join("/")}` : dir;
}

/** Parse a Claude Code `.claude.json` payload into an identity (via `.oauthAccount`). */
export function parseClaudeIdentity(claudeJson: unknown): AgentAccountIdentity | null {
	const root = asRecord(claudeJson);
	const oauth = asRecord(root?.oauthAccount);
	if (!oauth) return null;
	// A personal Max org can carry the plan only on the org tier; other org tiers are not plans.
	const orgTier = asString(oauth.organizationRateLimitTier);
	const plan = asString(oauth.userRateLimitTier) ?? (orgTier?.startsWith("default_claude_") ? orgTier : null);
	const email = asString(oauth.emailAddress);
	const orgName = asString(oauth.organizationName);
	// Anthropic names a personal org "<email>'s Organization"; that is not a team to show.
	const organization = email && orgName === `${email}'s Organization` ? null : orgName;
	return {
		email,
		organization,
		plan,
		planLabel: claudePlanLabel(plan),
		accountId: asString(oauth.accountUuid),
		organizationId: asString(oauth.organizationUuid),
	};
}

/** Whether two Claude identities are one login: the same person in the same org.
 *  The org uuid decides when both carry it; the name is only a fallback. */
export function sameClaudeLogin(a: AgentAccountIdentity | null | undefined, b: AgentAccountIdentity | null | undefined): boolean {
	if (!a?.accountId || a.accountId !== b?.accountId) return false;
	if (a.organizationId && b.organizationId) return a.organizationId === b.organizationId;
	return (a.organization ?? null) === (b.organization ?? null);
}

/** Decode a JWT payload without verifying the signature (local trust, display only). */
export function decodeJwtPayload(jwt: string): Record<string, unknown> | null {
	const parts = jwt.split(".");
	if (parts.length < 2) return null;
	try {
		const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
		const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
		return asRecord(JSON.parse(atob(padded)));
	} catch {
		return null;
	}
}

const OPENAI_AUTH_CLAIM = "https://api.openai.com/auth";

/** Parse a Codex `auth.json` payload into an identity (email + plan from the id_token JWT). */
export function parseCodexIdentity(authJson: unknown): AgentAccountIdentity | null {
	const root = asRecord(authJson);
	const tokens = asRecord(root?.tokens);
	if (!tokens) return null;
	const accountId = asString(tokens.account_id);
	const idToken = asString(tokens.id_token);
	const payload = idToken ? decodeJwtPayload(idToken) : null;
	const authClaim = asRecord(payload?.[OPENAI_AUTH_CLAIM]);
	const plan = asString(authClaim?.chatgpt_plan_type);
	const userId = asString(authClaim?.chatgpt_user_id);
	if (!accountId && !payload) return null;
	return {
		email: asString(payload?.email),
		// `organizations` lists API organizations and does not identify the
		// selected ChatGPT workspace. The readable workspace name is resolved by
		// the bun process from the selected `chatgpt_account_id`.
		organization: null,
		plan,
		planLabel: codexPlanLabel(plan),
		accountId: accountId ?? asString(authClaim?.chatgpt_account_id),
		...(userId ? { userId } : {}),
	};
}

/**
 * One Codex login = one person in one ChatGPT workspace. The workspace id alone
 * is shared by every seat of a team plan, so the person must match too: by
 * `chatgpt_user_id` when known, else by email. Null when either is unknown —
 * an incomplete identity never merges with anything.
 */
export function codexLoginKey(identity: AgentAccountIdentity | null | undefined): string | null {
	if (!identity?.accountId) return null;
	if (identity.userId) return `${identity.accountId}|user:${identity.userId}`;
	if (identity.email) return `${identity.accountId}|email:${identity.email.toLowerCase()}`;
	return null;
}

/** The managed Codex account `~/.codex` is signed into as well, if any: its
 *  readings and the managed account's are one quota, not two logins. */
export function managedCodexTwin(state: AgentAccountsState | null): AgentAccount | null {
	const key = codexLoginKey(state?.codex.currentIdentity);
	if (!key) return null;
	return state?.codex.accounts.find((a) => a.auth !== "api" && codexLoginKey(a.identity) === key) ?? null;
}

/** The managed account on the subscription `~/.claude` is signed in to. Both ids must match: one person or one team can hold several. */
export function managedClaudeTwin(state: AgentAccountsState | null): AgentAccount | null {
	const system = state?.claude.systemIdentity;
	if (!system?.accountId || !system.organizationId) return null;
	return state?.claude.accounts.find((a) => a.auth !== "api" && !!a.identity?.organizationId && sameClaudeLogin(a.identity, system)) ?? null;
}

/** Parse the agy login file (`antigravity-oauth-token`) into an identity. Only `id_token_email` is read:
 *  the token itself never leaves this function. Null when the email is missing. */
export function parseAgyIdentity(tokenFile: unknown): AgentAccountIdentity | null {
	const email = asString(asRecord(tokenFile)?.id_token_email);
	return email ? { email, organization: null, plan: null, planLabel: null, accountId: null } : null;
}

/** Parse `omp usage accounts --json` output. Throws on a payload that is not
 *  that shape, so a changed omp contract fails loudly instead of reading as
 *  "not signed in". */
export function parseOmpAccounts(json: unknown): ProviderLogin[] {
	const rows = asRecord(json)?.accounts;
	if (!Array.isArray(rows)) throw new Error("Unexpected `omp usage accounts --json` output");
	const logins: ProviderLogin[] = [];
	for (const row of rows) {
		const rec = asRecord(row);
		const provider = asString(rec?.provider);
		if (!provider) continue;
		logins.push({ provider, identityKey: asString(rec?.identityKey), orgName: asString(rec?.orgName) });
	}
	return logins;
}

/** pi's `auth.json` → its stored sign-ins: each top-level provider id with a
 *  credential `type` pi knows. Only keys and types are read; a key or token
 *  value never leaves this function. Throws on a payload that is not an object. */
export function parsePiAuthLogins(json: unknown): ProviderLogin[] {
	const root = asRecord(json);
	if (!root) throw new Error("Unexpected pi auth.json content");
	const logins: ProviderLogin[] = [];
	for (const [provider, credential] of Object.entries(root)) {
		const type = asRecord(credential)?.type;
		if (type !== "oauth" && type !== "api_key") continue;
		logins.push({ provider, identityKey: null, orgName: null, authType: type });
	}
	return logins;
}

/** `email:a@b.c|org:x` → "a@b.c". omp builds identity keys from these segments. */
export function providerLoginEmail(login: ProviderLogin): string | null {
	for (const part of login.identityKey?.split("|") ?? []) {
		if (part.startsWith("email:") && part.length > 6) return part.slice(6);
	}
	return null;
}

/** Display identity of an agent-dir account: the email of its first sign-in that
 *  names one, and the signed-in providers as the badge ("openai-codex, …"). */
export function providerLoginsIdentity(logins: ProviderLogin[]): AgentAccountIdentity | null {
	const login = logins.find((l) => providerLoginEmail(l)) ?? logins[0];
	if (!login) return null;
	const providers = [...new Set(logins.map((l) => l.provider))].join(", ");
	return { email: providerLoginEmail(login), organization: login.orgName, plan: null, planLabel: providers, accountId: null };
}

/** Compact, display-safe prefix for a Codex ChatGPT workspace id. */
export function shortCodexWorkspaceId(identity: AgentAccountIdentity | null): string | null {
	return identity?.accountId?.slice(0, 8) ?? null;
}

/** Whether a Codex identity's unnamed workspace id must show: only when its email (case-insensitive)
 *  appears with two or more different workspace ids among the managed logins and `~/.codex`.
 *  The same email and id twice is one login (a managed account and its `~/.codex` twin). */
export function codexWorkspaceIdNeeded(state: AgentAccountsState): (identity: AgentAccountIdentity | null) => boolean {
	const ids = new Map<string, Set<string>>();
	for (const identity of [state.codex.currentIdentity, ...state.codex.accounts.map((a) => a.identity)]) {
		if (!identity?.email || !identity.accountId) continue;
		const email = identity.email.toLowerCase();
		ids.set(email, (ids.get(email) ?? new Set()).add(identity.accountId));
	}
	return (identity) => !!identity?.email && (ids.get(identity.email.toLowerCase())?.size ?? 0) > 1;
}

/** Default display label for a freshly added account. */
export function defaultAccountLabel(identity: AgentAccountIdentity | null, ordinal: number): string {
	return identity?.email ?? `Account ${ordinal}`;
}

/** Parse "KEY=value" lines (one per line; blank lines and #comments skipped)
 *  into an env record. Throws on a malformed line so the UI can surface it. */
export function parseEnvLines(text: string): Record<string, string> {
	const env: Record<string, string> = {};
	for (const rawLine of text.split("\n")) {
		const line = rawLine.trim();
		if (!line || line.startsWith("#")) continue;
		const eq = line.indexOf("=");
		const key = eq > 0 ? line.slice(0, eq).trim() : "";
		if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
			throw new Error(`Invalid env line: "${rawLine.trim()}" (expected KEY=value)`);
		}
		env[key] = line.slice(eq + 1).trim();
	}
	return env;
}

/** Default display label for a freshly added API profile. */
export function defaultApiProfileLabel(baseUrl: string | null, ordinal: number): string {
	if (baseUrl) {
		try {
			return new URL(baseUrl).host;
		} catch {
			// fall through to the generic label
		}
	}
	return `API profile ${ordinal}`;
}
