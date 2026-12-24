import { describe, it, expect } from "vitest";
import type { AgentConfiguration, CodingAgent, FavoriteAgentConfig } from "../../../shared/types";
import { DEFAULT_AGENTS } from "../../../shared/types";
import {
	buildPickerGroups,
	getModelGroupLabel,
	getModeLeafLabel,
	groupLabelForConfig,
	installedAgentsFirst,
	pickConfigForModelChange,
	prettifyModel,
	providerCaptionForConfig,
	resolveFavoriteChips,
	MODEL_GROUP_LABELS,
	type PickerGroup,
} from "../agentPicker";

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

describe("providerCaptionForConfig", () => {
	const catalog = {
		providers: [
			{ id: "p-or", label: "OpenRouter" },
			{ id: "p-oai", label: "OpenAI" },
		],
		models: [
			{ id: "m-flash", providerId: "p-or" },
			{ id: "m-cheap", providerId: "p-or" },
			{ id: "m-luna", providerId: "p-oai" },
		],
	};

	it("names who serves the models a preset is bound to", () => {
		expect(
			providerCaptionForConfig({ id: "a", name: "DS-Flash", modelRoles: { main: "m-flash" } }, catalog),
		).toBe("OpenRouter");
	});

	it("names every provider in a mixed preset, without repeating one", () => {
		expect(
			providerCaptionForConfig(
				{ id: "a", name: "Mixed", modelRoles: { main: "m-flash", review: "m-luna", subagent: "m-cheap" } },
				catalog,
			),
		).toBe("OpenRouter · OpenAI");
	});

	it("says nothing about a preset with no catalog binding", () => {
		expect(providerCaptionForConfig({ id: "a", name: "Opus", model: "claude-opus-5[1m]" }, catalog)).toBeNull();
		expect(providerCaptionForConfig({ id: "a", name: "Empty", modelRoles: {} }, catalog)).toBeNull();
	});

	it("says nothing while the catalog has not loaded", () => {
		expect(providerCaptionForConfig({ id: "a", name: "DS", modelRoles: { main: "m-flash" } }, null)).toBeNull();
	});

	it("says nothing rather than guessing when the binding is stale", () => {
		expect(providerCaptionForConfig({ id: "a", name: "Gone", modelRoles: { main: "m-deleted" } }, catalog)).toBeNull();
	});
});

describe("getModelGroupLabel", () => {
	it("maps known model strings to clean labels", () => {
		expect(getModelGroupLabel({ id: "a", name: "x", model: "claude-opus-5[1m]" })).toBe("Opus 5");
		expect(getModelGroupLabel({ id: "a", name: "x", model: "claude-opus-4-8[1m]" })).toBe("Opus 4.8");
		expect(getModelGroupLabel({ id: "a", name: "x", model: "claude-fable-5" })).toBe("Fable 5");
		expect(getModelGroupLabel({ id: "a", name: "x", model: "gpt-6.3-astra" })).toBe("GPT-6.3 Astra");
		expect(getModelGroupLabel({ id: "a", name: "x", model: "gpt-6.2-astra" })).toBe("GPT-6.2 Astra");
		expect(getModelGroupLabel({ id: "a", name: "x", model: "gpt-6.2-sol" })).toBe("GPT-6.2 Sol");
		expect(getModelGroupLabel({ id: "a", name: "x", model: "gpt-6.1-sol" })).toBe("GPT-6.1 Sol");
		expect(getModelGroupLabel({ id: "a", name: "x", model: "gpt-5.6-sol" })).toBe("GPT-5.6 Sol");
		expect(getModelGroupLabel({ id: "a", name: "x", model: "gpt-5.6-terra" })).toBe("GPT-5.6 Terra");
		expect(getModelGroupLabel({ id: "a", name: "x", model: "gpt-5.6-luna" })).toBe("GPT-5.6 Luna");
		expect(getModelGroupLabel({ id: "a", name: "x", model: "gpt-5.3-codex" })).toBe("GPT-5.3 Codex");
	});

	it("prefers an explicit groupLabel over the model", () => {
		expect(getModelGroupLabel({ id: "a", name: "x", model: "openai/gpt-5.5", groupLabel: "Sisyphus" })).toBe("Sisyphus");
	});

	it("prettifies unknown models and labels a model-less preset as the agent's own default", () => {
		expect(getModelGroupLabel({ id: "a", name: "x", model: "some-new-model-preview" })).toBe("Some New Model");
		expect(getModelGroupLabel({ id: "a", name: "x" })).toBe("Agent's own default");
	});
});

describe("prettifyModel", () => {
	it("strips duration, vendor prefix, preview/thinking and title-cases", () => {
		expect(prettifyModel("claude-opus-4-8[1m]")).toBe("Claude Opus 4 8");
		expect(prettifyModel("anthropic/claude-sonnet-4-6")).toBe("Claude Sonnet 4 6");
		expect(prettifyModel("opus-4.6-thinking")).toBe("Opus 4.6");
	});

	it("preserves canonical GPT casing and version punctuation for unknown GPT models", () => {
		expect(prettifyModel("gpt-5.7-nova-preview")).toBe("GPT-5.7 Nova");
		expect(prettifyModel("openai/gpt-6-codex")).toBe("GPT-6 Codex");
	});
});

describe("getModeLeafLabel", () => {
	it("builds from permissionMode + effort when present", () => {
		expect(getModeLeafLabel({ id: "a", name: "Bypass (Opus 4.8, X-High)", model: "claude-opus-4-8[1m]", permissionMode: "bypassPermissions", effort: "xhigh" })).toBe("Bypass · X-High");
		expect(getModeLeafLabel({ id: "a", name: "Auto (Fable 5)", model: "claude-fable-5", permissionMode: "auto" })).toBe("Auto");
		expect(getModeLeafLabel({ id: "a", name: "Plan (Fable 5)", model: "claude-fable-5", permissionMode: "plan" })).toBe("Plan");
		expect(getModeLeafLabel({ id: "a", name: "x", model: "y", permissionMode: "acceptEdits" })).toBe("Accept Edits");
	});

	it("prefers an explicit modeLabel", () => {
		expect(getModeLeafLabel({ id: "a", name: "whatever", model: "gpt-5.5", modeLabel: "Heavy · Bypass" })).toBe("Heavy · Bypass");
	});

	it("derives from the name (minus model) for arg-encoded presets with no structured fields", () => {
		// Codex-style: no permissionMode/effort, model is a prefix or parenthetical
		expect(getModeLeafLabel({ id: "a", name: "GPT-5.5 Heavy Bypass", model: "gpt-5.5" })).toBe("Heavy Bypass");
		expect(getModeLeafLabel({ id: "a", name: "Default (GPT-5.5 Heavy Bypass)", model: "gpt-5.5" })).toBe("Default (Heavy Bypass)");
		expect(getModeLeafLabel({ id: "a", name: "Plan (GPT-5.5)", model: "gpt-5.5" })).toBe("Plan");
		// Multi-word group label ("GPT-5.6 Sol") strips cleanly too
		expect(getModeLeafLabel({ id: "a", name: "GPT-5.6 Sol Medium Bypass", model: "gpt-5.6-sol" })).toBe("Medium Bypass");
		expect(getModeLeafLabel({ id: "a", name: "Default (GPT-5.6 Sol Heavy Bypass)", model: "gpt-5.6-sol" })).toBe("Default (Heavy Bypass)");
		// Claude "Default" (no fields) collapses to just the mode word
		expect(getModeLeafLabel({ id: "a", name: "Default (Fable 5)", model: "claude-fable-5" })).toBe("Default");
		// OpenCode persona-style
		expect(getModeLeafLabel({ id: "a", name: "Orchestrator / Sisyphus (Opus 4.6)", model: "anthropic/claude-opus-4-6" })).toBe("Orchestrator / Sisyphus");
	});

	it("falls back to the raw name when stripping empties it", () => {
		expect(getModeLeafLabel({ id: "a", name: "Fable 5", model: "claude-fable-5" })).toBe("Fable 5");
	});
});

describe("buildPickerGroups", () => {
	it("groups by model preserving first-seen order", () => {
		const groups = buildPickerGroups(claude);
		expect(groups.map((g) => g.label)).toEqual(["Fable 5", "Opus 4.8"]);
		expect(groups[0].configs.map((c) => c.id)).toEqual(["auto-fable", "default-fable", "plan-fable"]);
		expect(groups[1].configs.map((c) => c.id)).toEqual(["auto-opus-xhigh", "bypass-opus-xhigh", "bypass-opus-medium"]);
	});

	it("cascades the shipped omp presets under one agent-default group", () => {
		// The first BUILT-IN agent that pins no model: its whole picker column
		// depends on the model-less path, and a preset carrying its own hardcoded
		// group label would show untranslated English there.
		for (const id of ["builtin-omp"]) {
			const agent = DEFAULT_AGENTS.find((a) => a.id === id)!;
			const groups = buildPickerGroups(agent);
			expect(groups).toHaveLength(1);
			expect(groups[0].label).toBe("Agent's own default");
			expect(groups[0].configs.map((c) => c.id)).toEqual(agent.configurations.map((c) => c.id));
			for (const config of agent.configurations) {
				expect(config.groupLabel).toBeUndefined();
				expect(getModeLeafLabel(config).trim()).not.toBe("");
			}
		}
	});

	it("gives omp Claude's preset shape: Bypass at every thinking level, stricter modes once", () => {
		const omp = DEFAULT_AGENTS.find((a) => a.id === "builtin-omp")!;
		const thinkingOf = (c: AgentConfiguration) => {
			const at = c.additionalArgs?.indexOf("--thinking") ?? -1;
			return at === -1 ? null : c.additionalArgs![at + 1];
		};
		const bypass = omp.configurations.filter((c) => c.permissionMode === "bypassPermissions");
		// Plain Bypass is omp's own `--auto-approve`, at its own thinking level.
		expect(bypass.map(thinkingOf)).toEqual([null, "off", "low", "medium", "high", "xhigh", "max"]);
		// The stricter modes carry no thinking variants, exactly like Claude's Default / Accept Edits.
		for (const c of omp.configurations.filter((c) => c.permissionMode !== "bypassPermissions")) {
			expect(thinkingOf(c)).toBeNull();
		}
		const leaves = omp.configurations.map((c) => getModeLeafLabel(c));
		expect(new Set(leaves).size).toBe(leaves.length);
		// Tasks run hands-off by default; "Default" still asks first through the
		// adapter's total approval map, so no preset carries its own --approval-mode.
		expect(omp.defaultConfigId).toBe("omp-yolo");
		expect(omp.configurations.find((c) => c.id === "omp-yolo")?.permissionMode).toBe("bypassPermissions");
		for (const c of omp.configurations) expect(c.additionalArgs ?? []).not.toContain("--approval-mode");
	});

	it("returns [] for a missing agent", () => {
		expect(buildPickerGroups(null)).toEqual([]);
		expect(buildPickerGroups(undefined)).toEqual([]);
	});

	it("marks a group unavailable when the account cannot select its model", () => {
		const groups = buildPickerGroups(claude, new Set(["claude-fable-5"]));
		const byLabel = Object.fromEntries(groups.map((g) => [g.label, g.unavailable]));
		expect(byLabel["Fable 5"]).toBe(true);
		expect(byLabel["Opus 4.8"]).toBe(false);
	});

	it("marks nothing when availability is unknown (no set passed)", () => {
		for (const g of buildPickerGroups(claude)) expect(g.unavailable).toBe(false);
	});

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

		it("lists Codex by release date, same-day models in curated order", () => {
			expect(buildPickerGroups(codexDefaults).map((g) => g.label)).toEqual([
				"GPT-6.3 Astra",
				"GPT-6.2 Astra",
				"GPT-6.2 Sol",
				"GPT-6.1 Terra",
				"GPT-6.1 Sol",
				"GPT-6 Luna",
				"GPT-5.6 Luna",
			]);
			expect(buildPickerGroups(codexDefaults, null, "all").map((g) => g.label)).toEqual([
				"GPT-6.3 Astra",
				"GPT-6.2 Astra",
				"GPT-6.2 Sol",
				"GPT-6.1 Terra",
				"GPT-6.1 Sol",
				"GPT-6 Sol",
				"GPT-6 Luna",
				"GPT-6 Astra",
				"GPT-5.6 Luna",
				"GPT-5.6 Sol",
				"GPT-5.6 Terra",
				"GPT-5.5",
			]);
		});

		it("keeps a superseded preset that is the current selection", () => {
			const groups = buildPickerGroups(codexDefaults, null, { keepConfigIds: ["codex-6-sol-high"] });
			expect(groups.find((g) => g.label === "GPT-6 Sol")?.configs.map((c) => c.id)).toEqual(["codex-6-sol-high"]);
		});

		it("ignores the stored order a release appended new presets to", () => {
			expect(fossil.configurations[fossil.configurations.length - 1].model).toBe("gpt-6.1-sol");
			const groups = buildPickerGroups(fossil);
			expect(groups.map((g) => g.label)).toEqual(buildPickerGroups(codexDefaults).map((g) => g.label));
			for (const [index, group] of groups.entries()) {
				expect(group.configs.map((c) => c.id)).toEqual(buildPickerGroups(codexDefaults)[index].configs.map((c) => c.id));
			}
		});

		it("keeps availability per group and never drops or invents a preset", () => {
			const groups = buildPickerGroups(fossil, new Set(["gpt-5.5"]), "all");
			expect(groups.filter((g) => g.unavailable).map((g) => g.label)).toEqual(["GPT-5.5"]);
			const ids = groups.flatMap((g) => g.configs.map((c) => c.id));
			expect([...ids].sort()).toEqual(fossil.configurations.map((c) => c.id).sort());
			expect(groupLabelForConfig(fossil, "codex-default")).toBe("GPT-6.3 Astra");
		});

		it("puts the newest Claude model on top and the proxy-gated group last", () => {
			const claudeDefaults = DEFAULT_AGENTS.find((a) => a.id === "builtin-claude")!;
			expect(buildPickerGroups(claudeDefaults).map((g) => g.label)).toEqual([
				"Opus 5.6", "Sonnet 5.6", "Fable 5.2", "Haiku 5.5", "Sonnet 5.5", "Opus 5.5", "Fable 5.1",
			]);
			expect(buildPickerGroups(claudeDefaults, null, "all").map((g) => g.label)).toEqual([
				"Opus 5.6",
				"Sonnet 5.6",
				"Fable 5.2",
				"Haiku 5.5",
				"Sonnet 5.5",
				"Opus 5.5",
				"Fable 5.1",
				"Opus 5",
				"Sonnet 5",
				"Fable 5",
				"Opus 4.8",
				"Opus 4.7",
				"Fable 5 (cost trick)",
			]);
		});

		it("keeps Copilot's Auto, which is not a model, above every dated model", () => {
			const copilot = DEFAULT_AGENTS.find((a) => a.id === "builtin-copilot")!;
			expect(buildPickerGroups(copilot)[0].label).toBe("Auto");
		});

		it("puts presets dev3 does not ship after the curated ones, in stored order", () => {
			const agent: CodingAgent = {
				...codexDefaults,
				configurations: [
					{ id: "mine-new", name: "Mine", model: "gpt-7-experimental" },
					{ id: "mine-astra", name: "My Astra", model: "gpt-6.3-astra" },
					...fossil.configurations,
					{ id: "mine-other", name: "Other", model: "some-local-model" },
				],
			};
			const groups = buildPickerGroups(agent);
			expect(groups[0].label).toBe("GPT-6.3 Astra");
			expect(groups[0].configs[groups[0].configs.length - 1].id).toBe("mine-astra");
			expect(groups.slice(-2).map((g) => g.configs[0].id)).toEqual(["mine-new", "mine-other"]);
		});
	});

	it("puts model-less custom configs under a single agent-default group", () => {
		const custom: CodingAgent = {
			id: "custom",
			name: "Custom",
			baseCommand: "bash",
			configurations: [
				{ id: "a", name: "Alpha" },
				{ id: "b", name: "Beta" },
			],
		};
		const groups = buildPickerGroups(custom);
		expect(groups).toHaveLength(1);
		expect(groups[0].label).toBe("Agent's own default");
		expect(groups[0].configs.map((c) => c.id)).toEqual(["a", "b"]);
	});
});

describe("groupLabelForConfig", () => {
	it("returns the owning group label", () => {
		expect(groupLabelForConfig(claude, "bypass-opus-xhigh")).toBe("Opus 4.8");
		expect(groupLabelForConfig(claude, "plan-fable")).toBe("Fable 5");
	});

	it("returns null for unknown / missing input", () => {
		expect(groupLabelForConfig(claude, "nope")).toBeNull();
		expect(groupLabelForConfig(claude, null)).toBeNull();
		expect(groupLabelForConfig(null, "x")).toBeNull();
	});
});

describe("pickConfigForModelChange", () => {
	const groups = buildPickerGroups(claude);
	const opus = groups.find((g) => g.label === "Opus 4.8") as { label: string; configs: AgentConfiguration[] };
	const fable = groups.find((g) => g.label === "Fable 5") as { label: string; configs: AgentConfiguration[] };

	it("preserves exact permissionMode+effort signature", () => {
		const prev: AgentConfiguration = { id: "x", name: "Bypass (Sonnet 5, X-High)", model: "claude-sonnet-5", permissionMode: "bypassPermissions", effort: "xhigh" };
		expect(pickConfigForModelChange(opus, prev)?.id).toBe("bypass-opus-xhigh");
	});

	it("falls back to same permissionMode when effort differs (target group has no effort)", () => {
		// Previous is Bypass·X-High on Opus; switching to Fable (no effort tiers)
		// should keep Bypass — but Fable has no Bypass here, so it keeps the mode
		// where available. Use auto to show mode-preservation across effort loss.
		const prev = opus.configs.find((c) => c.id === "auto-opus-xhigh") as AgentConfiguration;
		expect(pickConfigForModelChange(fable, prev)?.id).toBe("auto-fable");
	});

	it("falls back to the group's first preset when nothing matches", () => {
		const prev: AgentConfiguration = { id: "x", name: "Accept Edits", model: "m", permissionMode: "acceptEdits" };
		expect(pickConfigForModelChange(fable, prev)?.id).toBe("auto-fable");
	});

	it("preserves the derived mode label for arg-encoded Codex presets", () => {
		const terra: PickerGroup = {
			label: "GPT-5.6 Terra",
			configs: [
				{ id: "terra-medium", name: "GPT-5.6 Terra Medium", model: "gpt-5.6-terra" },
				{ id: "terra-high-bypass", name: "GPT-5.6 Terra High Bypass", model: "gpt-5.6-terra" },
			],
		};
		const previous: AgentConfiguration = {
			id: "sol-high-bypass",
			name: "GPT-5.6 Sol High Bypass",
			model: "gpt-5.6-sol",
		};

		expect(pickConfigForModelChange(terra, previous)?.id).toBe("terra-high-bypass");
	});

	it("matches a default-marked Codex mode to the same mode on another model", () => {
		const terra: PickerGroup = {
			label: "GPT-5.6 Terra",
			configs: [
				{ id: "terra-medium-bypass", name: "x", modeLabel: "Bypass [Medium]", model: "gpt-5.6-terra" },
				{ id: "terra-high-bypass", name: "x", modeLabel: "Bypass [High]", model: "gpt-5.6-terra" },
			],
		};
		const previous: AgentConfiguration = {
			id: "codex-default",
			name: "x",
			modeLabel: "Bypass [High] — Default",
			model: "gpt-5.6-sol",
		};

		expect(pickConfigForModelChange(terra, previous)?.id).toBe("terra-high-bypass");
	});

	it("returns the first preset when there is no previous", () => {
		expect(pickConfigForModelChange(opus, null)?.id).toBe("auto-opus-xhigh");
	});

	it("returns null for an empty group", () => {
		expect(pickConfigForModelChange({ label: "x", configs: [] }, null)).toBeNull();
	});
});

describe("MODEL_GROUP_LABELS", () => {
	it("covers the Claude model strings that drove the redesign", () => {
		expect(MODEL_GROUP_LABELS["claude-fable-5-2[1m]"]).toBe("Fable 5.2");
		expect(MODEL_GROUP_LABELS["claude-fable-5-1[1m]"]).toBe("Fable 5.1");
		expect(MODEL_GROUP_LABELS["claude-opus-5-6[1m]"]).toBe("Opus 5.6");
		expect(MODEL_GROUP_LABELS["claude-sonnet-5-6"]).toBe("Sonnet 5.6");
		expect(MODEL_GROUP_LABELS["claude-opus-5-5[1m]"]).toBe("Opus 5.5");
		expect(MODEL_GROUP_LABELS["claude-fable-5"]).toBe("Fable 5");
		expect(MODEL_GROUP_LABELS["claude-opus-4-8[1m]"]).toBe("Opus 4.8");
		expect(MODEL_GROUP_LABELS["claude-sonnet-5-5"]).toBe("Sonnet 5.5");
		expect(MODEL_GROUP_LABELS["claude-sonnet-5"]).toBe("Sonnet 5");
		expect(MODEL_GROUP_LABELS["claude-haiku-5-5"]).toBe("Haiku 5.5");
		expect(MODEL_GROUP_LABELS["claude-opus-4-7[1m]"]).toBe("Opus 4.7");
	});
});

describe("resolveFavoriteChips", () => {
	const codex: CodingAgent = {
		id: "builtin-codex",
		name: "Codex",
		baseCommand: "codex",
		configurations: [{ id: "codex-default", name: "Default (GPT-5.5)", model: "gpt-5.5" }],
	};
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

	it("orders by uses (then recency) and builds Provider · Model · Mode labels", () => {
		const chips = resolveFavoriteChips(
			[fav("builtin-claude", "bypass-opus-medium", 1, 5), fav("builtin-codex", "codex-default", 9, 1)],
			[claude, codex],
		);
		expect(chips.map((c) => c.label)).toEqual([
			"Codex · GPT-5.5 · Default",
			"Claude · Opus 4.8 · Bypass · Medium",
		]);
		expect(chips[1]).toMatchObject({ agentId: "builtin-claude", configId: "bypass-opus-medium", storedConfigId: "bypass-opus-medium" });
	});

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

	it("shows a favorite whose configId carries a live model, and keeps each saved effort as its own row", () => {
		const dev3: CodingAgent = { id: "builtin-dev3", name: "dev3", baseCommand: "", configurations: [{ id: "dev3-never-ask", name: "Never ask" }] };
		const live = "dev3-never-ask|model=anthropic/claude-opus-5-6";
		const chips = resolveFavoriteChips(
			[fav("builtin-dev3", live, 2, 0), { ...fav("builtin-dev3", live, 1, 0), harnessThinkingLevel: "high" }],
			[dev3],
		);
		expect(chips.map((c) => [c.configId, c.harnessThinkingLevel])).toEqual([[live, undefined], [live, "high"]]);
		expect(chips[0].label).toBe("dev3 · claude-opus-5-6 · Never ask");
	});

	it("names the provider when two favorites would read the same (review 2842 point 3)", () => {
		const dev3: CodingAgent = { id: "builtin-dev3", name: "dev3 Agent", baseCommand: "", configurations: [{ id: "dev3-never-ask", name: "Never ask" }] };
		const chips = resolveFavoriteChips(
			[
				{ ...fav("builtin-dev3", "dev3-never-ask|model=openai/gpt-6.3-astra", 2, 0), harnessThinkingLevel: "high" },
				{ ...fav("builtin-dev3", "dev3-never-ask|model=openai-codex/gpt-6.3-astra", 1, 0), harnessThinkingLevel: "high" },
				fav("builtin-dev3", "dev3-never-ask|model=anthropic/fable-5", 0, 0),
			],
			[dev3],
		);
		expect(chips.map((c) => c.label)).toEqual([
			"dev3 Agent · gpt-6.3-astra · openai · Never ask",
			"dev3 Agent · gpt-6.3-astra · openai-codex · Never ask",
			"dev3 Agent · fable-5 · Never ask",
		]);
	});

	it("shows the favorite saved under the listed key when two collapse onto it, the one launches count toward", () => {
		const listed = "dev3-never-ask|model=openai-codex/gpt-6.3-astra";
		const dev3: CodingAgent = {
			id: "builtin-dev3",
			name: "dev3 Agent",
			baseCommand: "",
			configurations: [{ id: "dev3-never-ask", name: "Never ask" }, { id: listed, name: "Never ask", model: "openai-codex/gpt-6.3-astra" }],
		};
		const chips = resolveFavoriteChips([fav("builtin-dev3", "dev3-never-ask|model=openai/gpt-6.3-astra", 5, 0), fav("builtin-dev3", listed, 0, 0)], [dev3]);
		expect(chips.map((c) => c.storedConfigId)).toEqual([listed]);
	});

	it("keeps the provider out of labels that already differ by effort", () => {
		const dev3: CodingAgent = { id: "builtin-dev3", name: "dev3 Agent", baseCommand: "", configurations: [{ id: "dev3-never-ask", name: "Never ask" }] };
		const chips = resolveFavoriteChips(
			[
				{ ...fav("builtin-dev3", "dev3-never-ask|model=openai/gpt-6.3-astra", 2, 0), harnessThinkingLevel: "high" },
				{ ...fav("builtin-dev3", "dev3-never-ask|model=openai-codex/gpt-6.3-astra", 1, 0), harnessThinkingLevel: "low" },
			],
			[dev3],
		);
		expect(chips.map((c) => c.label)).toEqual(["dev3 Agent · gpt-6.3-astra · Never ask", "dev3 Agent · gpt-6.3-astra · Never ask"]);
	});
});

describe("installedAgentsFirst", () => {
	const list = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];

	it("moves agents that are not installed below the installed ones, keeping each group's order", () => {
		const out = installedAgentsFirst(list, [
			{ agentId: "a", installed: false },
			{ agentId: "b", installed: true },
			{ agentId: "c", installed: false },
			{ agentId: "d", installed: true },
		]);
		expect(out.map((x) => x.id)).toEqual(["b", "d", "a", "c"]);
	});

	it("treats an agent with no availability result as installed and does not mutate the input", () => {
		const out = installedAgentsFirst(list, [{ agentId: "b", installed: false }]);
		expect(out.map((x) => x.id)).toEqual(["a", "c", "d", "b"]);
		expect(list.map((x) => x.id)).toEqual(["a", "b", "c", "d"]);
		expect(installedAgentsFirst(list, []).map((x) => x.id)).toEqual(["a", "b", "c", "d"]);
	});
});

describe("Antigravity model labels", () => {
	it("names each model without the vendor and groups every effort and mode under it", () => {
		const agy = DEFAULT_AGENTS.find((a) => a.id === "builtin-agy")!;
		const groups = buildPickerGroups(agy).map((g) => g.label);
		expect(groups).toEqual(["Neon", "Carbon", "Argon", "Hydrogen"]);
		const auto = agy.configurations.find((c) => c.id === "agy-auto-neon-xhigh")!;
		expect(getModeLeafLabel(auto)).toBe("Auto · X-High");
	});
});
