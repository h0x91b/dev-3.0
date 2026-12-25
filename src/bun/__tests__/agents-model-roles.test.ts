import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentConfiguration } from "../../shared/types";
import type { ModelCatalog } from "../../shared/model-catalog";

const h = vi.hoisted(() => ({
	catalog: vi.fn<() => ModelCatalog>(),
	ensure: vi.fn<() => Promise<{ baseUrl: string; sessionKey: string }>>(),
	preflight: vi.fn(),
	writeCodexCatalog: vi.fn<() => Promise<string | undefined>>(),
}));

vi.mock("../model-catalog-store", () => ({ loadModelCatalog: h.catalog }));
vi.mock("../model-sidecar", () => ({
	ensureModelSidecar: h.ensure,
	preflightModelRoles: h.preflight,
	RUNTIME_DIR: "/tmp/dev3-probe-runtime",
}));
vi.mock("../codex-model-catalog", () => ({ writeCodexModelCatalog: h.writeCodexCatalog }));

import { applyModelRoleLaunch } from "../agents";

const CATALOG: ModelCatalog = {
	providers: [
		{ id: "p-oai", kind: "openai", label: "OpenAI" },
		{ id: "p-or", kind: "openrouter", label: "OpenRouter" },
	],
	models: [
		{ id: "m-main", providerId: "p-oai", name: "my-main", modelId: "gpt-5.6-sol" },
		{ id: "m-fast", providerId: "p-or", name: "fast", modelId: "deepseek/flash" },
	],
};

function preset(over: Partial<AgentConfiguration> = {}): AgentConfiguration {
	return { id: "c1", name: "Preset", model: "claude-opus-5", ...over };
}

beforeEach(() => {
	vi.clearAllMocks();
	h.catalog.mockReturnValue(CATALOG);
	h.ensure.mockResolvedValue({ baseUrl: "http://127.0.0.1:41234", sessionKey: "sk-bf-x" });
	h.preflight.mockResolvedValue({ ok: true, problems: [] });
	h.writeCodexCatalog.mockResolvedValue("/tmp/dev3-probe-runtime/codex-models.json");
});

describe("a Claude preset with roles", () => {
	const config = preset({ modelRoles: { opus: "m-main", sonnet: "m-fast" } });

	it("routes the session at the proxy with a per-run key, pinning the launch model at a catalog model", async () => {
		// Never at a Claude id the proxy cannot serve.
		const sonnetOnly = await applyModelRoleLaunch("claude", preset({ modelRoles: { sonnet: "m-fast" } }), {}, {});
		expect(sonnetOnly.config?.model, "pinned model").toBe("openrouter/fast");

		const env: Record<string, string> = {};
		await applyModelRoleLaunch("claude", config, env, {});
		expect(env.ANTHROPIC_BASE_URL).toBe("http://127.0.0.1:41234/anthropic");
		expect(env.ANTHROPIC_AUTH_TOKEN).toBe("sk-bf-x");
		expect(env.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe("openai/my-main");
		// Claude reads no Codex model catalog.
		expect(h.writeCodexCatalog, "no catalog metadata for Claude").not.toHaveBeenCalled();
	});

	it("refuses to launch when a role points at a deleted model", async () => {
		await expect(
			applyModelRoleLaunch("claude", preset({ modelRoles: { opus: "m-gone" } }), {}, {}),
		).rejects.toThrow(/no longer exist: opus/);
		expect(h.ensure).not.toHaveBeenCalled();
	});
});

describe("a Codex preset with roles", () => {
	preset({ model: "gpt-5.6-sol", modelRoles: { main: "m-main", subagent: "m-fast" } });

	it("refuses to launch when the main role is missing, instead of using Codex's own model", async () => {
		await expect(
			applyModelRoleLaunch("codex", preset({ modelRoles: { review: "m-fast" } }), {}, {}),
		).rejects.toThrow(/not the model the agent actually launches with/);
	});
});

