import { mkdirSync } from "node:fs";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../settings", () => ({
	loadSettings: vi.fn(async () => ({ agentsLayoutRevision: 10, agentBinaryPaths: {}, agentCustomBinaryPaths: {} })),
	saveSettings: vi.fn(async () => undefined),
}));
vi.mock("../agent-accounts", async (importOriginal) => ({
	...(await importOriginal<typeof import("../agent-accounts")>()),
	getActiveAgentDirSessionEnv: vi.fn(async () => ({})),
	getActiveCodexSessionEnv: vi.fn(async () => ({})),
	otherAccountsEnvCleanup: vi.fn((): Record<string, string> => ({})),
}));

import { getActiveAgentDirSessionEnv, getActiveCodexSessionEnv, otherAccountsEnvCleanup } from "../agent-accounts";
import { ENV_UNSET } from "../../shared/agent-accounts";
import { resolveCommandForAgent } from "../agents";
import { DEV3_HOME } from "../paths";
import { LLM_PROVIDER } from "../../shared/types";

const ctx = { taskTitle: "t", taskDescription: "d", projectName: "p", projectPath: "/p", worktreePath: "/w" };
const mockedOmpEnv = vi.mocked(getActiveAgentDirSessionEnv);
const mockedCodexEnv = vi.mocked(getActiveCodexSessionEnv);
const mockedCleanup = vi.mocked(otherAccountsEnvCleanup);

beforeAll(() => mkdirSync(DEV3_HOME, { recursive: true }));
beforeEach(() => {
	mockedOmpEnv.mockReset();
	mockedCodexEnv.mockReset();
	mockedCleanup.mockReset().mockReturnValue({});
});

describe("omp account env at launch", () => {
	it("hands the selected account's agent dir to omp and to pi", async () => {
		mockedOmpEnv.mockResolvedValueOnce({ PI_CODING_AGENT_DIR: "/accounts/omp/a1" });
		const omp = await resolveCommandForAgent("builtin-omp", null, ctx, { accountId: "a1" });
		expect(mockedOmpEnv).toHaveBeenCalledWith("omp", "a1");
		expect(omp.extraEnv.PI_CODING_AGENT_DIR, "omp").toBe("/accounts/omp/a1");

		mockedOmpEnv.mockResolvedValueOnce({ PI_CODING_AGENT_DIR: "/accounts/pi/p1" });
		const pi = await resolveCommandForAgent("builtin-pi", null, ctx, { accountId: "p1" });
		expect(mockedOmpEnv).toHaveBeenCalledWith("pi", "p1");
		expect(pi.extraEnv.PI_CODING_AGENT_DIR, "pi").toBe("/accounts/pi/p1");
	});
});

describe("clearing the other accounts' env keys", () => {
	const cleanup = { ANTHROPIC_BASE_URL: ENV_UNSET, SHELL_KEY: "from-shell", FREE_KEY: ENV_UNSET, ACCOUNT_KEY: ENV_UNSET };

	it("never overrides a project key, a key the selected account sets or one the launch sets", async () => {
		mockedCleanup.mockReturnValue(cleanup);
		mockedOmpEnv.mockResolvedValue({ PI_CODING_AGENT_DIR: "/d", ACCOUNT_KEY: "mine" });
		const omp = await resolveCommandForAgent("builtin-omp", null, ctx, { projectEnv: { ANTHROPIC_BASE_URL: "https://proxy.example.com" } });
		expect(omp.extraEnv.ANTHROPIC_BASE_URL, "project key").toBeUndefined();
		expect(omp.extraEnv.ACCOUNT_KEY, "selected account's key").toBe("mine");
		expect(omp.extraEnv.SHELL_KEY, "restored to the shell value").toBe("from-shell");
		expect(omp.extraEnv.FREE_KEY, "no shell value").toBe(ENV_UNSET);
	});
});

describe("retired agent defaults", () => {
	it("moves Claude from the shipped Opus 5.5 default to Opus 5.6, but never a pick, a custom preset or a Bedrock agent", async () => {
		const { migrateRetiredAgentDefaults } = await import("../agents");
		const claude = { id: "builtin-claude", name: "Claude", baseCommand: "claude", configurations: [] };
		const [moved, picked, custom, bedrock] = migrateRetiredAgentDefaults([
			{ ...claude, defaultConfigId: "claude-auto-opus55-medium" },
			{ ...claude, defaultConfigId: "claude-auto-opus55-high" },
			{ ...claude, defaultConfigId: "my-own-preset" },
			{ ...claude, defaultConfigId: "claude-auto-opus55-medium", llmProvider: LLM_PROVIDER.BedrockClaude },
		]);
		expect(moved.defaultConfigId).toBe("claude-auto-opus56-medium");
		expect(picked.defaultConfigId).toBe("claude-auto-opus55-high");
		expect(custom.defaultConfigId).toBe("my-own-preset");
		expect(bedrock.defaultConfigId).toBe("claude-auto-opus55-medium");
	});
});
