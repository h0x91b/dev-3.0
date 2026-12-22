import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const logWarn = vi.hoisted(() => vi.fn());
vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: logWarn, error: vi.fn() }) }));
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	addClaudeApiProfile,
	agentDirAccountDir,
	claudeLoginStateFile,
	completeAgentDirLogin,
	getActiveAgentDirSessionEnv,
	getActiveClaudeSessionEnv,
	getActiveCodexSessionEnv,
	getAgentAccountEnvText,
	importCurrentClaudeAccount,
	importCurrentCodexAccount,
	listAgentAccounts,
	otherAccountsEnvCleanup,
	prepareAgentDirLogin,
	removeAgentAccount,
	setAgentAccountEnvText,
	type AccountPaths,
} from "../agent-accounts";
import { claudeApiProfileEnvKeys, ENV_UNSET, type AgentAccountKind } from "../../shared/agent-accounts";

let root: string;
let paths: AccountPaths;

beforeEach(() => {
	logWarn.mockClear();
	root = mkdtempSync(join(tmpdir(), "dev3-account-env-"));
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
	vi.unstubAllEnvs();
	rmSync(root, { recursive: true, force: true });
});

function jwt(payload: Record<string, unknown>): string {
	const b64 = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
	return `${b64({ alg: "RS256" })}.${b64(payload)}.sig`;
}

async function addCodex(accountId: string) {
	mkdirSync(paths.codexHome, { recursive: true });
	const idToken = jwt({ email: `${accountId}@example.com`, "https://api.openai.com/auth": { chatgpt_plan_type: "plus", chatgpt_account_id: accountId, organizations: [] } });
	writeFileSync(join(paths.codexHome, "auth.json"), JSON.stringify({ auth_mode: "ChatGPT", tokens: { id_token: idToken, access_token: "at", refresh_token: "rt", account_id: accountId } }));
	return importCurrentCodexAccount(paths);
}

async function addClaudeOauth(accountUuid: string) {
	mkdirSync(paths.claudeHome, { recursive: true });
	writeFileSync(paths.claudeJson, JSON.stringify({ oauthAccount: { emailAddress: `${accountUuid}@example.com`, organizationName: "Org", accountUuid } }));
	writeFileSync(join(paths.claudeHome, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: `token-${accountUuid}` } }));
	return importCurrentClaudeAccount(paths);
}

async function addAgentDir(kind: "omp" | "pi") {
	const { accountId } = await prepareAgentDirLogin(kind, paths);
	const dir = agentDirAccountDir(kind, accountId, paths);
	if (kind === "pi") writeFileSync(join(dir, "auth.json"), JSON.stringify({ openrouter: { type: "api_key", key: "sk-or-secret" } }));
	return completeAgentDirLogin(kind, accountId, paths, kind === "omp" ? async () => [{ provider: "openai-codex", identityKey: "email:a@example.com", orgName: null }] : undefined);
}

const envFile = (kind: AgentAccountKind, id: string) => join(paths.accountsDir, "env", kind, `${id}.json`);

describe("claudeLoginStateFile", () => {
	it("names the .claude.json a launch on the account reads, and none for an API profile", async () => {
		const oauth = await addClaudeOauth("claude-1");
		expect(claudeLoginStateFile(oauth.id, paths)).toBe(join(paths.accountsDir, "claude", oauth.id, ".claude.json"));
		const api = await addClaudeApiProfile({ apiKey: "sk-test" }, paths);
		expect(claudeLoginStateFile(api.id, paths), "API profile: no login, no org policy").toBeNull();
		expect(() => claudeLoginStateFile("missing", paths), "unknown account throws, as a launch does").toThrow(/Unknown Claude account/);
	});

	it("names ~/.claude.json for the system login unless the app env moves its folder or backend", () => {
		vi.stubEnv("CLAUDE_CONFIG_DIR", "");
		vi.stubEnv("CLAUDE_CODE_USE_BEDROCK", "");
		expect(claudeLoginStateFile(null, paths)).toBe(paths.claudeJson);
		vi.stubEnv("CLAUDE_CONFIG_DIR", join(root, "elsewhere"));
		expect(claudeLoginStateFile(null, paths), "CLAUDE_CONFIG_DIR in the app env").toBeNull();
		vi.stubEnv("CLAUDE_CONFIG_DIR", "");
		vi.stubEnv("CLAUDE_CODE_USE_BEDROCK", "1");
		expect(claudeLoginStateFile(null, paths), "Bedrock in the app env").toBeNull();
	});
});

describe("account env at launch", () => {
	it("adds a Codex account's env next to its CODEX_HOME", async () => {
		const account = await addCodex("acc-a");
		setAgentAccountEnvText("codex", account.id, "MY_PROFILE=a", paths);
		const env = await getActiveCodexSessionEnv(account.id, paths);
		expect(env.CODEX_HOME, "dev3's own variable").toContain(account.id);
		expect(env.MY_PROFILE, "user variable").toBe("a");
	});

	it("leaves another account's key out of the getters", async () => {
		const a = await addCodex("acc-a");
		const b = await addCodex("acc-b");
		setAgentAccountEnvText("codex", a.id, "MY_PROFILE=a", paths);
		expect(await getActiveCodexSessionEnv(b.id, paths), "account B does not set it").toEqual({ CODEX_HOME: expect.stringContaining(b.id) });
		expect(await getActiveCodexSessionEnv(null, paths), "system login").toEqual({});
	});

	it("returns what it returned before when no account has env", async () => {
		const a = await addCodex("acc-a");
		expect(await getActiveCodexSessionEnv(null, paths)).toEqual({});
		expect(Object.keys(await getActiveCodexSessionEnv(a.id, paths))).toEqual(["CODEX_HOME"]);
		const oauth = await addClaudeOauth("claude-1");
		expect(Object.keys(await getActiveClaudeSessionEnv(oauth.id, paths)).sort(), "claude oauth").toEqual([...claudeApiProfileEnvKeys()].sort());
		expect(await getActiveAgentDirSessionEnv("omp", null, paths), "no agent-dir accounts").toEqual({});
	});

	it("keeps other kinds' keys out of every getter", async () => {
		const codex = await addCodex("acc-a");
		setAgentAccountEnvText("codex", codex.id, "CODEX_ONLY=1", paths);
		const oauth = await addClaudeOauth("claude-1");
		setAgentAccountEnvText("claude", oauth.id, "CLAUDE_ONLY=2", paths);
		expect((await getActiveClaudeSessionEnv(oauth.id, paths)).CODEX_ONLY, "codex key on claude").toBeUndefined();
		expect((await getActiveCodexSessionEnv(codex.id, paths)).CLAUDE_ONLY, "claude key on codex").toBeUndefined();
		expect((await getActiveCodexSessionEnv(null, paths)).CLAUDE_ONLY, "codex system login").toBeUndefined();
	});

	it("returns an empty Claude env with no Claude account, even when another kind has env", async () => {
		const codex = await addCodex("acc-a");
		setAgentAccountEnvText("codex", codex.id, "CODEX_ONLY=1", paths);
		expect(await getActiveClaudeSessionEnv(null, paths)).toEqual({});
	});

	it("maps every account's key to the shell value, or to the unset marker without one", async () => {
		const codex = await addCodex("acc-a");
		const oauth = await addClaudeOauth("claude-1");
		const omp = await addAgentDir("omp");
		setAgentAccountEnvText("codex", codex.id, "SHELL_KEY=a\nOTHER_KEY=a", paths);
		setAgentAccountEnvText("claude", oauth.id, "CLAUDE_ONLY=2", paths);
		setAgentAccountEnvText("omp", omp.id, "OMP_ONLY=3", paths);
		vi.stubEnv("SHELL_KEY", "from-shell");
		vi.stubEnv("OTHER_KEY", undefined);
		expect(otherAccountsEnvCleanup(paths)).toEqual({
			SHELL_KEY: "from-shell",
			OTHER_KEY: ENV_UNSET,
			CLAUDE_ONLY: ENV_UNSET,
			OMP_ONLY: ENV_UNSET,
		});
	});

	it("returns nothing to clean up while no account has env", async () => {
		await addCodex("acc-a");
		expect(otherAccountsEnvCleanup(paths)).toEqual({});
	});

	it("applies a Claude OAuth account's env, leaves an API profile on its own env, and refuses the env RPCs for it", async () => {
		const oauth = await addClaudeOauth("claude-1");
		setAgentAccountEnvText("claude", oauth.id, "MY_PROFILE=x", paths);
		const env = await getActiveClaudeSessionEnv(oauth.id, paths);
		expect(env.MY_PROFILE).toBe("x");
		expect(env.CLAUDE_CONFIG_DIR).toContain(oauth.id);

		const api = await addClaudeApiProfile({ apiKey: "sk-test", env: { EXTRA: "1" } }, paths);
		const apiEnv = await getActiveClaudeSessionEnv(api.id, paths);
		expect(apiEnv.EXTRA, "profile env").toBe("1");
		expect(apiEnv.MY_PROFILE, "OAuth account's key is not part of the profile env").toBeUndefined();
		expect(() => setAgentAccountEnvText("claude", api.id, "A=1", paths)).toThrow(/API profile/);
		expect(() => getAgentAccountEnvText("claude", api.id, paths)).toThrow(/API profile/);
		expect((await listAgentAccounts(paths)).claude.accounts.find((a) => a.id === api.id)?.envKeys, "API profile has no envKeys").toBeUndefined();
	});

	it("gives omp and pi their own env and keeps one harness's keys out of the other's", async () => {
		const omp = await addAgentDir("omp");
		const pi = await addAgentDir("pi");
		setAgentAccountEnvText("omp", omp.id, "OMP_ONLY=1", paths);
		setAgentAccountEnvText("pi", pi.id, "PI_ONLY=2", paths);
		const ompEnv = await getActiveAgentDirSessionEnv("omp", omp.id, paths);
		expect(ompEnv.OMP_ONLY).toBe("1");
		expect(ompEnv.PI_ONLY, "pi key not on omp").toBeUndefined();
		const piEnv = await getActiveAgentDirSessionEnv("pi", pi.id, paths);
		expect(piEnv.PI_ONLY).toBe("2");
		expect(piEnv.OMP_ONLY, "omp key not on pi").toBeUndefined();
		expect((await getActiveAgentDirSessionEnv("pi", null, paths)).OMP_ONLY, "system login").toBeUndefined();
	});
});

describe("account env validation and storage", () => {
	it.each([
		["CODEX_HOME=/x", /CODEX_HOME/],
		["HOME=/x", /HOME/],
		["codex_home=/x", /codex_home/],
		["Path=/x", /Path/],
		["home=/x", /home/],
		["DEV3_FOO=1", /DEV3_FOO/],
		["1BAD=1", /Invalid env line/],
	])("refuses %s on save", async (text, message) => {
		const account = await addCodex("acc-a");
		expect(() => setAgentAccountEnvText("codex", account.id, text, paths)).toThrow(message);
		expect(existsSync(envFile("codex", account.id))).toBe(false);
	});

	it("refuses every kind's directory variable on every kind", async () => {
		const oauth = await addClaudeOauth("claude-1");
		const omp = await addAgentDir("omp");
		for (const key of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "PI_CODING_AGENT_DIR"]) {
			expect(() => setAgentAccountEnvText("claude", oauth.id, `${key}=/x`, paths), `claude ${key}`).toThrow(key);
			expect(() => setAgentAccountEnvText("omp", omp.id, `${key}=/x`, paths), `omp ${key}`).toThrow(key);
		}
	});

	it("writes the file with mode 0600, round-trips the text and clears it on empty text", async () => {
		const account = await addCodex("acc-a");
		setAgentAccountEnvText("codex", account.id, "# note\nB=2\nA=x=y", paths);
		expect(statSync(envFile("codex", account.id)).mode & 0o777).toBe(0o600);
		expect(statSync(join(paths.accountsDir, "env", "codex")).mode & 0o777).toBe(0o700);
		expect(JSON.parse(readFileSync(envFile("codex", account.id), "utf-8"))).toEqual({ env: { B: "2", A: "x=y" } });
		expect(getAgentAccountEnvText("codex", account.id, paths)).toBe("B=2\nA=x=y");
		setAgentAccountEnvText("codex", account.id, "", paths);
		expect(existsSync(envFile("codex", account.id))).toBe(false);
	});

	it("removing an account deletes its env file", async () => {
		const codex = await addCodex("acc-a");
		const omp = await addAgentDir("omp");
		setAgentAccountEnvText("codex", codex.id, "A=1", paths);
		setAgentAccountEnvText("omp", omp.id, "A=1", paths);
		await removeAgentAccount("codex", codex.id, paths);
		await removeAgentAccount("omp", omp.id, paths);
		expect(existsSync(envFile("codex", codex.id))).toBe(false);
		expect(existsSync(envFile("omp", omp.id))).toBe(false);
	});

	it("keeps the launch working and warns when an account's env file is unreadable", async () => {
		const account = await addCodex("acc-a");
		setAgentAccountEnvText("codex", account.id, "MY_PROFILE=a", paths);
		writeFileSync(envFile("codex", account.id), "{ not json");
		expect(await getActiveCodexSessionEnv(account.id, paths)).toEqual({ CODEX_HOME: expect.stringContaining(account.id) });
		expect(getAgentAccountEnvText("codex", account.id, paths)).toBe("");
		expect(logWarn).toHaveBeenCalledWith("Account env file is unreadable", { kind: "codex", accountId: account.id.slice(0, 8) });
	});

	it("lists key names, never values, for every kind", async () => {
		const codex = await addCodex("acc-a");
		const claude = await addClaudeOauth("claude-1");
		const pi = await addAgentDir("pi");
		setAgentAccountEnvText("codex", codex.id, "SECRET_ONE=hunter2", paths);
		setAgentAccountEnvText("claude", claude.id, "SECRET_TWO=hunter3", paths);
		setAgentAccountEnvText("pi", pi.id, "SECRET_THREE=hunter4", paths);
		const state = await listAgentAccounts(paths);
		expect(state.codex.accounts[0].envKeys).toEqual(["SECRET_ONE"]);
		expect(state.claude.accounts[0].envKeys).toEqual(["SECRET_TWO"]);
		expect(state.pi.accounts[0].envKeys).toEqual(["SECRET_THREE"]);
		expect(state.omp.accounts).toHaveLength(0);
		expect(JSON.stringify(state)).not.toMatch(/hunter/);
	});

	it("refuses an unknown account and a path-traversal id", () => {
		expect(() => setAgentAccountEnvText("codex", "nope", "A=1", paths)).toThrow(/Unknown codex account/);
		expect(() => setAgentAccountEnvText("codex", "../../x", "A=1", paths)).toThrow(/Invalid account id/);
	});
});
