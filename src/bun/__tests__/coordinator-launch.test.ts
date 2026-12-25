import { describe, it, expect } from "vitest";
import { DEFAULT_AGENTS } from "../../shared/types";
import { coordinatorStartDefault, DEFAULT_COORDINATOR_CONFIG_ID } from "../../shared/coordinator-launch";
import { DEV3_AGENT_ID, DEV3_MODE_NEVER_ASK, onDefaultDev3Account } from "../../shared/dev3-agent";

describe("coordinatorStartDefault", () => {
	const none = { defaultAgentId: "builtin-claude", defaultConfigId: "claude-default" };
	const BYPASS = { agentId: DEV3_AGENT_ID, configId: DEV3_MODE_NEVER_ASK };
	const start = (settings: Parameters<typeof coordinatorStartDefault>[1], usable = true, task = {}) => coordinatorStartDefault(DEFAULT_AGENTS, settings, usable, task);

	it("is dev3 in Bypass when nothing was picked, on the default agent's model, and the terminal preset while dev3 is off", () => {
		expect(start(none)).toEqual(BYPASS);
		const own = { ...none, defaultLaunchAgentId: DEV3_AGENT_ID, defaultLaunchConfigId: "dev3-ask-changes|model=mock/model/1" };
		expect(start(own)?.configId).toBe("dev3-never-ask|model=mock/model/1");
		expect(start(none, false)).toEqual({ agentId: "builtin-claude", configId: DEFAULT_COORDINATOR_CONFIG_ID });
	});

	it.each([
		["the old coordinator default", "claude-auto-fable51-medium", true],
		["no preset", undefined, true],
		["another model", "claude-auto-fable52-medium", false],
	])("reads Claude saved before dev3 could be picked: %s", (_label, coordinatorConfigId, isStock) => {
		const saved = { ...none, coordinatorAgentId: "builtin-claude", coordinatorConfigId };
		expect(start(saved)?.agentId).toBe(isStock ? DEV3_AGENT_ID : "builtin-claude");
		// The same pick made where dev3 was offered is a choice.
		expect(start({ ...saved, coordinatorLaunchAgentId: "builtin-claude" })?.agentId).toBe("builtin-claude");
		expect(start(saved, false)?.agentId).toBe("builtin-claude");
	});
});

describe("the dev3 account new launches start on", () => {
	const MODEL = "dev3-ask-changes|model=mock/x";

	it("never replaces an account a launch names, and lends Auto the saved model when a pick has none", () => {
		const start = { configId: MODEL, accountId: "auto" };
		const pinned = { agentId: DEV3_AGENT_ID, configId: MODEL, accountId: "acc-1" };
		const codex = { agentId: "builtin-codex", configId: "c" };
		expect(onDefaultDev3Account(pinned, start)).toBe(pinned);
		expect(onDefaultDev3Account(codex, start)).toBe(codex);
		expect(onDefaultDev3Account({ agentId: DEV3_AGENT_ID, configId: "dev3-never-ask" }, start)).toEqual({ agentId: DEV3_AGENT_ID, configId: "dev3-never-ask|model=mock/x", accountId: "auto" });
		expect(onDefaultDev3Account({ agentId: DEV3_AGENT_ID, configId: "dev3-never-ask|model=other/y" }, start).configId).toBe("dev3-never-ask|model=other/y");
		// No model anywhere: Auto is not swapped for a fixed account behind the user's back.
		expect(onDefaultDev3Account({ agentId: DEV3_AGENT_ID, configId: "dev3-never-ask" }, { ...start, configId: "dev3-never-ask" })).toMatchObject({ accountId: "auto" });
	});
});
