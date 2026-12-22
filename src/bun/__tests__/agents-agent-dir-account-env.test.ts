import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
import { getAllAgents, resolveCommandForAgent, saveAllAgents } from "../agents";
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


	it("never consults an agent-dir registry for another harness", async () => {
		await resolveCommandForAgent("builtin-codex", null, ctx, { accountId: "a1" });
		expect(mockedOmpEnv).not.toHaveBeenCalled();
	});

	it("defaults omp to Nerd Font symbols unless the account's config sets them", async () => {
		const dir = mkdtempSync(join(tmpdir(), "omp-acct-"));
		try {
			mockedOmpEnv.mockResolvedValue({ PI_CODING_AGENT_DIR: dir });
			const fresh = await resolveCommandForAgent("builtin-omp", null, ctx, { accountId: "a1" });
			expect(fresh.command).toMatch(/--config \S*omp-defaults\.yml/);

			writeFileSync(join(dir, "config.yml"), "symbolPreset: ascii\n");
			const chosen = await resolveCommandForAgent("builtin-omp", null, ctx, { accountId: "a1" });
			expect(chosen.command).not.toContain("--config");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("launches a live-model pick with that model and the preset's own mode", async () => {
		const resolved = await resolveCommandForAgent("builtin-omp", "omp-yolo-high|model=openai-codex/gpt-6.1-sol", ctx, {});
		expect(resolved.command).toContain("--model openai-codex/gpt-6.1-sol");
		expect(resolved.command).toContain("--approval-mode yolo");
		expect(resolved.command).toContain("--thinking high");
	});
});

describe("a selected account and the project env", () => {
	it("keeps a selected account's real value over the project's", async () => {
		mockedCodexEnv.mockResolvedValue({ CODEX_HOME: "/h", PROJECT_KEY: "account" });
		const codex = await resolveCommandForAgent("builtin-codex", null, ctx, { projectEnv: { PROJECT_KEY: "p" } });
		expect(codex.extraEnv.PROJECT_KEY).toBe("account");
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

	it("does the same for Codex and for a Claude launch with no named login", async () => {
		mockedCleanup.mockReturnValue(cleanup);
		mockedCodexEnv.mockResolvedValue({});
		const projectEnv = { ANTHROPIC_BASE_URL: "https://proxy.example.com" };
		const codex = await resolveCommandForAgent("builtin-codex", null, ctx, { projectEnv });
		expect(codex.extraEnv.ANTHROPIC_BASE_URL, "codex project key").toBeUndefined();
		expect(codex.extraEnv.FREE_KEY, "codex").toBe(ENV_UNSET);

		const claude = await resolveCommandForAgent("builtin-claude", null, ctx, { projectEnv });
		expect(claude.extraEnv.ANTHROPIC_BASE_URL, "claude project key").toBeUndefined();
		expect(claude.extraEnv.SHELL_KEY, "claude").toBe("from-shell");
		expect(claude.extraEnv.FREE_KEY, "claude").toBe(ENV_UNSET);
	});
});

describe("a preset that pins the account directory variable", () => {
	it("skips the account injection but still clears the other accounts' keys", async () => {
		mockedCleanup.mockReturnValue({ MY_PROFILE: ENV_UNSET, SHELL_KEY: "from-shell", PROJECT_KEY: ENV_UNSET });
		const original = await getAllAgents();
		const pinned = (id: string, envVars: Record<string, string>) =>
			original.map((agent) => (agent.id === id ? { ...agent, configurations: agent.configurations.map((c) => ({ ...c, envVars })) } : agent));
		try {
			for (const [id, envVars] of [["builtin-codex", { CODEX_HOME: "/pinned" }], ["builtin-omp", { PI_CODING_AGENT_DIR: "/pinned-agent" }]] as const) {
				await saveAllAgents(pinned(id, envVars));
				const configId = (await getAllAgents()).find((a) => a.id === id)!.configurations[0].id;
				const resolved = await resolveCommandForAgent(id, configId, ctx, { projectEnv: { PROJECT_KEY: "p" } });
				expect(resolved.extraEnv, id).toMatchObject(envVars);
				expect(resolved.extraEnv.MY_PROFILE, id).toBe(ENV_UNSET);
				expect(resolved.extraEnv.SHELL_KEY, id).toBe("from-shell");
				expect(resolved.extraEnv.PROJECT_KEY, id).toBeUndefined();
			}
			expect(mockedCodexEnv).not.toHaveBeenCalled();
			expect(mockedOmpEnv).not.toHaveBeenCalled();
		} finally {
			await saveAllAgents(original);
		}
	});
});

describe("Claude 5.6 launch arguments", () => {
	it("launches a fresh install's default as the explicit `claude-opus-5-6[1m]` id at Medium effort", async () => {
		const resolved = await resolveCommandForAgent("builtin-claude", null, ctx);
		expect(resolved.launchModel).toBe("claude-opus-5-6[1m]");
		expect(resolved.command).toMatch(/--model '?claude-opus-5-6\[1m\]'?(\s|$)/);
		expect(resolved.command).not.toMatch(/--model '?(opus|default)'?(\s|$)/);
		expect(resolved.command).toMatch(/--effort '?medium'?/);
	});

	it("launches Sonnet 5.6 only when its preset is picked, with the exact id", async () => {
		const resolved = await resolveCommandForAgent("builtin-claude", "claude-auto-sonnet56-xhigh", ctx);
		expect(resolved.launchModel).toBe("claude-sonnet-5-6");
		expect(resolved.command).toMatch(/--model '?claude-sonnet-5-6'?(\s|$)/);
		expect(resolved.command).toMatch(/--effort '?xhigh'?/);
	});

	it("keeps an explicitly picked Opus 5.5 preset on Opus 5.5", async () => {
		const resolved = await resolveCommandForAgent("builtin-claude", "claude-auto-opus55-medium", ctx);
		expect(resolved.command).toMatch(/--model '?claude-opus-5-5\[1m\]'?(\s|$)/);
	});
});

describe("retired agent defaults", () => {
	it("moves an install still on omp's old shipped default, and only that", async () => {
		const { migrateRetiredAgentDefaults } = await import("../agents");
		const omp = { id: "builtin-omp", name: "Oh My Pi", baseCommand: "omp", configurations: [] };
		const [moved, kept, other] = migrateRetiredAgentDefaults([
			{ ...omp, defaultConfigId: "omp-default" },
			{ ...omp, defaultConfigId: "omp-write" },
			{ id: "builtin-codex", name: "Codex", baseCommand: "codex", configurations: [], defaultConfigId: "omp-default" },
		]);
		expect(moved.defaultConfigId).toBe("omp-yolo");
		expect(kept.defaultConfigId).toBe("omp-write");
		expect(other.defaultConfigId).toBe("omp-default");
	});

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

	it("moves the global launch default the same way, and leaves another agent's default alone", async () => {
		const { migrateRetiredSettingsDefault } = await import("../agents");
		const claude = { id: "builtin-claude", name: "Claude", baseCommand: "claude", configurations: [] };
		const settings = { defaultAgentId: "builtin-claude", defaultConfigId: "claude-auto-opus55-medium", tipsDisabled: true };
		expect(migrateRetiredSettingsDefault(settings, [claude])).toEqual({ ...settings, defaultConfigId: "claude-auto-opus56-medium" });
		expect(migrateRetiredSettingsDefault(settings, [{ ...claude, llmProvider: LLM_PROVIDER.BedrockClaude }])).toBe(settings);
		const codex = { defaultAgentId: "builtin-codex", defaultConfigId: "claude-auto-opus55-medium" };
		expect(migrateRetiredSettingsDefault(codex, [claude])).toBe(codex);
		const explicit = { defaultAgentId: "builtin-claude", defaultConfigId: "claude-bypass-opus55-medium" };
		expect(migrateRetiredSettingsDefault(explicit, [claude])).toBe(explicit);
	});
});
