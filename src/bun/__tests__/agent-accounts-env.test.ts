import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const logWarn = vi.hoisted(() => vi.fn());
vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: logWarn, error: vi.fn() }) }));
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentDirAccountDir, completeAgentDirLogin, getActiveClaudeSessionEnv, getActiveCodexSessionEnv, getAgentAccountEnvText, importCurrentClaudeAccount, importCurrentCodexAccount, listAgentAccounts, prepareAgentDirLogin, setAgentAccountEnvText, type AccountPaths } from "../agent-accounts";
import { type AgentAccountKind } from "../../shared/agent-accounts";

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

describe("account env at launch", () => {
	it("keeps other kinds' keys out of every getter", async () => {
		const codex = await addCodex("acc-a");
		setAgentAccountEnvText("codex", codex.id, "CODEX_ONLY=1", paths);
		const oauth = await addClaudeOauth("claude-1");
		setAgentAccountEnvText("claude", oauth.id, "CLAUDE_ONLY=2", paths);
		expect((await getActiveClaudeSessionEnv(oauth.id, paths)).CODEX_ONLY, "codex key on claude").toBeUndefined();
		expect((await getActiveCodexSessionEnv(codex.id, paths)).CLAUDE_ONLY, "claude key on codex").toBeUndefined();
		expect((await getActiveCodexSessionEnv(null, paths)).CLAUDE_ONLY, "codex system login").toBeUndefined();
	});
});

describe("account env validation and storage", () => {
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
