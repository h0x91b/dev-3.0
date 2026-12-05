import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const logWarn = vi.hoisted(() => vi.fn());
vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: logWarn, error: vi.fn() }) }));
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	addClaudeApiProfile,
	agentDirAccountDir,
	completeAgentDirLogin,
	getActiveAgentDirSessionEnv,
	getActiveClaudeSessionEnv,
	getActiveCodexSessionEnv,
	getAgentAccountEnvText,
	importCurrentClaudeAccount,
	importCurrentCodexAccount,
	listAgentAccounts,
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

describe("account env at launch", () => {
	it("adds a Codex account's env next to its CODEX_HOME", async () => {
		const account = await addCodex("acc-a");
		setAgentAccountEnvText("codex", account.id, "MY_PROFILE=a", paths);
		const env = await getActiveCodexSessionEnv(account.id, paths);
		expect(env.CODEX_HOME, "dev3's own variable").toContain(account.id);
		expect(env.MY_PROFILE, "user variable").toBe("a");
	});

	it("unsets a key set by another Codex account, and on the system login", async () => {
		const a = await addCodex("acc-a");
		const b = await addCodex("acc-b");
		setAgentAccountEnvText("codex", a.id, "MY_PROFILE=a", paths);
		expect((await getActiveCodexSessionEnv(b.id, paths)).MY_PROFILE, "account B does not set it").toBe(ENV_UNSET);
		expect(await getActiveCodexSessionEnv(null, paths), "system login").toEqual({ MY_PROFILE: ENV_UNSET });
	});

	it("returns what it returned before when no account has env", async () => {
		const a = await addCodex("acc-a");
		expect(await getActiveCodexSessionEnv(null, paths)).toEqual({});
		expect(Object.keys(await getActiveCodexSessionEnv(a.id, paths))).toEqual(["CODEX_HOME"]);
		const oauth = await addClaudeOauth("claude-1");
		expect(Object.keys(await getActiveClaudeSessionEnv(oauth.id, paths)).sort(), "claude oauth").toEqual([...claudeApiProfileEnvKeys()].sort());
		expect(await getActiveAgentDirSessionEnv("omp", null, paths), "no agent-dir accounts").toEqual({});
	});

	it("unsets a Codex account's key on a Claude launch, and a Claude account's key on a Codex launch", async () => {
		const codex = await addCodex("acc-a");
		setAgentAccountEnvText("codex", codex.id, "CODEX_ONLY=1", paths);
		const oauth = await addClaudeOauth("claude-1");
		setAgentAccountEnvText("claude", oauth.id, "CLAUDE_ONLY=2", paths);
		expect((await getActiveClaudeSessionEnv(oauth.id, paths)).CODEX_ONLY, "codex key on claude").toBe(ENV_UNSET);
		expect((await getActiveCodexSessionEnv(codex.id, paths)).CLAUDE_ONLY, "claude key on codex").toBe(ENV_UNSET);
		expect((await getActiveCodexSessionEnv(null, paths)).CLAUDE_ONLY, "codex system login").toBe(ENV_UNSET);
	});

	it("unsets other kinds' keys on a Claude launch even with no Claude account", async () => {
		const codex = await addCodex("acc-a");
		setAgentAccountEnvText("codex", codex.id, "CODEX_ONLY=1", paths);
		expect(await getActiveClaudeSessionEnv(null, paths)).toEqual({ CODEX_ONLY: ENV_UNSET });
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
		expect(apiEnv.MY_PROFILE, "OAuth account's key does not leak into the profile").toBe(ENV_UNSET);
		expect(() => setAgentAccountEnvText("claude", api.id, "A=1", paths)).toThrow(/API profile/);
		expect(() => getAgentAccountEnvText("claude", api.id, paths)).toThrow(/API profile/);
		expect((await listAgentAccounts(paths)).claude.accounts.find((a) => a.id === api.id)?.envKeys, "API profile has no envKeys").toBeUndefined();
	});

	it("gives omp and pi their own env and never lets an omp key reach pi", async () => {
		const omp = await addAgentDir("omp");
		const pi = await addAgentDir("pi");
		setAgentAccountEnvText("omp", omp.id, "OMP_ONLY=1", paths);
		setAgentAccountEnvText("pi", pi.id, "PI_ONLY=2", paths);
		const ompEnv = await getActiveAgentDirSessionEnv("omp", omp.id, paths);
		expect(ompEnv.OMP_ONLY).toBe("1");
		expect(ompEnv.PI_ONLY, "pi key unset on omp").toBe(ENV_UNSET);
		const piEnv = await getActiveAgentDirSessionEnv("pi", pi.id, paths);
		expect(piEnv.PI_ONLY).toBe("2");
		expect(piEnv.OMP_ONLY, "omp key unset on pi").toBe(ENV_UNSET);
		expect((await getActiveAgentDirSessionEnv("pi", null, paths)).OMP_ONLY, "system login").toBe(ENV_UNSET);
	});
});

describe("account env validation and storage", () => {
	it.each([
		["CODEX_HOME=/x", /CODEX_HOME/],
		["HOME=/x", /HOME/],
		["DEV3_FOO=1", /DEV3_FOO/],
		["1BAD=1", /Invalid env line/],
	])("refuses %s on save", async (text, message) => {
		const account = await addCodex("acc-a");
		expect(() => setAgentAccountEnvText("codex", account.id, text, paths)).toThrow(message);
		expect(existsSync(envFile("codex", account.id))).toBe(false);
	});

	it("refuses each kind's own variable", async () => {
		const oauth = await addClaudeOauth("claude-1");
		expect(() => setAgentAccountEnvText("claude", oauth.id, "CLAUDE_CONFIG_DIR=/x", paths)).toThrow(/CLAUDE_CONFIG_DIR/);
		const omp = await addAgentDir("omp");
		expect(() => setAgentAccountEnvText("omp", omp.id, "PI_CODING_AGENT_DIR=/x", paths)).toThrow(/PI_CODING_AGENT_DIR/);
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
