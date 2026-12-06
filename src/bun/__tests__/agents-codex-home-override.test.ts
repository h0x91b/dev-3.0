import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("../settings", () => ({
	loadSettings: vi.fn(async () => ({ agentsLayoutRevision: 10, agentBinaryPaths: {}, agentCustomBinaryPaths: {} })),
	saveSettings: vi.fn(async () => undefined),
}));
vi.mock("../codex-rules", () => ({ syncCodexDev3Rules: vi.fn() }));

import { getAllAgents, resolveCommandForAgent } from "../agents";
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
});
