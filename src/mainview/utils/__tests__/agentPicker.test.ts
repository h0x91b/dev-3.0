import { describe, it, expect } from "vitest";
import type { AgentConfiguration, CodingAgent, FavoriteAgentConfig } from "../../../shared/types";
import { DEFAULT_AGENTS } from "../../../shared/types";
import { buildPickerGroups, groupLabelForConfig, pickConfigForModelChange, resolveFavoriteChips } from "../agentPicker";

const claude: CodingAgent = {
	id: "builtin-claude",
	name: "Claude",
	baseCommand: "claude",
	configurations: [
		{ id: "auto-fable", name: "Auto (Fable 5)", model: "claude-fable-5", permissionMode: "auto" },
		{ id: "auto-opus-xhigh", name: "Auto (Opus 4.8, X-High)", model: "claude-opus-4-8[1m]", permissionMode: "auto", effort: "xhigh" },
		{ id: "bypass-opus-xhigh", name: "Bypass (Opus 4.8, X-High)", model: "claude-opus-4-8[1m]", permissionMode: "bypassPermissions", effort: "xhigh" },
		{ id: "bypass-opus-medium", name: "Bypass (Opus 4.8, Medium)", model: "claude-opus-4-8[1m]", permissionMode: "bypassPermissions", effort: "medium" },
		{ id: "default-fable", name: "Default (Fable 5)", model: "claude-fable-5" },
		{ id: "plan-fable", name: "Plan (Fable 5)", model: "claude-fable-5", permissionMode: "plan" },
	],
	defaultConfigId: "bypass-opus-xhigh",
};

describe("buildPickerGroups", () => {
	it("only marks a group unavailable when EVERY preset's model is unavailable", () => {
		// Opus 4.8 has three presets, all the same model; a set missing that model
		// leaves the whole group available.
		const groups = buildPickerGroups(claude, new Set(["claude-opus-4-8[1m]"]));
		const opus = groups.find((g) => g.label === "Opus 4.8");
		expect(opus?.unavailable).toBe(true);
	});

	it("never marks a routed (role-bound) group unavailable, even if its slug is unavailable", () => {
		const agent: CodingAgent = {
			id: "x",
			name: "X",
			baseCommand: "codex",
			configurations: [
				{ id: "routed", name: "Routed Preset", model: "gpt-6-sol", modelRoles: { main: "m" } },
				{ id: "plain", name: "Plain", model: "gpt-6-sol" },
			],
		};
		const groups = buildPickerGroups(agent, new Set(["gpt-6-sol"]));
		// Role-bound preset gets its own group (labeled by its name) and is exempt.
		expect(groups.find((g) => g.label === "Routed Preset")?.unavailable).toBe(false);
		// The plain preset pinning the same unavailable slug is still flagged.
		expect(groups.find((g) => g.configs.some((c) => c.id === "plain"))?.unavailable).toBe(true);
	});

	describe("newest model first", () => {
		const codexDefaults = DEFAULT_AGENTS.find((a) => a.id === "builtin-codex")!;
		// The reporter's agents.json: an older layout, with the GPT-6.1 Sol presets a
		// later release added appended to the tail by mergeWithDefaults.
		const fossil: CodingAgent = {
			...codexDefaults,
			configurations: [
				...codexDefaults.configurations.filter((c) => c.model !== "gpt-6.1-sol"),
				...codexDefaults.configurations.filter((c) => c.model === "gpt-6.1-sol"),
			],
		};

		it("keeps a superseded preset that is the current selection", () => {
			const groups = buildPickerGroups(codexDefaults, null, { keepConfigIds: ["codex-6-sol-high"] });
			expect(groups.find((g) => g.label === "GPT-6 Sol")?.configs.map((c) => c.id)).toEqual(["codex-6-sol-high"]);
		});

		it("keeps availability per group and never drops or invents a preset", () => {
			const groups = buildPickerGroups(fossil, new Set(["gpt-5.5"]), "all");
			expect(groups.filter((g) => g.unavailable).map((g) => g.label)).toEqual(["GPT-5.5"]);
			const ids = groups.flatMap((g) => g.configs.map((c) => c.id));
			expect([...ids].sort()).toEqual(fossil.configurations.map((c) => c.id).sort());
			expect(groupLabelForConfig(fossil, "codex-default")).toBe("GPT-6.3 Astra");
		});
	});
});

describe("pickConfigForModelChange", () => {
	const groups = buildPickerGroups(claude);
	const opus = groups.find((g) => g.label === "Opus 4.8") as { label: string; configs: AgentConfiguration[] };
	groups.find((g) => g.label === "Fable 5");

	it("preserves exact permissionMode+effort signature", () => {
		const prev: AgentConfiguration = { id: "x", name: "Bypass (Sonnet 5, X-High)", model: "claude-sonnet-5", permissionMode: "bypassPermissions", effort: "xhigh" };
		expect(pickConfigForModelChange(opus, prev)?.id).toBe("bypass-opus-xhigh");
	});
});

describe("resolveFavoriteChips", () => {
	// A config whose id is the live target of a real DEPRECATED_DEFAULT_CONFIG_REMAP entry.
	const remapAgent: CodingAgent = {
		id: "builtin-claude",
		name: "Claude",
		baseCommand: "claude",
		configurations: [
			{ id: "claude-bypass-sonnet5-xhigh", name: "Bypass (Sonnet 5, X-High)", model: "claude-sonnet-5", permissionMode: "bypassPermissions", effort: "xhigh" },
		],
	};
	const fav = (agentId: string, configId: string, uses = 0, lastUsedAt = 0): FavoriteAgentConfig => ({ agentId, configId, uses, lastUsedAt });

	it("drops favorites whose agent or config no longer resolves (without touching storage)", () => {
		const favs = [fav("builtin-claude", "gone"), fav("ghost-agent", "bypass-opus-medium"), fav("builtin-claude", "bypass-opus-medium")];
		const chips = resolveFavoriteChips(favs, [claude]);
		expect(chips.map((c) => c.configId)).toEqual(["bypass-opus-medium"]);
	});

	it("remaps a deprecated stored configId to its live equivalent, keeping storedConfigId for removal", () => {
		const chips = resolveFavoriteChips([fav("builtin-claude", "claude-bypass-sonnet5")], [remapAgent]);
		expect(chips).toHaveLength(1);
		expect(chips[0]).toMatchObject({
			agentId: "builtin-claude",
			configId: "claude-bypass-sonnet5-xhigh",
			storedConfigId: "claude-bypass-sonnet5",
		});
	});

	it("de-dupes favorites that resolve to the same live pair, keeping the higher-ranked one", () => {
		const chips = resolveFavoriteChips(
			[fav("builtin-claude", "claude-bypass-sonnet5", 1, 0), fav("builtin-claude", "claude-bypass-sonnet5-xhigh", 5, 0)],
			[remapAgent],
		);
		expect(chips).toHaveLength(1);
		// Higher uses (the -xhigh entry) wins; its storedConfigId is the live id.
		expect(chips[0].storedConfigId).toBe("claude-bypass-sonnet5-xhigh");
	});
});

