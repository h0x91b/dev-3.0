import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("../settings", () => ({
	loadSettings: vi.fn(async () => ({ agentsLayoutRevision: 10, agentBinaryPaths: {}, agentCustomBinaryPaths: {} })),
	loadSettingsSync: vi.fn(() => ({ agentsLayoutRevision: 10, agentBinaryPaths: {}, agentCustomBinaryPaths: {} })),
	saveSettings: vi.fn(async () => undefined),
}));
vi.mock("../codex-rules", () => ({ syncCodexDev3Rules: vi.fn() }));
vi.mock("../agent-accounts", async (importOriginal) => ({
	...(await importOriginal<typeof import("../agent-accounts")>()),
	getActiveCodexSessionEnv: vi.fn(async () => ({})),
}));

import { getAllAgents, resolveCommandForAgent } from "../agents";
import { getActiveCodexSessionEnv } from "../agent-accounts";
import { syncCodexDev3Rules } from "../codex-rules";
import { DEV3_HOME } from "../paths";

const ctx = { taskTitle: "t", taskDescription: "d", projectName: "p", projectPath: "/p", worktreePath: "/w" };

beforeAll(() => mkdirSync(DEV3_HOME, { recursive: true }));

describe("a Codex preset with its own CODEX_HOME", () => {
	it("gets dev3's rules synced into that home at launch", async () => {
		const agents = await getAllAgents();
		const codex = agents.find((agent) => agent.id === "builtin-codex")!;
		codex.configurations[0].envVars = { CODEX_HOME: "/custom/codex-home" };
		writeFileSync(join(DEV3_HOME, "agents.json"), JSON.stringify(agents));

		await resolveCommandForAgent("builtin-codex", codex.configurations[0].id, ctx, {});
		expect(syncCodexDev3Rules).toHaveBeenCalledWith("/custom/codex-home", homedir());
	});

	it("syncs a relative CODEX_HOME against the worktree, and passes the value to Codex unchanged", async () => {
		vi.mocked(syncCodexDev3Rules).mockClear();
		const agents = await getAllAgents();
		const codex = agents.find((agent) => agent.id === "builtin-codex")!;
		codex.configurations[0].envVars = { CODEX_HOME: ".codex-local" };
		writeFileSync(join(DEV3_HOME, "agents.json"), JSON.stringify(agents));

		const resolved = await resolveCommandForAgent("builtin-codex", codex.configurations[0].id, ctx, {});
		expect(syncCodexDev3Rules).toHaveBeenCalledWith("/w/.codex-local", homedir());
		expect(resolved.extraEnv.CODEX_HOME).toBe(".codex-local");
	});

	async function launchWith(presetHome: string | undefined, projectEnv: Record<string, string>) {
		vi.mocked(syncCodexDev3Rules).mockClear();
		const agents = await getAllAgents();
		const codex = agents.find((agent) => agent.id === "builtin-codex")!;
		codex.configurations[0].envVars = presetHome ? { CODEX_HOME: presetHome } : {};
		writeFileSync(join(DEV3_HOME, "agents.json"), JSON.stringify(agents));
		return resolveCommandForAgent("builtin-codex", codex.configurations[0].id, ctx, { projectEnv });
	}

	it("syncs the project's CODEX_HOME, resolved against the worktree, when the preset has none", async () => {
		const resolved = await launchWith(undefined, { CODEX_HOME: ".project-codex" });
		expect(syncCodexDev3Rules).toHaveBeenCalledTimes(1);
		expect(syncCodexDev3Rules).toHaveBeenCalledWith("/w/.project-codex", homedir());
		expect(resolved.extraEnv.CODEX_HOME).toBeUndefined();
	});

	it("syncs only the preset's CODEX_HOME when the project sets one too, as the preset wins at launch", async () => {
		await launchWith("/preset-home", { CODEX_HOME: "/project-home" });
		expect(syncCodexDev3Rules).toHaveBeenCalledTimes(1);
		expect(syncCodexDev3Rules).toHaveBeenCalledWith("/preset-home", homedir());
	});

	it("leaves the project's CODEX_HOME alone when an account home is injected, as the account wins at launch", async () => {
		vi.mocked(getActiveCodexSessionEnv).mockResolvedValueOnce({ CODEX_HOME: "/account-home" });
		const resolved = await launchWith(undefined, { CODEX_HOME: "/project-home" });
		expect(syncCodexDev3Rules).not.toHaveBeenCalled();
		expect(resolved.extraEnv.CODEX_HOME).toBe("/account-home");
	});
});
