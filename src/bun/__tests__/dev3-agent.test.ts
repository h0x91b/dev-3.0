import { describe, expect, it } from "vitest";
import { DEV3_AGENT, DEV3_MODE_ASK_CHANGES, DEV3_MODE_NEVER_ASK, assertTerminalAgent, dev3ConfigId, parseDev3ConfigId, withDev3Agent, withoutDev3Agent } from "../../shared/dev3-agent";

describe("a dev3 variant's configId", () => {
	it("is the mode alone for the account's default model, and mode|model=provider/id for a pick", () => {
		expect(dev3ConfigId(DEV3_MODE_NEVER_ASK, null)).toBe("dev3-never-ask");
		expect(dev3ConfigId(DEV3_MODE_ASK_CHANGES, { provider: "anthropic", id: "claude-opus-5-5" })).toBe("dev3-ask-changes|model=anthropic/claude-opus-5-5");
	});

	it("round-trips, splitting the provider at the first slash only", () => {
		const model = { provider: "openrouter", id: "meta/llama-5-405b" };
		expect(parseDev3ConfigId(dev3ConfigId(DEV3_MODE_ASK_CHANGES, model))).toEqual({ mode: DEV3_MODE_ASK_CHANGES, model });
		expect(parseDev3ConfigId("dev3-never-ask")).toEqual({ mode: DEV3_MODE_NEVER_ASK, model: null });
	});

	it("is null for anything that is not a dev3 configId", () => {
		for (const configId of [null, undefined, "", "default", "dev3-yolo", "default|model=anthropic/x", "dev3-never-ask|model=", "dev3-never-ask|model=/x", "dev3-never-ask|model=anthropic/"]) {
			expect(parseDev3ConfigId(configId), String(configId)).toBeNull();
		}
	});
});

describe("the virtual dev3 agent", () => {
	const stored = [{ id: "builtin-claude" }, { id: "builtin-codex" }, { id: "builtin-pi" }] as never[];

	it("sits second, so it is near the top and never the agents[0] fallback; added once, removed cleanly", () => {
		const ids = (list: Array<{ id: string }>) => list.map((agent) => agent.id);
		expect(ids(withDev3Agent(stored))).toEqual(["builtin-claude", "builtin-dev3", "builtin-codex", "builtin-pi"]);
		expect(ids(withDev3Agent(withDev3Agent(stored)))).toEqual(ids(withDev3Agent(stored)));
		expect(ids(withDev3Agent([]))).toEqual(["builtin-dev3"]);
		expect(ids(withoutDev3Agent(withDev3Agent(stored)))).toEqual(ids(stored));
	});

	it("has nothing a terminal could run, and its two model-free modes are the approval policy", () => {
		expect(DEV3_AGENT.baseCommand).toBe("");
		expect(DEV3_AGENT.configurations.map((config) => config.id)).toEqual([DEV3_MODE_NEVER_ASK, DEV3_MODE_ASK_CHANGES]);
		expect(DEV3_AGENT.configurations.every((config) => !config.model && !config.modelRoles)).toBe(true);
	});

	it("is refused for an extra pane or a Bug Hunter", () => {
		expect(() => assertTerminalAgent("builtin-dev3")).toThrow(/never in a terminal pane/);
		expect(() => assertTerminalAgent("builtin-claude")).not.toThrow();
	});
});
