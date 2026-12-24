import { describe, it, expect } from "vitest";
import { DEFAULT_AGENTS } from "../../shared/types";
import { coordinatorDev3Block, coordinatorLaunchDefault, coordinatorPrefersDev3, coordinatorStartDefault, migrationDev3Mode, DEFAULT_COORDINATOR_CONFIG_ID } from "../../shared/coordinator-launch";
import { DEV3_AGENT_ID, DEV3_MODE_ASK_CHANGES, DEV3_MODE_NEVER_ASK, effectiveDev3Mode } from "../../shared/dev3-agent";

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

describe("coordinatorStartDefault", () => {
	const none = { defaultAgentId: "builtin-claude", defaultConfigId: "claude-default" };
	const terminal = { ...none, coordinatorAgentId: "builtin-codex", coordinatorConfigId: "codex-default" };
	const CODEX = { agentId: "builtin-codex", configId: "codex-default" };
	const BYPASS = { agentId: DEV3_AGENT_ID, configId: DEV3_MODE_NEVER_ASK };
	const start = (settings: Parameters<typeof coordinatorStartDefault>[1], usable = true, task = {}) => coordinatorStartDefault(DEFAULT_AGENTS, settings, usable, task);

	it("is dev3 in Bypass when nothing was picked, on the default agent's model, and the terminal preset while dev3 is off", () => {
		expect(start(none)).toEqual(BYPASS);
		const own = { ...none, defaultLaunchAgentId: DEV3_AGENT_ID, defaultLaunchConfigId: "dev3-ask-changes|model=mock/model/1" };
		expect(start(own)?.configId).toBe("dev3-never-ask|model=mock/model/1");
		expect(start(none, false)).toEqual({ agentId: "builtin-claude", configId: DEFAULT_COORDINATOR_CONFIG_ID });
	});

	it("keeps a terminal agent picked on purpose, and a dev3 pick with its mode and model", () => {
		expect(start(terminal)).toEqual(CODEX);
		const dev3 = { ...terminal, coordinatorLaunchAgentId: DEV3_AGENT_ID, coordinatorLaunchConfigId: "dev3-ask-changes|model=mock/x" };
		expect(start(dev3)).toEqual({ agentId: DEV3_AGENT_ID, configId: "dev3-ask-changes|model=mock/x" });
		// Off: what was picked before dev3 is the fallback.
		expect(start(dev3, false)).toEqual(CODEX);
	});

	it.each([
		["the old coordinator default", "claude-auto-fable51-medium", true],
		["Claude's own default", "claude-auto-opus56-medium", true],
		["Claude's earlier default", "claude-auto-opus55-medium", true],
		["no preset", undefined, true],
		["another effort", "claude-auto-opus56-high", false],
		["another mode", "claude-bypass-opus56-medium", false],
		["another model", "claude-auto-fable52-medium", false],
	])("reads Claude saved before dev3 could be picked: %s", (_label, coordinatorConfigId, isStock) => {
		const saved = { ...none, coordinatorAgentId: "builtin-claude", coordinatorConfigId };
		expect(start(saved)?.agentId).toBe(isStock ? DEV3_AGENT_ID : "builtin-claude");
		// The same pick made where dev3 was offered is a choice.
		expect(start({ ...saved, coordinatorLaunchAgentId: "builtin-claude" })?.agentId).toBe("builtin-claude");
		expect(start(saved, false)?.agentId).toBe("builtin-claude");
	});

	it("falls to dev3 when the picked agent is gone, and trusts the pick when the list cannot be read", () => {
		const gone = { ...none, coordinatorAgentId: "removed-agent" };
		expect(start(gone)).toEqual(BYPASS);
		expect(coordinatorPrefersDev3(gone, null)).toBe(false);
	});

	it("keeps the mode of a task already on dev3, whatever the setting says", () => {
		expect(start(terminal, true, { agentId: DEV3_AGENT_ID, configId: DEV3_MODE_ASK_CHANGES })).toEqual({ agentId: DEV3_AGENT_ID, configId: DEV3_MODE_ASK_CHANGES });
	});

	it("migrates to the setting's dev3 mode", () => {
		const own = { ...terminal, defaultLaunchAgentId: DEV3_AGENT_ID, defaultLaunchConfigId: "dev3-ask-changes|model=mock/x" };
		expect(migrationDev3Mode(own, true)).toBe("dev3-never-ask|model=mock/x");
		expect(migrationDev3Mode({ ...own, coordinatorLaunchAgentId: DEV3_AGENT_ID, coordinatorLaunchConfigId: "dev3-ask-changes|model=mock/y" }, true)).toBe("dev3-ask-changes|model=mock/y");
		expect(migrationDev3Mode(own, false)).toBe(own.defaultLaunchConfigId);
		expect(migrationDev3Mode(terminal, false)).toBe(DEV3_MODE_ASK_CHANGES);
	});

	it("starts a review on the mode saved in Settings, else on bypass, and a chat being reopened on the mode it really runs in", () => {
		const chosen = none;
		const ask = { ...chosen, defaultLaunchAgentId: DEV3_AGENT_ID, defaultLaunchConfigId: "dev3-ask-changes|model=mock/x" };
		const never = { ...ask, defaultLaunchConfigId: "dev3-never-ask|model=mock/x" };
		for (const coordinator of [false, true]) {
			expect(migrationDev3Mode(chosen, coordinator, true)).toBe(DEV3_MODE_NEVER_ASK);
			expect(migrationDev3Mode(ask, coordinator, true)).toBe(ask.defaultLaunchConfigId);
			expect(migrationDev3Mode(never, coordinator, true)).toBe(never.defaultLaunchConfigId);
		}
		const dialog = (settings: typeof chosen, task: object) => coordinatorStartDefault(DEFAULT_AGENTS, settings, true, { foreignCode: true, ...task })?.configId;
		expect(dialog(chosen, {})).toBe(DEV3_MODE_NEVER_ASK);
		expect(dialog(ask, {})).toBe(ask.defaultLaunchConfigId);
		const old = { agentId: DEV3_AGENT_ID, configId: DEV3_MODE_NEVER_ASK };
		expect(dialog(chosen, { ...old, status: "completed" })).toBe(DEV3_MODE_ASK_CHANGES);
		expect(dialog(chosen, { ...old, status: "completed", foreignBypass: true })).toBe(DEV3_MODE_NEVER_ASK);
		expect(dialog(chosen, { ...old, status: "todo" })).toBe(DEV3_MODE_NEVER_ASK);
	});
});

describe("coordinatorDev3Block", () => {
	const account = (id: string, signedIn = true) => ({ id, label: id, email: null, signedIn, signIns: signedIn ? [{ provider: "openai-codex", type: "oauth" as const }] : [] });
	const model = (over: object = {}) => ({ provider: "openai-codex", id: "gpt-x", name: "X", ...over });

	it("names what is missing: any sign-in, the default account's, or its model", () => {
		expect(coordinatorDev3Block(DEV3_MODE_NEVER_ASK, [], null, null)).toBe("no-account");
		expect(coordinatorDev3Block(DEV3_MODE_NEVER_ASK, [account("a", false)], "a", null)).toBe("no-account");
		// The start runs on the default account: another one that is signed in does not help it.
		expect(coordinatorDev3Block(DEV3_MODE_NEVER_ASK, [account("a", false), account("b")], "a", null)).toBe("signed-out");
		expect(coordinatorDev3Block(DEV3_MODE_NEVER_ASK, [account("a")], "a", [])).toBe("no-model");
		expect(coordinatorDev3Block(DEV3_MODE_NEVER_ASK, [account("a")], "a", [model()])).toBe("no-model");
		expect(coordinatorDev3Block(`${DEV3_MODE_NEVER_ASK}|model=mock/other`, [account("a")], "a", [model({ isDefault: true })])).toBe("no-model");
		expect(coordinatorDev3Block(`${DEV3_MODE_NEVER_ASK}|model=openai-codex/gpt-x`, [account("a")], "a", [model({ unlisted: true })])).toBe("no-model");
	});

	it("lets a start through with a default or the picked model, and while the list is unknown", () => {
		expect(coordinatorDev3Block(DEV3_MODE_NEVER_ASK, [account("a")], null, [model({ isDefault: true })])).toBeNull();
		// The same model under the account's other ChatGPT key.
		expect(coordinatorDev3Block(`${DEV3_MODE_NEVER_ASK}|model=openai/gpt-x`, [account("a")], "a", [model()])).toBeNull();
		expect(coordinatorDev3Block(`${DEV3_MODE_NEVER_ASK}|model=mock/other`, [account("a")], "a", null)).toBeNull();
	});
});

describe("effectiveDev3Mode", () => {
	it.each([
		["foreign, bypass stored before the mark existed", { configId: "dev3-never-ask|model=mock/x", foreignCode: true }, DEV3_MODE_ASK_CHANGES],
		["foreign, bypass with the mark", { configId: "dev3-never-ask|model=mock/x", foreignCode: true, foreignBypass: true }, DEV3_MODE_NEVER_ASK],
		["foreign, the mark beside a stored ask", { configId: DEV3_MODE_ASK_CHANGES, foreignCode: true, foreignBypass: true }, DEV3_MODE_ASK_CHANGES],
		["foreign, the mark beside a mode it cannot read", { configId: "dev3-newer-mode", foreignCode: true, foreignBypass: true }, DEV3_MODE_ASK_CHANGES],
		["own code, bypass", { configId: DEV3_MODE_NEVER_ASK }, DEV3_MODE_NEVER_ASK],
		["own code, ask", { configId: DEV3_MODE_ASK_CHANGES, foreignBypass: true }, DEV3_MODE_ASK_CHANGES],
	] as const)("%s", (_label, chat, mode) => {
		expect(effectiveDev3Mode(chat)).toBe(mode);
	});
});
