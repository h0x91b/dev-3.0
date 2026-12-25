import { CLAUDE_ROLE_BUILTIN_MODEL, RECOMMENDED_MODELS, RECOMMENDED_REVISION, applyPresetUpdates, catalogForCurrentRevision, markRevisionSeen, pendingPresetUpdates, RECOMMENDED_TIERS, SEEDED_GROUP_LABEL, SMART_GROUP_LABEL, seedAgentPresets, seedCatalogModels, seedPresetForTier, seedPresetsForAgent, tierOfPreset } from "../../shared/recommended-models";
import type { CodingAgent, ModelCatalogView } from "../../shared/types";
import { resolveModelRate } from "../../shared/agent-pricing";

describe("the curated list itself", () => {
	it("prices every recommendation and built-in, and is actually cheaper than what it replaces — the whole premise", () => {
		for (const builtin of Object.values(CLAUDE_ROLE_BUILTIN_MODEL)) {
			expect(resolveModelRate(builtin), builtin).not.toBeNull();
		}
		for (const model of RECOMMENDED_MODELS) {
			expect(resolveModelRate(model.modelId), model.modelId).not.toBeNull();
			const ours = resolveModelRate(model.modelId)!;
			const theirs = resolveModelRate(CLAUDE_ROLE_BUILTIN_MODEL[model.pricedAgainst])!;
			expect(ours.output, model.modelId).toBeLessThan(theirs.output);
		}
	});
});

describe("seeding a freshly connected provider", () => {
	let n = 0;
	const newId = () => `id-${++n}`;
	beforeEach(() => {
		n = 0;
	});

	const provider = { id: "p1", kind: "openrouter" as const, label: "OpenRouter", hasKey: true };
	const emptyCatalog: ModelCatalogView = { providers: [provider], models: [] };

	function claudeAgent(): CodingAgent {
		return {
			id: "claude",
			name: "Claude Code",
			baseCommand: "claude",
			defaultConfigId: "c1",
			configurations: [
				{ id: "c1", name: "Default (Opus 5)", model: "claude-opus-5[1m]", permissionMode: "auto", additionalArgs: ["--verbose"] },
			],
		};
	}

	it("adds every recommendation under that provider, and nothing the second time", () => {
		const once = seedCatalogModels(emptyCatalog, "p1", newId);
		expect(once.models.map((m) => m.modelId).sort()).toEqual(RECOMMENDED_MODELS.map((m) => m.modelId).sort());
		expect(once.models.every((m) => m.providerId === "p1")).toBe(true);
		const twice = seedCatalogModels(once, "p1", newId);
		expect(twice.models).toHaveLength(once.models.length);
	});

	it("renames around a taken name and binds the model it just seeded, never a stranger's model that owns the same name", () => {
		// The user already has a model with the curated name on their own endpoint. The
		// seeded recommendation is renamed around it, so a lookup by curated name
		// would resolve to THEIR model — the silent wrong-model case.
		const taken: ModelCatalogView = {
			providers: [provider, { id: "p2", kind: "custom", label: "Mine", hasKey: false }],
			models: [{ id: "stranger", providerId: "p2", name: RECOMMENDED_MODELS[1].name, modelId: "mine/whatever" }],
		};
		const catalog = seedCatalogModels(taken, "p1", newId);
		const names = catalog.models.map((m) => m.name);
		expect(new Set(names).size).toBe(names.length);
		const preset = seedPresetForTier(claudeAgent(), catalog, RECOMMENDED_TIERS[0], newId)!;
		expect(Object.values(preset.modelRoles!)).not.toContain("stranger");
		const fable = catalog.models.find((m) => m.id === preset.modelRoles!.fable);
		expect(fable?.modelId).toBe(RECOMMENDED_MODELS[1].modelId);
		expect(fable?.providerId).toBe("p1");
	});

	it("refuses to seed an agent dev3 cannot route, leaving it completely untouched", () => {
		const gemini: CodingAgent = { ...claudeAgent(), id: "gemini", baseCommand: "gemini" };
		expect(seedPresetForTier(gemini, seedCatalogModels(emptyCatalog, "p1", newId), RECOMMENDED_TIERS[0], newId)).toBeNull();
		expect(seedPresetsForAgent(gemini, seedCatalogModels(emptyCatalog, "p1", newId), newId)).toEqual([]);
		const [out] = seedAgentPresets([gemini], seedCatalogModels(emptyCatalog, "p1", newId), newId);
		expect(out).toEqual(gemini);
	});

	it("refuses a partial binding rather than sending one role to a model the proxy has no idea about", () => {
		const catalog = seedCatalogModels(emptyCatalog, "p1", newId);
		// Drop a model this tier genuinely needs, not just any model in the list.
		const needed = RECOMMENDED_TIERS[0].claude.opus;
		const short = { ...catalog, models: catalog.models.filter((m) => m.name !== needed) };
		expect(seedPresetForTier(claudeAgent(), short, RECOMMENDED_TIERS[0], newId)).toBeNull();
	});
});

describe("keeping an already-seeded user current", () => {
	let n = 0;
	const newId = () => `new-${++n}`;
	beforeEach(() => {
		n = 0;
	});

	const provider = { id: "p1", kind: "openrouter" as const, label: "OpenRouter", hasKey: true };

	/** A user seeded by an older revision: the preset is stamped behind the
	 *  current one and its catalog is missing what the new revision added. */
	function oldWorld() {
		const catalog: ModelCatalogView = {
			providers: [provider],
			models: [{ id: "m-old", providerId: "p1", name: "legacy", modelId: "legacy/model" }],
		};
		const agent: CodingAgent = {
			id: "claude",
			name: "Claude Code",
			baseCommand: "claude",
			defaultConfigId: "c1",
			configurations: [
				{ id: "c1", name: "Default", model: "claude-opus-5[1m]" },
				{
					id: "seeded",
					name: SEEDED_GROUP_LABEL,
					groupLabel: SEEDED_GROUP_LABEL,
					modelRoles: { fable: "m-old", opus: "m-old", sonnet: "m-old", haiku: "m-old" },
					seededRevision: RECOMMENDED_REVISION - 1,
				},
			],
		};
		return { catalog, agent };
	}

	it("proposes the models this revision added, without saving them first", () => {
		const { catalog, agent } = oldWorld();
		const proposed = catalogForCurrentRevision(catalog, newId)!;
		// The saved catalog is untouched — the user has not agreed to anything.
		expect(catalog.models).toHaveLength(1);
		expect(proposed.models.length).toBe(1 + RECOMMENDED_MODELS.length);

		const [update] = pendingPresetUpdates([agent], proposed);
		expect(update.configId).toBe("seeded");
		expect(update.changes.map((c) => c.roleId).sort()).toEqual(["fable", "haiku", "opus", "sonnet"]);
		// Both sides named, so the modal can show what is being replaced.
		expect(update.changes.every((c) => c.from === "legacy")).toBe(true);
		expect(update.changes.map((c) => c.to)).toContain(RECOMMENDED_MODELS[1].name);
	});

	it("appends that tier on approval, and rebinds, stamps and pins the launch slot of the old one in the same write", () => {
		const { catalog, agent } = oldWorld();
		const proposed = catalogForCurrentRevision(catalog, newId)!;
		const updates = pendingPresetUpdates([agent], proposed, newId);
		const [out] = applyPresetUpdates([agent], updates);
		const tiers = out.configurations.map(tierOfPreset).filter(Boolean);
		expect(tiers.sort()).toEqual(["practical", "smart"]);
		expect(out.configurations).toHaveLength(agent.configurations.length + 1);
		// And the appended one is a launchable preset, not a stub.
		const smart = out.configurations.find((c) => c.seededTier === "smart")!;
		expect(smart.groupLabel).toBe(SMART_GROUP_LABEL);
		expect(Object.keys(smart.modelRoles!).sort()).toEqual(["fable", "haiku", "opus", "sonnet"]);
		// An approved practical preset stops starting on the premium slot.
		const seeded = out.configurations.find((c) => c.id === "seeded")!;
		expect(seeded.model).toBe(CLAUDE_ROLE_BUILTIN_MODEL.opus);
		expect(seeded.seededRevision).toBe(RECOMMENDED_REVISION);
		expect(seeded.modelRoles).toEqual(updates.find((u) => !u.newPreset)!.modelRoles);
		// Everything else the user has is left exactly where it was.
		expect(out.configurations.find((c) => c.id === "c1")).toEqual(agent.configurations[0]);
	});

	it("stamps but changes nothing when the answer is no, and does not ask again about a declined tier it never created", () => {
		// Declining leaves the smart preset non-existent. If the decline only
		// stamped the presets it listed, the offer would return every launch.
		const { catalog, agent } = oldWorld();
		const proposed = catalogForCurrentRevision(catalog, newId)!;
		const [out] = markRevisionSeen([agent], pendingPresetUpdates([agent], proposed, newId));
		expect(out.configurations).toHaveLength(agent.configurations.length);
		expect(pendingPresetUpdates([out], proposed, newId)).toEqual([]);
		const seeded = out.configurations.find((c) => c.id === "seeded")!;
		expect(seeded.modelRoles).toEqual(agent.configurations[1].modelRoles);
		expect(seeded.seededRevision).toBe(RECOMMENDED_REVISION);
		expect(pendingPresetUpdates([out], proposed)).toEqual([]);
	});
});
