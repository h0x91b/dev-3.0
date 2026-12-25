import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildSidecarConfig, catalogModelWireName, providerDisplayName, type ModelCatalog } from "../../shared/model-catalog";
import type { ModelCatalogView, ModelSidecarStatus } from "../../shared/types";

const h = vi.hoisted(() => ({
	save: vi.fn(),
	load: vi.fn((): ModelCatalog => ({ providers: [], models: [] })),
	loadKeys: vi.fn(() => ({}) as Record<string, string>),
	setKey: vi.fn(),
	forget: vi.fn(),
	status: vi.fn(
		(): ModelSidecarStatus => ({ running: false, starting: false, binaryAvailable: true, version: "v0", providerCount: 0, modelCount: 0 }),
	),
	restart: vi.fn(),
	cancelRestart: vi.fn(),
}));

vi.mock("../model-catalog-store", () => ({
	saveModelCatalog: h.save,
	loadModelCatalog: h.load,
	loadProviderKeys: h.loadKeys,
	setProviderKey: h.setKey,
	forgetProviderKeys: h.forget,
}));
vi.mock("../model-sidecar", () => ({
	cancelScheduledRestart: h.cancelRestart,
	getModelSidecarStatus: h.status,
	ensureModelSidecar: vi.fn(),
	listSidecarModels: vi.fn(),
	restartModelSidecar: h.restart,
	stopModelSidecar: vi.fn(),
}));

import { modelCatalogHandlers, modelCatalogSave } from "../rpc-handlers/model-catalog";

const OPENROUTER = { id: "p-1", kind: "openrouter" as const, label: "OpenRouter", hasKey: true };

beforeEach(() => {
	vi.clearAllMocks();
});

describe("saving the catalog", () => {
	// Both providers resolve to the same key in the generated config, so the second
	// silently overwrites the first and every model under it stops routing. The
	// settings table blocks it; the connect flow appends without ever seeing it.
	it("refuses a second provider that would serve the same wire prefix", async () => {
		const view: ModelCatalogView = {
			providers: [OPENROUTER, { ...OPENROUTER, id: "p-2", hasKey: false }],
			models: [{ id: "m-1", providerId: "p-1", name: "fast", modelId: "deepseek/flash" }],
		};
		await expect(modelCatalogSave({ catalog: view })).rejects.toThrow(/already serves "openrouter"/);
		// Nothing is written, so the working catalog survives the rejected save.
		expect(h.save).not.toHaveBeenCalled();
		expect(h.setKey).not.toHaveBeenCalled();
	});
});

describe("renaming a custom provider", () => {
	const model = { id: "m-1", providerId: "c-1", name: "kimi", modelId: "kimi-k3" };
	const custom = { id: "c-1", kind: "custom" as const, label: "Custom endpoint", baseUrl: "https://a.example", hasKey: false };

	/** Saves the provider, then a rename of it; returns what an agent holds and what was persisted. */
	async function saveThenRename() {
		await modelCatalogSave({ catalog: { providers: [custom], models: [model] } });
		const first = h.save.mock.calls[0][0] as ModelCatalog;
		h.load.mockReturnValueOnce(first);
		const view = await modelCatalogSave({ catalog: { providers: [{ ...custom, label: "Kimi code" }], models: [model] } });
		return { first, view, renamed: h.save.mock.calls[1][0] as ModelCatalog };
	}

	it("keeps the wire name an agent already holds, shows the new name under the old prefix, and never writes a wire key to disk", async () => {
		const { first, view, renamed } = await saveThenRename();
		const heldByAgent = catalogModelWireName(first, "m-1");
		expect(heldByAgent).toBe("custom-custom-endpoint/kimi");
		expect(catalogModelWireName(renamed, "m-1")).toBe(heldByAgent);
		expect(Object.keys(buildSidecarConfig(renamed).providers)).toEqual(["custom-custom-endpoint"]);
		expect(view.providers[0]).toMatchObject({ label: "Kimi code", wireKey: "custom-custom-endpoint" });
		// The rename is stored beside the routing label, and no wire key reaches disk.
		expect(renamed.providers[0]).toMatchObject({ label: "Custom endpoint", displayName: "Kimi code" });
		expect(renamed.providers[0]).not.toHaveProperty("wireKey");
	});

	it("does not trust a wire key or display name sent by the renderer", async () => {
		await modelCatalogSave({ catalog: { providers: [{ ...custom, wireKey: "custom-evil" }], models: [] } });
		expect(h.save.mock.calls[0][0].providers[0]).not.toHaveProperty("wireKey");
		expect(h.save.mock.calls[0][0].providers[0].label).toBe("Custom endpoint");
	});

	// An older app version shares model-catalog.json: it reads and re-saves only
	// id/kind/label/baseUrl/apiFormat/usageSource, so `displayName` is dropped.
	it("keeps routing intact when an older app version re-saves the file, at the cost of the shown name", async () => {
		const { first, renamed } = await saveThenRename();
		const heldByAgent = catalogModelWireName(first, "m-1")!;
		const oldSaved: ModelCatalog = {
			models: renamed.models,
			providers: renamed.providers.map((p) => ({
				id: p.id,
				kind: p.kind,
				label: p.label,
				baseUrl: p.baseUrl,
				apiFormat: p.apiFormat,
				usageSource: p.usageSource,
			})),
		};
		// What an older reader derives from the label alone.
		expect(`custom-${oldSaved.providers[0].label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}/${model.name}`).toBe("custom-custom-endpoint/kimi");
		expect(heldByAgent).toBe("custom-custom-endpoint/kimi");
		expect(catalogModelWireName(oldSaved, "m-1")).toBe(heldByAgent);
		// Documented trade-off: the rename is lost, the routing is not.
		expect(providerDisplayName(oldSaved.providers[0])).toBe("Custom endpoint");
	});
});

describe("revealing a stored key", () => {
	// The keys file also holds the sidecar's at-rest encryption key under a
	// reserved slot. Naming a slot that is not a provider must reveal nothing.
	it("never reveals a slot that is not a provider in the catalog", () => {
		h.load.mockReturnValue({ providers: [], models: [] });
		h.loadKeys.mockReturnValue({ "dev3:sidecar-encryption-key": "deadbeef" });
		expect(() =>
			modelCatalogHandlers.modelCatalogRevealKey({ providerId: "dev3:sidecar-encryption-key" }),
		).toThrow(/no stored key/);
	});
});
