import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ settings: {} as Record<string, unknown>, paths: null as unknown, pickId: null as string | null, pickModels: [] as Array<string | undefined> }));
type Paths = import("../agent-accounts").AccountPaths;

vi.mock("../account-router", () => ({
	isAutoAccountDefault: vi.fn(async () => false),
	pickAutoAccount: vi.fn(async (opts: { model?: string }) => {
		state.pickModels.push(opts.model);
		return { accountId: state.pickId, label: "picked", reason: { code: "only", short: 1 } };
	}),
}));
vi.mock("../settings", () => ({
	loadSettings: vi.fn(async () => state.settings),
	saveSettings: vi.fn(async () => undefined),
}));
vi.mock("../agent-accounts", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../agent-accounts")>();
	return {
		...actual,
		getActiveAgySessionEnv: (id?: string | null) => actual.getActiveAgySessionEnv(id, state.paths as Paths),
		effectiveAccountId: (kind: import("../../shared/agent-accounts").AgentAccountKind, id?: string | null) => actual.effectiveAccountId(kind, id, state.paths as Paths),
		otherAccountsEnvCleanup: () => actual.otherAccountsEnvCleanup(state.paths as Paths),
	};
});

import { AGY_ACCOUNT_ENV_KEYS, ENV_UNSET } from "../../shared/agent-accounts";
import type { Project } from "../../shared/types";

type Accounts = typeof import("../agent-accounts");
type Agents = typeof import("../agents");
// A neighbour file in the same worker can leave `agents` bound to its own mocks; load fresh ones on this file's.
let completeAgyLogin: Accounts["completeAgyLogin"], prepareAgyLogin: Accounts["prepareAgyLogin"], agyAccountHome: Accounts["agyAccountHome"], agyAccountDir: Accounts["agyAccountDir"];
let setAgentAccountEnvText: Accounts["setAgentAccountEnvText"], setActiveAgyAccount: Accounts["setActiveAgyAccount"], getActiveAgySessionEnv: Accounts["getActiveAgySessionEnv"];
let getAllAgents: Agents["getAllAgents"], resolveCommandForAgent: Agents["resolveCommandForAgent"], resolveCommandForProject: Agents["resolveCommandForProject"], saveAllAgents: Agents["saveAllAgents"];
let DEV3_HOME: string;

const ctx = { taskTitle: "t", taskDescription: "d", projectName: "p", projectPath: "/p", worktreePath: "/w" };
let root: string;
let wrapper: string;
const paths = () => state.paths as Paths;

beforeAll(async () => {
	vi.resetModules();
	({ completeAgyLogin, prepareAgyLogin, agyAccountHome, agyAccountDir, setAgentAccountEnvText, setActiveAgyAccount, getActiveAgySessionEnv } = await import("../agent-accounts"));
	({ getAllAgents, resolveCommandForAgent, resolveCommandForProject, saveAllAgents } = await import("../agents"));
	({ DEV3_HOME } = await import("../paths"));
	mkdirSync(DEV3_HOME, { recursive: true });
});
afterAll(() => vi.resetModules());

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "dev3-agy-env-"));
	mkdirSync(join(root, "real-home"), { recursive: true });
	state.paths = { accountsDir: join(root, "agent-accounts"), claudeHome: join(root, ".claude"), claudeJson: join(root, ".claude.json"), codexHome: join(root, ".codex"), userHome: join(root, "real-home") } satisfies Paths;
	wrapper = join(root, "my-agy-wrapper");
	writeFileSync(wrapper, "#!/bin/sh\nexec agy \"$@\"\n");
	chmodSync(wrapper, 0o755);
	state.settings = { agentsLayoutRevision: 10, defaultAgentId: "builtin-agy", agentBinaryPaths: {}, agentCustomBinaryPaths: {} };
	state.pickId = null;
	state.pickModels = [];
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

async function addAccount(email: string): Promise<string> {
	const { accountId } = await prepareAgyLogin(paths());
	const tokenDir = join(agyAccountHome(accountId, paths()), ".gemini", "antigravity-cli");
	mkdirSync(tokenDir, { recursive: true });
	writeFileSync(join(tokenDir, "antigravity-oauth-token"), JSON.stringify({ token: "T", id_token_email: email }));
	await completeAgyLogin(accountId, paths());
	return accountId;
}

function accountEnv(id: string): Record<string, string> {
	return {
		HOME: agyAccountHome(id, paths()),
		AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
		DEV3_AGY_ACCOUNT_DIR: agyAccountDir(id, paths()),
		DEV3_AGY_ACCOUNT_ID: id,
		DEV3_AGY_ACCOUNT_LOGIN: ENV_UNSET,
	};
}

describe("agy account env at launch", () => {
	it("runs a task on account B with B's HOME, the file token store and B's markers", async () => {
		await addAccount("a@example.com");
		const b = await addAccount("b@example.com");
		const resolved = await resolveCommandForAgent("builtin-agy", null, ctx, { accountId: b });
		expect(resolved.extraEnv).toMatchObject(accountEnv(b));
		expect(resolved.resolvedAccountId).toBe(b);
	});

	it("gives a custom wrapper path exactly the same env", async () => {
		const b = await addAccount("b@example.com");
		state.settings = { ...state.settings, agentCustomBinaryPaths: { "builtin-agy": wrapper } };
		const resolved = await resolveCommandForAgent("builtin-agy", null, ctx, { accountId: b });
		expect(resolved.command.startsWith(wrapper)).toBe(true);
		expect(resolved.extraEnv).toMatchObject(accountEnv(b));
	});

	it("applies the same env to project launches", async () => {
		const b = await addAccount("b@example.com");
		const project = { id: "p1", name: "p", path: "/p" } as Project;
		const resolved = await resolveCommandForProject(project, "t", "d", "/w", null, { accountId: b });
		expect(resolved.extraEnv).toMatchObject(accountEnv(b));
	});

	it("unsets the markers on the system login after an account launch, and does not set HOME", async () => {
		const a = await addAccount("a@example.com");
		const onAccount = await resolveCommandForAgent("builtin-agy", null, ctx, { accountId: a });
		expect(onAccount.extraEnv.HOME).toBe(agyAccountHome(a, paths()));
		const system = await resolveCommandForAgent("builtin-agy", null, ctx, { accountId: null });
		for (const key of AGY_ACCOUNT_ENV_KEYS) expect(system.extraEnv[key], key).toBe(ENV_UNSET);
		expect("HOME" in system.extraEnv).toBe(false);
		expect(system.resolvedAccountId).toBeNull();
	});

	it("leaves a launch identical to today while no agy account exists", async () => {
		const plain = await resolveCommandForAgent("builtin-agy", null, ctx, {});
		for (const key of [...AGY_ACCOUNT_ENV_KEYS, "HOME"]) expect(key in plain.extraEnv, key).toBe(false);
	});

	it("never gives another harness the agy env", async () => {
		await addAccount("a@example.com");
		const codex = await resolveCommandForAgent("builtin-codex", null, ctx, {});
		for (const key of [...AGY_ACCOUNT_ENV_KEYS, "HOME"]) expect(key in codex.extraEnv, key).toBe(false);
	});

	it("applies the default account when the launch names none", async () => {
		const a = await addAccount("a@example.com");
		const resolved = await resolveCommandForAgent("builtin-agy", null, ctx, {});
		expect(resolved.extraEnv.DEV3_AGY_ACCOUNT_ID).toBe(a);
		await setActiveAgyAccount(null, paths());
		const system = await resolveCommandForAgent("builtin-agy", null, ctx, {});
		expect(system.extraEnv.DEV3_AGY_ACCOUNT_ID).toBe(ENV_UNSET);
	});

	it("adds the account's own env vars (the per-account Env field)", async () => {
		const a = await addAccount("a@example.com");
		setAgentAccountEnvText("agy", a, "WRAPPER_PROFILE=work", paths());
		const resolved = await resolveCommandForAgent("builtin-agy", null, ctx, { accountId: a });
		expect(resolved.extraEnv.WRAPPER_PROFILE).toBe("work");
	});

	it("keeps a preset's own HOME as a pin: no account env, no recorded account", async () => {
		const a = await addAccount("a@example.com");
		const original = await getAllAgents();
		try {
			await saveAllAgents(original.map((agent) => (agent.id === "builtin-agy" ? { ...agent, configurations: agent.configurations.map((c) => ({ ...c, envVars: { HOME: "/preset/home" } })) } : agent)));
			const resolved = await resolveCommandForAgent("builtin-agy", "agy-auto-neon-high", ctx, { accountId: a });
			expect(resolved.extraEnv.HOME).toBe("/preset/home");
			expect("DEV3_AGY_ACCOUNT_ID" in resolved.extraEnv).toBe(false);
			expect(resolved.resolvedAccountId).toBeUndefined();
		} finally {
			await saveAllAgents(original);
		}
	});

	it("fails the launch instead of running agy on the system login when the home cannot be built", async () => {
		const a = await addAccount("a@example.com");
		rmSync(agyAccountHome(a, paths()), { recursive: true, force: true });
		writeFileSync(agyAccountHome(a, paths()), "a file where the home should be");
		await expect(resolveCommandForAgent("builtin-agy", null, ctx, { accountId: a })).rejects.toThrow(/not a directory/);
	});

	it("keeps the account of a resume while Auto would pick another", async () => {
		const a = await addAccount("a@example.com");
		const b = await addAccount("b@example.com");
		state.pickId = b;
		const resolved = await resolveCommandForAgent("builtin-agy", null, ctx, {
			accountId: a,
			accountFromStore: true,
			resume: true,
			autoRouting: { exclusions: [], claudeConfigPinned: false, reservationKey: "k" },
		});
		expect(resolved.resolvedAccountId).toBe(a);
		expect(resolved.extraEnv.DEV3_AGY_ACCOUNT_ID).toBe(a);
		expect(state.pickModels).toEqual([]);
	});

	it("routes Auto by the preset's model", async () => {
		const a = await addAccount("a@example.com");
		state.pickId = a;
		state.settings = { ...state.settings, autoAccountDefault: { agy: true } };
		const { isAutoAccountDefault } = await import("../account-router");
		vi.mocked(isAutoAccountDefault).mockResolvedValueOnce(true);
		const resolved = await resolveCommandForAgent("builtin-agy", "agy-auto-neon-high", ctx, {
			autoRouting: { exclusions: [], claudeConfigPinned: false, reservationKey: "k" },
		});
		expect(resolved.resolvedAccountId).toBe(a);
		expect(state.pickModels[0]).toMatch(/^gemini/);
	});
});

describe("the env helpers agree", () => {
	it("returns the account env used above straight from the registry", async () => {
		const a = await addAccount("a@example.com");
		expect(await getActiveAgySessionEnv(a, paths())).toMatchObject(accountEnv(a));
	});
});
