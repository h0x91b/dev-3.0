import { describe, it, expect } from "vitest";
import { DEFAULT_AGENTS } from "../../shared/types";
import { coordinatorDialogDefault, coordinatorLaunchDefault, migrationDev3Mode, DEFAULT_COORDINATOR_CONFIG_ID } from "../../shared/coordinator-launch";
import { DEV3_AGENT_ID, DEV3_MODE_ASK_CHANGES, DEV3_MODE_NEVER_ASK } from "../../shared/dev3-agent";

describe("coordinatorLaunchDefault", () => {
	it("ships Claude on Auto (Fable 5.1, Medium) — a preset that really exists", () => {
		const choice = coordinatorLaunchDefault(DEFAULT_AGENTS, {});
		expect(choice).toEqual({ agentId: "builtin-claude", configId: DEFAULT_COORDINATOR_CONFIG_ID });
		const config = DEFAULT_AGENTS.find((a) => a.id === "builtin-claude")?.configurations.find((c) => c.id === choice?.configId);
		expect(config).toMatchObject({ model: expect.stringContaining("fable-5-1"), effort: "medium", permissionMode: "auto" });
	});

	it("honours the user's pick, falls back to the agent's own default, and is null for a gone agent", () => {
		expect(coordinatorLaunchDefault(DEFAULT_AGENTS, { coordinatorAgentId: "builtin-codex", coordinatorConfigId: "codex-default" }))
			.toEqual({ agentId: "builtin-codex", configId: "codex-default" });
		// The preset belongs elsewhere: the agent's own default.
		const codex = DEFAULT_AGENTS.find((a) => a.id === "builtin-codex");
		expect(coordinatorLaunchDefault(DEFAULT_AGENTS, { coordinatorAgentId: "builtin-codex" }))
			.toEqual({ agentId: "builtin-codex", configId: codex?.defaultConfigId });
		// The agent is gone: null, so callers keep the global default.
		expect(coordinatorLaunchDefault(DEFAULT_AGENTS, { coordinatorAgentId: "removed-agent" })).toBeNull();
	});
});

describe("coordinatorDialogDefault", () => {
	const terminal = { defaultAgentId: "builtin-claude", defaultConfigId: "claude-default", coordinatorAgentId: "builtin-codex", coordinatorConfigId: "codex-default" };

	it("is the coordinator preset untouched while dev3 is not offered", () => {
		expect(coordinatorDialogDefault(DEFAULT_AGENTS, terminal, false)).toEqual({ agentId: "builtin-codex", configId: "codex-default" });
	});

	it("keeps the preset while dev3 is on only by the Canary default, except for a task already on dev3", () => {
		expect(coordinatorDialogDefault(DEFAULT_AGENTS, terminal, true)).toEqual({ agentId: "builtin-codex", configId: "codex-default" });
		expect(coordinatorDialogDefault(DEFAULT_AGENTS, terminal, true, { agentId: DEV3_AGENT_ID, configId: DEV3_MODE_ASK_CHANGES })).toEqual({ agentId: DEV3_AGENT_ID, configId: DEV3_MODE_ASK_CHANGES });
	});

	it("preselects bypass for coordinators while keeping the default model", () => {
		const chosen = { ...terminal, experimentalOwnHarness: true };
		expect(coordinatorDialogDefault(DEFAULT_AGENTS, chosen, true)).toEqual({ agentId: DEV3_AGENT_ID, configId: DEV3_MODE_NEVER_ASK });
		const own = { ...chosen, defaultLaunchAgentId: DEV3_AGENT_ID, defaultLaunchConfigId: "dev3-ask-changes|model=mock/model/1" };
		expect(coordinatorDialogDefault(DEFAULT_AGENTS, own, true)?.configId).toBe("dev3-never-ask|model=mock/model/1");
		expect(coordinatorDialogDefault(DEFAULT_AGENTS, own, true, { foreignCode: true })?.configId).toBe(own.defaultLaunchConfigId);
		expect(coordinatorDialogDefault(DEFAULT_AGENTS, own, true, { agentId: DEV3_AGENT_ID, configId: DEV3_MODE_ASK_CHANGES })?.configId).toBe(DEV3_MODE_ASK_CHANGES);
		expect(migrationDev3Mode(own, false)).toBe(own.defaultLaunchConfigId);
		expect(migrationDev3Mode(terminal, false)).toBe(DEV3_MODE_ASK_CHANGES);
		expect(migrationDev3Mode({ ...own, defaultLaunchConfigId: DEV3_MODE_NEVER_ASK }, false, true)).toBe(DEV3_MODE_ASK_CHANGES);
	});
});
