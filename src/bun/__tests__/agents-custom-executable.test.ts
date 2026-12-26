import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ settings: {} as Record<string, unknown>, paths: null as unknown, pickId: null as string | null }));
vi.mock("../account-router", () => ({
	isAutoAccountDefault: vi.fn(async () => true),
	pickAutoAccount: vi.fn(async () => ({ accountId: state.pickId, reason: { code: "test" } })),
}));

vi.mock("../agent-transcripts", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../agent-transcripts")>();
	return { ...actual, claudeConfigDirHasSession: vi.fn(actual.claudeConfigDirHasSession) };
});

vi.mock("../settings", () => ({
	loadSettings: vi.fn(async () => state.settings),
	saveSettings: vi.fn(async () => undefined),
}));
vi.mock("../agent-accounts", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../agent-accounts")>();
	return {
		...actual,
		getActiveClaudeSessionEnv: (id?: string | null) => actual.getActiveClaudeSessionEnv(id, state.paths as import("../agent-accounts").AccountPaths),
		getClaudeAccountUserEnv: (id: string) => actual.getClaudeAccountUserEnv(id, state.paths as import("../agent-accounts").AccountPaths),
		claudeAccountForConfigDir: (dir: string) => actual.claudeAccountForConfigDir(dir, state.paths as import("../agent-accounts").AccountPaths),
		claudeAccountRegistered: (id: string) => actual.claudeAccountRegistered(id, state.paths as import("../agent-accounts").AccountPaths),
		claudeAccountSignedIntoDir: (id: string, dir: string) => actual.claudeAccountSignedIntoDir(id, dir, state.paths as import("../agent-accounts").AccountPaths),
		otherAccountsEnvCleanup: () => actual.otherAccountsEnvCleanup(state.paths as import("../agent-accounts").AccountPaths),
		claudeTranscriptConfigDir: (id: string | null) => actual.claudeTranscriptConfigDir(id, state.paths as import("../agent-accounts").AccountPaths),
		claudeAccountDir: (id: string, paths?: import("../agent-accounts").AccountPaths) => actual.claudeAccountDir(id, paths ?? (state.paths as import("../agent-accounts").AccountPaths)),
	};
});

import { claudeAccountDir, prepareClaudeLogin, registerStagedClaudeAccount, importCurrentClaudeAccount, setActiveClaudeAccount, setAgentAccountEnvText, type AccountPaths } from "../agent-accounts";
import { getAllAgents, resolveCommandForAgent, resolveCommandForProject, saveAllAgents } from "../agents";
import { requireTestSandbox } from "../../../test-isolation";
import type { Project } from "../../shared/types";
import { ENV_UNSET } from "../../shared/agent-accounts";
import { DEV3_HOME } from "../paths";
import { pickAutoAccount } from "../account-router";

const ctx = { taskTitle: "t", taskDescription: "d", projectName: "p", projectPath: "/p", worktreePath: "/w" };
let root: string;
let wrapper: string;

beforeAll(() => mkdirSync(DEV3_HOME, { recursive: true }));

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "dev3-custom-exe-"));
	state.paths = {
		accountsDir: join(root, "agent-accounts"),
		claudeHome: join(root, ".claude"),
		claudeJson: join(root, ".claude.json"),
		codexHome: join(root, ".codex"),
	} satisfies AccountPaths;
	wrapper = join(root, "my wrapper");
	writeFileSync(wrapper, "#!/bin/sh\nexit 0\n");
	chmodSync(wrapper, 0o755);
	state.settings = {
		agentsLayoutRevision: 10,
		defaultAgentId: "builtin-claude",
		agentBinaryPaths: {},
		agentCustomBinaryPaths: { "builtin-claude": wrapper },
	};
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("launch with a custom executable", () => {
	it("fails when the file is missing or not executable, without falling back to the system claude, for project launches too", async () => {
		const missing = join(root, "missing-wrapper");
		state.settings = { ...state.settings, agentCustomBinaryPaths: { "builtin-claude": missing }, strictAgentCustomBinaryPaths: { "builtin-claude": missing } };
		await expect(resolveCommandForAgent("builtin-claude", null, ctx), "missing").rejects.toThrow(missing);
		await expect(resolveCommandForProject({ name: "p", path: "/p" } as Project, "t", "d", "/w"), "project launch").rejects.toThrow(missing);

		chmodSync(wrapper, 0o644);
		state.settings = { ...state.settings, agentCustomBinaryPaths: { "builtin-claude": wrapper }, strictAgentCustomBinaryPaths: { "builtin-claude": wrapper } };
		await expect(resolveCommandForAgent("builtin-claude", null, ctx), "not executable").rejects.toThrow(/not executable/);
	});

	it("fails the launch for an unknown account, or one whose login never completed, instead of running on the system login", async () => {
		await expect(resolveCommandForAgent("builtin-claude", null, ctx, { accountId: "no-such-account" })).rejects.toThrow("Unknown Claude account: no-such-account");

		const paths = state.paths as AccountPaths;
		mkdirSync(paths.claudeHome, { recursive: true });
		writeFileSync(paths.claudeJson, JSON.stringify({ oauthAccount: { emailAddress: "m@example.com", accountUuid: "u" } }));
		writeFileSync(join(paths.claudeHome, ".credentials.json"), "{}");
		const managed = await importCurrentClaudeAccount(paths);
		rmSync(join(paths.accountsDir, "claude", managed.id, ".claude.json"));
		await expect(resolveCommandForAgent("builtin-claude", null, ctx, { accountId: managed.id }), "login never completed").rejects.toThrow(/not signed in/);
	});
});

describe("a project that pins its own Claude folder", () => {
	const projectEnv = { CLAUDE_CONFIG_DIR: "/p/.claude", ANTHROPIC_MODEL: "project-model" };
	async function defaultAccount() {
		const paths = state.paths as AccountPaths;
		mkdirSync(paths.claudeHome, { recursive: true });
		const account = registerStagedClaudeAccount((await prepareClaudeLogin(paths)).accountId, paths);
		writeFileSync(join(claudeAccountDir(account.id, paths), ".claude.json"), "{}");
		await setActiveClaudeAccount(account.id, paths);
		state.pickId = account.id;
		return { account, dir: claudeAccountDir(account.id, paths) };
	}

	it("keeps every sentinel under an explicit pick, so no project credential joins that login", async () => {
		const { account } = await defaultAccount();
		const env = { ...projectEnv, ANTHROPIC_AUTH_TOKEN: "gateway-token" };
		const picked = await resolveCommandForAgent("builtin-claude", null, ctx, { accountId: account.id, projectEnv: env });
		expect(picked.extraEnv.ANTHROPIC_MODEL).toBe(ENV_UNSET);
		expect(picked.extraEnv.ANTHROPIC_AUTH_TOKEN).not.toBe("gateway-token");
	});
});

describe("another account's env markers under a picked Claude login", () => {
	it("never erases a non-backend key the project env sets, while backend keys stay unset", async () => {
		const paths = state.paths as AccountPaths;
		mkdirSync(paths.claudeHome, { recursive: true });
		const add = async () => {
			const account = registerStagedClaudeAccount((await prepareClaudeLogin(paths)).accountId, paths);
			writeFileSync(join(claudeAccountDir(account.id, paths), ".claude.json"), "{}");
			return account;
		};
		const [a, b] = [await add(), await add()];
		setAgentAccountEnvText("claude", a.id, "MY_KEY=a", paths);
		const projectEnv = { MY_KEY: "project", ANTHROPIC_MODEL: "project-model" };
		const withProject = await resolveCommandForAgent("builtin-claude", null, ctx, { accountId: b.id, projectEnv });
		expect(withProject.extraEnv.MY_KEY, "project value reaches the session").toBeUndefined();
		expect(withProject.extraEnv.ANTHROPIC_MODEL, "project backend key stays unset").toBe(ENV_UNSET);
		const without = await resolveCommandForAgent("builtin-claude", null, ctx, { accountId: b.id, projectEnv: {} });
		expect(without.extraEnv.MY_KEY, "no project value: the other account's key is cleared").toBe(ENV_UNSET);
	});
});

describe("an account the project's own Claude folder is signed in to", () => {
	const login = (accountUuid: string, organizationUuid = "org-1") =>
		JSON.stringify({ oauthAccount: { emailAddress: "me@example.com", accountUuid, organizationUuid } });
	let projectDir: string;
	let projectEnv: Record<string, string>;
	async function accountSignedInAs(accountUuid: string, organizationUuid?: string) {
		const paths = state.paths as AccountPaths;
		mkdirSync(paths.claudeHome, { recursive: true });
		const account = registerStagedClaudeAccount((await prepareClaudeLogin(paths)).accountId, paths);
		writeFileSync(join(claudeAccountDir(account.id, paths), ".claude.json"), login(accountUuid, organizationUuid));
		return { account, dir: claudeAccountDir(account.id, paths) };
	}
	beforeEach(() => {
		projectDir = join(root, "project", ".claude");
		mkdirSync(projectDir, { recursive: true });
		writeFileSync(join(projectDir, ".claude.json"), login("person-1"));
		projectEnv = { CLAUDE_CONFIG_DIR: projectDir };
	});

	it("keeps the project folder on a fresh launch, records no account, and drops the project's Bedrock switch, model ids, credentials and base URL", async () => {
		const { account } = await accountSignedInAs("person-1");
		const env = {
			...projectEnv, CLAUDE_CODE_USE_BEDROCK: "1", ANTHROPIC_MODEL: "global.anthropic.x", ANTHROPIC_DEFAULT_OPUS_MODEL: "global.anthropic.y", AWS_PROFILE: "p",
			ANTHROPIC_BASE_URL: "https://gateway.example", ANTHROPIC_AUTH_TOKEN: "t",
		};
		const resolved = await resolveCommandForAgent("builtin-claude", null, ctx, { accountId: account.id, projectEnv: env });
		expect(resolved.extraEnv.CLAUDE_CONFIG_DIR).toBe(projectDir);
		expect(resolved.projectLoginKept).toBe(true);
		expect(resolved.resolvedAccountId).toBeUndefined();
		expect(resolved.extraEnv.ANTHROPIC_BASE_URL, "project base URL").toBe(ENV_UNSET);
		expect(resolved.extraEnv.ANTHROPIC_AUTH_TOKEN, "project credentials").toBe(ENV_UNSET);
		expect(resolved.extraEnv.CLAUDE_CODE_USE_BEDROCK).toBe(ENV_UNSET);
		expect(resolved.extraEnv.ANTHROPIC_MODEL).toBe(ENV_UNSET);
		expect(resolved.extraEnv.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe(ENV_UNSET);
		expect(resolved.extraEnv.AWS_PROFILE).toBeUndefined();
	});
});

describe("a resume that has no saved account", () => {
	const routing = { exclusions: [], reservationKey: "k", claudeConfigPinned: false };
	async function twoAccounts() {
		const paths = state.paths as AccountPaths;
		mkdirSync(paths.claudeHome, { recursive: true });
		const picked = registerStagedClaudeAccount((await prepareClaudeLogin(paths)).accountId, paths);
		const saved = registerStagedClaudeAccount((await prepareClaudeLogin(paths)).accountId, paths);
		state.pickId = picked.id;
		vi.mocked(pickAutoAccount).mockClear();
		return { paths, picked, saved };
	}

	it("fails the launch when Auto has nothing eligible, with no fallback to the default", async () => {
		await twoAccounts();
		vi.mocked(pickAutoAccount).mockRejectedValueOnce(new Error("nothing eligible"));
		await expect(resolveCommandForAgent("builtin-claude", null, ctx, { resume: true, sessionId: "s-1", autoRouting: routing })).rejects.toThrow("nothing eligible");
	});

	it("starts what AWS pays for though Auto has nothing eligible", async () => {
		await twoAccounts();
		vi.mocked(pickAutoAccount).mockRejectedValue(new Error("nothing eligible"));
		const agentsFile = join(DEV3_HOME, "agents.json");
		requireTestSandbox();
		const claude = (await getAllAgents()).find(({ id }) => id === "builtin-claude")!;
		try {
			await saveAllAgents([{ ...claude, llmProvider: "bedrock" }]);
			const launched = await resolveCommandForAgent("builtin-claude", null, ctx, { accountId: "auto", autoRouting: routing });
			expect(launched.extraEnv.CLAUDE_CODE_USE_BEDROCK).toBe("1");
		} finally {
			rmSync(agentsFile, { force: true });
			vi.mocked(pickAutoAccount).mockReset();
		}
	});
});
