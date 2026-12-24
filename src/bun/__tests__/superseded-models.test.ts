import { describe, expect, it } from "vitest";
import { DEFAULT_AGENTS, DEFAULT_REVIEW_AGENT_ID, DEFAULT_REVIEW_CONFIG_ID, type AgentConfiguration, type CodingAgent } from "../../shared/types";
import { DEFAULT_COORDINATOR_CONFIG_ID } from "../../shared/coordinator-launch";
import { offeredConfigurations, SUPERSEDED_MODELS } from "../../shared/superseded-models";
import { findConfig } from "../agents";

const agent = (id: string) => DEFAULT_AGENTS.find((a) => a.id === id)!;
const models = (configs: AgentConfiguration[]) => [...new Set(configs.map((c) => c.model))];
const claude = agent("builtin-claude");
const codex = agent("builtin-codex");

describe("offeredConfigurations", () => {
	it("offers the latest two generations of each Claude and Codex line", () => {
		expect(models(offeredConfigurations(claude)).sort()).toEqual([
			"claude-fable-5-1[1m]", "claude-fable-5-2[1m]", "claude-haiku-5-5",
			"claude-opus-5-5[1m]", "claude-opus-5-6[1m]", "claude-sonnet-5-5", "claude-sonnet-5-6",
		]);
		expect(models(offeredConfigurations(codex)).sort()).toEqual([
			"gpt-5.6-luna", "gpt-6-luna", "gpt-6.1-sol", "gpt-6.1-terra", "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.3-astra",
		]);
	});

	it("leaves every other agent's list alone", () => {
		for (const other of DEFAULT_AGENTS.filter((a) => a !== claude && a !== codex)) {
			expect(offeredConfigurations(other), other.id).toEqual(other.configurations);
		}
	});

	it("names only models a built-in preset still pins", () => {
		for (const [id, superseded] of Object.entries(SUPERSEDED_MODELS)) {
			for (const model of superseded) expect(models(agent(id).configurations), `${id}: ${model}`).toContain(model);
		}
	});

	it("still launches a hidden preset as itself, with its own model and permissions", () => {
		for (const owner of [claude, codex]) {
			const offered = new Set(offeredConfigurations(owner));
			const hidden = owner.configurations.filter((c) => !offered.has(c));
			expect(hidden.length).toBeGreaterThan(0);
			for (const config of hidden) expect(findConfig(owner, config.id)).toBe(config);
		}
	});

	it("keeps the agent's default and whatever the caller asks to keep", () => {
		const own = { ...claude, defaultConfigId: "claude-plan-sonnet5" };
		const ids = offeredConfigurations(own, { keepConfigIds: ["claude-auto-opus5-xhigh", null] }).map((c) => c.id);
		expect(ids).toEqual(expect.arrayContaining(["claude-plan-sonnet5", "claude-auto-opus5-xhigh"]));
		expect(ids).not.toContain("claude-auto-sonnet5-xhigh");
	});

	it("keeps the user's own presets, and a built-in one moved to another model", () => {
		const own: CodingAgent = {
			...claude,
			configurations: [
				{ id: "mine", name: "Mine", model: "claude-opus-5[1m]" },
				{ ...claude.configurations.find((c) => c.id === "claude-auto-opus5-xhigh")!, model: "claude-custom" },
				{ ...claude.configurations.find((c) => c.id === "claude-plan-opus56")!, model: "claude-opus-4-8[1m]" },
			],
		};
		expect(offeredConfigurations(own)).toEqual(own.configurations);
	});

	it("keeps a hidden preset the user edited, but not one that only predates a silent change of ours", () => {
		const opus5 = claude.configurations.find((c) => c.id === "claude-auto-opus5-xhigh")!;
		const plan = claude.configurations.find((c) => c.id === "claude-plan-opus48")!;
		const listed = (config: AgentConfiguration) => offeredConfigurations({ ...claude, configurations: [config] }).length === 1;
		expect(listed({ ...opus5, additionalArgs: ["--verbose"] })).toBe(true);
		expect(listed({ ...opus5, name: "My reviewer" })).toBe(true);
		expect(listed({ ...opus5, envVars: { ...opus5.envVars, MINE: "1" } })).toBe(true);
		expect(listed({ ...opus5, version: 99, appendPrompt: "", additionalArgs: [] })).toBe(false);
		expect(listed({ ...plan, additionalArgs: ["--allow-dangerously-skip-permissions"] })).toBe(false);
	});

	it("filters on the native backend only: Bedrock regions may lack the newer models", () => {
		expect(offeredConfigurations({ ...claude, llmProvider: "bedrock" })).toEqual(claude.configurations);
		expect(offeredConfigurations({ ...claude, llmProvider: "anthropic" })).toEqual(offeredConfigurations(claude));
	});

	it("offers the proxy's presets only once the proxy is on", () => {
		const proxied = (on: boolean) => offeredConfigurations(claude, { pxpipeProxyEnabled: on }).filter((c) => c.requiresPxpipeProxy);
		expect(proxied(false)).toEqual([]);
		expect(proxied(true)).toHaveLength(6);
	});

	it("never ships a hidden preset as a default", () => {
		const offered = DEFAULT_AGENTS.flatMap((a) => offeredConfigurations({ ...a, defaultConfigId: undefined })).map((c) => c.id);
		for (const id of [claude.defaultConfigId, codex.defaultConfigId, DEFAULT_COORDINATOR_CONFIG_ID]) expect(offered).toContain(id);
		expect(offeredConfigurations(agent(DEFAULT_REVIEW_AGENT_ID)).map((c) => c.id)).toContain(DEFAULT_REVIEW_CONFIG_ID);
	});
});
