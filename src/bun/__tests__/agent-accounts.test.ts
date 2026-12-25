import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addClaudeApiProfile, claudeAccountDir, isPrivateClaudeEntry, completeClaudeLogin, discardStagedLogin, STAGED_LOGIN_MARKER, sweepAbandonedStagedLogins, completeAgentDirLogin, getActiveClaudeConfigDir, getActiveClaudeSessionEnv, importCurrentClaudeAccount, listAgentAccounts, agentDirAccountDir, prepareClaudeLogin, prepareAgentDirLogin, removeAgentAccount, renameAgentAccount, setActiveClaudeAccount, stagedLoginHasIdentity, type AccountPaths, type ClaudeAuthStatusProbe } from "../agent-accounts";
import { claudeApiProfileEnvKeys, ENV_UNSET, type ProviderLogin } from "../../shared/agent-accounts";

let root: string;
let paths: AccountPaths;

/** Synthetic `claude auth status`: exactly the fields the 2.1.x binary prints for a
 *  subscription login (no `apiKeySource` — it only appears with a key source). */
function confirmedStatus(email: string, over: Record<string, unknown> = {}, exitCode = 0): ClaudeAuthStatusProbe {
	return async (configDir) => ({
		exitCode,
		stdout: JSON.stringify(
			{
				loggedIn: true,
				authMethod: "claude.ai",
				apiProvider: "firstParty",
				analyticsDisabled: false,
				projectsDirectory: join(configDir, "projects"),
				configDirectory: configDir,
				email,
				orgId: "org-uuid",
				orgName: null,
				subscriptionType: "max",
				...over,
			},
			null,
			2,
		),
	});
}

const unavailableStatus: ClaudeAuthStatusProbe = async () => null;

function seedClaudeLogin(email = "main@example.com", accountUuid = "claude-acc-1") {
	mkdirSync(paths.claudeHome, { recursive: true });
	writeFileSync(
		paths.claudeJson,
		JSON.stringify({
			hasCompletedOnboarding: true,
			userID: "fake-user-id",
			machineID: "fake-machine-id",
			anonymousId: "fake-anonymous-id",
			cachedGrowthBookFeatures: { fakeFlag: true },
			s1mAccessCache: { fakeOrg: true },
			clientDataCacheSlots: { fakeSlot: 1 },
			penguinModeOrgEnabled: true,
			numStartups: 7,
			oauthAccount: { emailAddress: email, organizationName: "Org", userRateLimitTier: "default_claude_max_5x", accountUuid },
			projects: {},
		}),
	);
	writeFileSync(join(paths.claudeHome, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: `token-${accountUuid}` } }));
	writeFileSync(join(paths.claudeHome, "settings.json"), "{}");
}

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "dev3-agent-accounts-"));
	paths = {
		accountsDir: join(root, "agent-accounts"),
		claudeHome: join(root, ".claude"),
		claudeJson: join(root, ".claude.json"),
		codexHome: join(root, ".codex"),
		ompAgentHome: join(root, ".omp", "agent"),
		piAgentHome: join(root, ".pi", "agent"),
	};
	vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 503 })));
});

afterEach(() => {
	vi.unstubAllGlobals();
	rmSync(root, { recursive: true, force: true });
});

describe("isPrivateClaudeEntry", () => {
	it("keeps login, identity, usage, org policy, credential-shaped names and per-login runtime state per-account, and shares the rest", () => {
		for (const entry of [".credentials.json", ".claude.json", "stats-cache.json", "policy-limits.json", "statsig"]) {
			expect(isPrivateClaudeEntry(entry), "keeps login, identity, usage and org policy per-account").toBe(true);
		}
		for (const entry of ["oauth-credentials.json", "auth.json", "authProfile.json", "refresh-token", "api.key"]) {
			expect(isPrivateClaudeEntry(entry), "catches credential-shaped names dev3 has never seen").toBe(true);
		}
		for (const entry of [
			"backups", "telemetry", "state", ".config.json", "hfi-auth.json", "mcp-needs-auth-cache.json", "mcp-discovery-cache", "remote-control", "ccr",
			"daemon", "daemon.log", "daemon.json", "daemon.status.json", "daemon.scheduled.status.json", "daemon-auth-cooldown", "daemon-auth-status.json",
			"policy-limits.json.signature.json", "policy-limits.json.signature-iat.json", "policy-limits.json.stamp.json",
			"remote-settings.json", "remote-settings.json.signature.json", "remote-settings.json.synced-at",
		]) {
			expect(isPrivateClaudeEntry(entry), "keeps per-login runtime state private, including prefixed siblings").toBe(true);
		}
		for (const entry of ["settings.json", "settings.local.json", "skills", "workflows", "routines", "hooks", "CLAUDE.md", "history.jsonl", "sessions", "cache", "projects", "file-history", "newthing"]) {
			expect(isPrivateClaudeEntry(entry), `shares ${entry}`).toBe(false);
		}
	});
});

describe("importCurrentClaudeAccount", () => {
	it("never symlinks the entries that make an account an account", async () => {
		seedClaudeLogin();
		for (const file of ["stats-cache.json", "policy-limits.json", "oauth-token.json", "authProfile.json"]) {
			writeFileSync(join(paths.claudeHome, file), "{}");
		}
		mkdirSync(join(paths.claudeHome, "statsig"), { recursive: true });
		const account = await importCurrentClaudeAccount(paths);
		const dir = claudeAccountDir(account.id, paths);

		for (const entry of ["stats-cache.json", "policy-limits.json", "statsig", "oauth-token.json", "authProfile.json"]) {
			expect(existsSync(join(dir, entry))).toBe(false);
		}
		// The login is a real per-account copy, never a link into ~/.claude.
		expect(lstatSync(join(dir, ".credentials.json")).isSymbolicLink()).toBe(false);
	});
});

describe("claude login flow", () => {
	it("sweeps only marked, unregistered staged dirs older than the TTL", async () => {
		seedClaudeLogin();
		const stale = await prepareClaudeLogin(paths);
		const fresh = await prepareClaudeLogin(paths);
		const saved = await prepareClaudeLogin(paths);
		const savedDir = claudeAccountDir(saved.accountId, paths);
		writeFileSync(join(savedDir, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "s@example.com", accountUuid: "claude-acc-s" } }));
		await completeClaudeLogin(saved.accountId, paths, confirmedStatus("s@example.com"));
		expect(existsSync(join(savedDir, STAGED_LOGIN_MARKER))).toBe(false);
		// A dir from an older build has no marker: never ours to judge.
		const legacy = claudeAccountDir("legacy-unmarked", paths);
		mkdirSync(legacy, { recursive: true });
		const staleDir = claudeAccountDir(stale.accountId, paths);
		writeFileSync(join(staleDir, STAGED_LOGIN_MARKER), JSON.stringify({ createdAt: Date.now() - 60 * 60_000 }));

		expect(sweepAbandonedStagedLogins("claude", 20 * 60_000, Date.now(), paths)).toBe(1);
		expect(existsSync(staleDir)).toBe(false);
		expect(existsSync(claudeAccountDir(fresh.accountId, paths))).toBe(true);
		expect(existsSync(savedDir)).toBe(true);
		expect(existsSync(legacy)).toBe(true);
	});

	it("discardStagedLogin deletes an unverified dir but refuses a saved account", async () => {
		seedClaudeLogin();
		const staged = await prepareClaudeLogin(paths);
		expect(discardStagedLogin("claude", staged.accountId, paths)).toBe(true);
		expect(existsSync(claudeAccountDir(staged.accountId, paths))).toBe(false);

		const saved = await prepareClaudeLogin(paths);
		const dir = claudeAccountDir(saved.accountId, paths);
		writeFileSync(join(dir, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "second@example.com", accountUuid: "claude-acc-2" } }));
		writeFileSync(join(dir, ".credentials.json"), "{}");
		expect(stagedLoginHasIdentity("claude", saved.accountId, paths)).toBe(true);
		await completeClaudeLogin(saved.accountId, paths, confirmedStatus("second@example.com"));
		expect(discardStagedLogin("claude", saved.accountId, paths)).toBe(false);
		expect(existsSync(join(dir, ".credentials.json"))).toBe(true);
	});

	it("complete registers only when the provider's auth status confirms this dir and account", async () => {
		seedClaudeLogin();
		const { accountId, launch } = await prepareClaudeLogin(paths);
		const dir = claudeAccountDir(accountId, paths);
		writeFileSync(
			join(dir, ".claude.json"),
			JSON.stringify({ oauthAccount: { emailAddress: "second@example.com", accountUuid: "claude-acc-2" } }),
		);

		const account = await completeClaudeLogin(accountId, paths, confirmedStatus("second@example.com"));
		expect(account.label).toBe("second@example.com");
		const state = await listAgentAccounts(paths);
		expect(state.claude.accounts.map((a) => a.id)).toContain(accountId);
		// The dir a launch injects is the very dir the login ran in (Claude keys its Keychain item by it).
		await setActiveClaudeAccount(accountId, paths);
		expect(await getActiveClaudeConfigDir(undefined, paths)).toBe(launch.env.CLAUDE_CONFIG_DIR);
	});

	it("REGRESSION: a new login never gets the system login's credentials copied in", async () => {
		seedClaudeLogin();
		writeFileSync(join(paths.claudeHome, ".credentials.json"), JSON.stringify({ marker: "SYSTEM-ACCOUNT-TOKEN" }));
		const { accountId } = await prepareClaudeLogin(paths);
		const dir = claudeAccountDir(accountId, paths);
		writeFileSync(join(dir, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "new@example.com", accountUuid: "claude-acc-new" } }));

		await expect(completeClaudeLogin(accountId, paths, unavailableStatus)).rejects.toMatchObject({ reason: "status-unavailable" });
		expect(existsSync(join(dir, ".credentials.json"))).toBe(false);

		await completeClaudeLogin(accountId, paths, confirmedStatus("new@example.com"));
		expect(existsSync(join(dir, ".credentials.json"))).toBe(false);
	});
});

describe("claude API profiles", () => {
	it("creates a profile with its own config dir and 0600 api-profile.json, rejecting an empty profile or malformed base URL", async () => {
		seedClaudeLogin();
		const account = await addClaudeApiProfile(
			{ baseUrl: "https://openrouter.ai/api", apiKey: "sk-or-key-1234567890abcdef", model: "claude-sonnet-4-6" },
			paths,
		);

		expect(account.auth, "creates a profile with its own config dir and 0600 api-profile.json").toBe("api");
		expect(account.label, "creates a profile with its own config dir and 0600 api-profile.json").toBe("openrouter.ai");
		expect(account.api, "creates a profile with its own config dir and 0600 api-profile.json").toEqual({
			baseUrl: "https://openrouter.ai/api",
			model: "claude-sonnet-4-6",
			slotModels: {},
			hasApiKey: true,
			envKeys: [],
		});
		expect(account.identity, "creates a profile with its own config dir and 0600 api-profile.json").toBeNull();

		const dir = claudeAccountDir(account.id, paths);
		expect(lstatSync(join(dir, "settings.json")).isSymbolicLink(), "creates a profile with its own config dir and 0600 api-profile.json").toBe(true);
		expect(lstatSync(join(dir, "api-profile.json")).mode & 0o777, "creates a profile with its own config dir and 0600 api-profile.json").toBe(0o600);
		// Seeded .claude.json has no identity but pre-approves the API key tail.
		const seeded = JSON.parse(readFileSync(join(dir, ".claude.json"), "utf-8"));
		expect(seeded.oauthAccount, "creates a profile with its own config dir and 0600 api-profile.json").toBeUndefined();
		expect(seeded.userID, "creates a profile with its own config dir and 0600 api-profile.json").toBeUndefined();
		expect(seeded.machineID, "creates a profile with its own config dir and 0600 api-profile.json").toBeUndefined();
		expect(seeded.anonymousId, "creates a profile with its own config dir and 0600 api-profile.json").toBeUndefined();
		for (const key of ["cachedGrowthBookFeatures", "s1mAccessCache", "clientDataCacheSlots", "penguinModeOrgEnabled"]) {
			expect(seeded, "creates a profile with its own config dir and 0600 api-profile.json").not.toHaveProperty(key);
		}
		expect(seeded.numStartups, "creates a profile with its own config dir and 0600 api-profile.json").toBe(7);
		expect(seeded.hasCompletedOnboarding, "creates a profile with its own config dir and 0600 api-profile.json").toBe(true);
		expect(seeded.customApiKeyResponses.approved, "creates a profile with its own config dir and 0600 api-profile.json").toContain("sk-or-key-1234567890abcdef".slice(-20));
		await expect(addClaudeApiProfile({}, paths), "rejects an empty profile and a malformed base URL").rejects.toThrow(/API key, a base URL, or environment/);
		await expect(addClaudeApiProfile({ baseUrl: "not a url", apiKey: "k" }, paths), "rejects an empty profile and a malformed base URL").rejects.toThrow(/Invalid base URL/);
	});

	it("active OAuth account injects CLAUDE_CONFIG_DIR and unsets every API-profile var; empty registry injects nothing", async () => {
		seedClaudeLogin();
		expect(await getActiveClaudeSessionEnv(undefined, paths)).toEqual({});

		const account = await importCurrentClaudeAccount(paths);
		await setActiveClaudeAccount(account.id, paths);
		const env = await getActiveClaudeSessionEnv(undefined, paths);
		expect(env.CLAUDE_CONFIG_DIR).toBe(claudeAccountDir(account.id, paths));
		for (const key of claudeApiProfileEnvKeys()) {
			if (key === "CLAUDE_CONFIG_DIR") continue;
			expect(env[key]).toBe(ENV_UNSET);
		}
	});

	it("remove deletes the profile dir together with its key", async () => {
		seedClaudeLogin();
		const account = await addClaudeApiProfile({ apiKey: "sk-x" }, paths);
		expect(account.label).toBe("API profile 1");
		await removeAgentAccount("claude", account.id, paths);
		expect(existsSync(claudeAccountDir(account.id, paths))).toBe(false);
		expect(await getActiveClaudeSessionEnv(undefined, paths)).toEqual({});
	});
});

describe("remove / rename", () => {
	it("remove cleans up a pending dir silently and rejects path-traversal ids (remove and complete) without touching disk", async () => {
		seedClaudeLogin();
		const { accountId } = await prepareClaudeLogin(paths);
		await removeAgentAccount("claude", accountId, paths);
		expect(existsSync(claudeAccountDir(accountId, paths)), "remove of an unregistered (pending) claude dir is a silent cleanup").toBe(false);
		mkdirSync(join(root, "victim"), { recursive: true });
		writeFileSync(join(root, "victim", "file.txt"), "keep me");
		// claudeAccountDir(accountsDir, "claude", "../../victim") would resolve to
		// the victim dir — the id must be rejected before any rmSync.
		await expect(removeAgentAccount("claude", "../../victim", paths), "remove rejects path-traversal account ids without touching disk").rejects.toThrow(/Invalid account id/);
		await expect(removeAgentAccount("codex", "../../victim", paths), "remove rejects path-traversal account ids without touching disk").rejects.toThrow(/Invalid account id/);
		expect(existsSync(join(root, "victim", "file.txt")), "remove rejects path-traversal account ids without touching disk").toBe(true);
		seedClaudeLogin();
		await expect(completeClaudeLogin("../../.claude", paths, unavailableStatus), "completeClaudeLogin rejects path-traversal account ids").rejects.toThrow(/Invalid account id/);
	});
});

describe("omp accounts", () => {
	const chatgpt: ProviderLogin = { provider: "openai-codex", identityKey: "email:dev@example.com|org:ws-1", orgName: "plus" };

	function seedOmpAgentHome() {
		const home = paths.ompAgentHome!;
		mkdirSync(join(home, "skills", "dev3"), { recursive: true });
		mkdirSync(join(home, "sessions"), { recursive: true });
		writeFileSync(join(home, "config.yml"), "theme: dark\n");
		writeFileSync(join(home, "agent.db"), "user's own credentials");
		writeFileSync(join(home, "agent.db-wal"), "");
		writeFileSync(join(home, "models.db"), "");
	}

	async function addOmpAccount(logins: ProviderLogin[] = [chatgpt]) {
		const { accountId } = await prepareAgentDirLogin("omp", paths);
		return completeAgentDirLogin("omp", accountId, paths, async () => logins);
	}

	it("renames and removes an omp account without touching ~/.omp/agent", async () => {
		seedOmpAgentHome();
		const account = await addOmpAccount();
		await renameAgentAccount("omp", account.id, "Work ChatGPT", paths);
		expect((await listAgentAccounts(paths)).omp.accounts[0].label).toBe("Work ChatGPT");
		await removeAgentAccount("omp", account.id, paths);
		const state = await listAgentAccounts(paths);
		expect(state.omp.accounts).toHaveLength(0);
		expect(state.omp.activeId).toBeNull();
		expect(existsSync(agentDirAccountDir("omp", account.id, paths))).toBe(false);
		expect(readFileSync(join(paths.ompAgentHome!, "config.yml"), "utf-8")).toBe("theme: dark\n");
		expect(existsSync(join(paths.ompAgentHome!, "skills", "dev3"))).toBe(true);
	});
});

describe("pi accounts", () => {
	function seedPiAgentHome() {
		const home = paths.piAgentHome!;
		mkdirSync(join(home, "skills", "dev3"), { recursive: true });
		mkdirSync(join(home, "sessions"), { recursive: true });
		writeFileSync(join(home, "settings.json"), '{"theme":"dark"}');
		writeFileSync(join(home, "auth.json"), '{"anthropic":{"type":"oauth","access":"user-own-token"}}');
		writeFileSync(join(home, "models-store.json"), "{}");
	}

	/** What pi's /login writes: provider ids with a credential type and a secret. */
	function signIn(dir: string, auth: Record<string, { type: string; key?: string; access?: string }>) {
		writeFileSync(join(dir, "auth.json"), JSON.stringify(auth));
	}

	async function addPiAccount() {
		const { accountId } = await prepareAgentDirLogin("pi", paths);
		signIn(agentDirAccountDir("pi", accountId, paths), { openrouter: { type: "api_key", key: "sk-or-secret" } });
		return completeAgentDirLogin("pi", accountId, paths);
	}

	it("removes a pi account without touching ~/.pi/agent", async () => {
		seedPiAgentHome();
		const account = await addPiAccount();
		await renameAgentAccount("pi", account.id, "Personal OpenRouter", paths);
		expect((await listAgentAccounts(paths)).pi.accounts[0].label).toBe("Personal OpenRouter");
		await removeAgentAccount("pi", account.id, paths);
		expect((await listAgentAccounts(paths)).pi.accounts).toHaveLength(0);
		expect(existsSync(agentDirAccountDir("pi", account.id, paths))).toBe(false);
		expect(readFileSync(join(paths.piAgentHome!, "auth.json"), "utf-8")).toContain("user-own-token");
		expect(existsSync(join(paths.piAgentHome!, "skills", "dev3"))).toBe(true);
	});
});

