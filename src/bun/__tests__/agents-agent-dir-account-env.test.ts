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
}));

import { getActiveAgentDirSessionEnv, getActiveCodexSessionEnv } from "../agent-accounts";
import { ENV_UNSET } from "../../shared/agent-accounts";
import { resolveCommandForAgent } from "../agents";
import { DEV3_HOME } from "../paths";

const ctx = { taskTitle: "t", taskDescription: "d", projectName: "p", projectPath: "/p", worktreePath: "/w" };
const mockedOmpEnv = vi.mocked(getActiveAgentDirSessionEnv);
const mockedCodexEnv = vi.mocked(getActiveCodexSessionEnv);

beforeAll(() => mkdirSync(DEV3_HOME, { recursive: true }));
beforeEach(() => {
	mockedOmpEnv.mockReset();
	mockedCodexEnv.mockReset();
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

describe("another account's env markers and the project env", () => {
	it("never erases a key the project env sets, for Codex and omp", async () => {
		const projectEnv = { PROJECT_KEY: "p" };
		mockedCodexEnv.mockResolvedValue({ CODEX_HOME: ENV_UNSET, PROJECT_KEY: ENV_UNSET, OTHER_KEY: ENV_UNSET });
		const codex = await resolveCommandForAgent("builtin-codex", null, ctx, { projectEnv });
		expect(codex.extraEnv.PROJECT_KEY, "project key").toBeUndefined();
		expect(codex.extraEnv.OTHER_KEY, "other account's key").toBe(ENV_UNSET);
		expect(codex.extraEnv.CODEX_HOME, "own variable still unset").toBe(ENV_UNSET);

		mockedOmpEnv.mockResolvedValue({ PI_CODING_AGENT_DIR: ENV_UNSET, PROJECT_KEY: ENV_UNSET, OTHER_KEY: ENV_UNSET });
		const omp = await resolveCommandForAgent("builtin-omp", null, ctx, { projectEnv });
		expect(omp.extraEnv.PROJECT_KEY, "project key").toBeUndefined();
		expect(omp.extraEnv.OTHER_KEY, "other account's key").toBe(ENV_UNSET);
		expect(omp.extraEnv.PI_CODING_AGENT_DIR, "own variable still unset").toBe(ENV_UNSET);
	});

	it("keeps a selected account's real value over the project's", async () => {
		mockedCodexEnv.mockResolvedValue({ CODEX_HOME: "/h", PROJECT_KEY: "account" });
		const codex = await resolveCommandForAgent("builtin-codex", null, ctx, { projectEnv: { PROJECT_KEY: "p" } });
		expect(codex.extraEnv.PROJECT_KEY).toBe("account");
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
});
