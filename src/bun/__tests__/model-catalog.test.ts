import { describe, expect, it } from "vitest";
import { CODEX_PROVIDER_KEY, buildSidecarConfig, nativeModelIdForWireName, providerCannotListModels, resolveModelRoleLaunch, validateCatalog, type ModelCatalog } from "../../shared/model-catalog";

/** A catalog with one key per provider kind the UI can offer. */
function catalog(): ModelCatalog {
	return {
		providers: [
			{ id: "p-oai", kind: "openai", label: "OpenAI" },
			{ id: "p-or", kind: "openrouter", label: "OpenRouter" },
			{ id: "p-custom", kind: "custom", label: "My Box", baseUrl: "https://llm.example.com/v1" },
		],
		models: [
			{ id: "m-fast", providerId: "p-or", name: "fast-gremlin", modelId: "deepseek/deepseek-flash" },
			{ id: "m-main", providerId: "p-oai", name: "my-main", modelId: "gpt-5.6-sol" },
			{ id: "m-local", providerId: "p-custom", name: "local", modelId: "qwen3" },
		],
	};
}

const RUNTIME = { baseUrl: "http://127.0.0.1:41234", sessionKey: "sk-bf-secret" };

describe("wire names", () => {
	it("reads a wire name back to the provider's own model id, and claims no foreign model string", () => {
		expect(nativeModelIdForWireName(catalog(), "openrouter/fast-gremlin")).toBe("deepseek/deepseek-flash");
		expect(nativeModelIdForWireName(catalog(), "custom-my-box/local")).toBe("qwen3");

		// does not claim a model string that is not one of ours
		expect(nativeModelIdForWireName(catalog(), "claude-opus-5")).toBeUndefined();
		expect(nativeModelIdForWireName(catalog(), "openrouter/never-added")).toBeUndefined();
		expect(nativeModelIdForWireName(catalog(), "nosuchprovider/fast-gremlin")).toBeUndefined();
	});
});

describe("buildSidecarConfig", () => {
	it("declares one provider block per provider, keys only by reference, models as aliases, none for an empty catalog", () => {
		const config = buildSidecarConfig(catalog());
		expect(Object.keys(config.providers).sort()).toEqual(["custom-my-box", "openai", "openrouter"]);
		expect(config.providers.openrouter.keys[0].value).toBe("env.DEV3_LLM_KEY_OPENROUTER");
		expect(config.providers.openrouter.keys[0].aliases).toEqual({ "fast-gremlin": "deepseek/deepseek-flash" });
		expect(config.providers.openai.keys[0].aliases).toEqual({ "my-main": "gpt-5.6-sol" });
		// A credential value is never written into the document.
		const serialized = JSON.stringify(config);
		expect(serialized).not.toContain("sk-");
		expect(serialized.match(/"value":\s*"(?!env\.)/)).toBeNull();
		expect(buildSidecarConfig({ providers: [], models: [] }).providers).toEqual({});
	});

	it("lets a custom endpoint reach a private-network host, and only a custom one", () => {
		// A corporate gateway behind a VPN resolves to 10.x; the sidecar refuses it otherwise.
		const config = buildSidecarConfig(catalog());
		expect(config.providers["custom-my-box"].network_config?.allow_private_network).toBe(true);
		expect(config.providers.openai.network_config?.allow_private_network).toBeUndefined();
		expect(config.providers.openrouter.network_config?.allow_private_network).toBeUndefined();
	});

	it("serves a Gemini-format endpoint through the sidecar's native Gemini provider, with the API version in its base URL and no listing", () => {
		// Gemini's own shape keeps each tool call's thought signature; the OpenAI shape loses it on the way to Claude Code.
		const base = catalog();
		const gemini: ModelCatalog = {
			providers: [
				...base.providers,
				{ id: "p-gw", kind: "custom", label: "GW", baseUrl: "https://gw.example.com/", apiFormat: "gemini" },
				{ id: "p-gw2", kind: "custom", label: "GW Pinned", baseUrl: "https://gw.example.com/v1", apiFormat: "gemini" },
			],
			models: [...base.models, { id: "m-neon", providerId: "p-gw", name: "neon", modelId: "gemini-4-neon" }],
		};
		const config = buildSidecarConfig(gemini);
		expect(config.providers["custom-gw"].custom_provider_config?.base_provider_type).toBe("gemini");
		expect(config.providers["custom-gw"].custom_provider_config?.allowed_requests.list_models).toBe(false);
		expect(config.providers["custom-gw"].network_config?.base_url).toBe("https://gw.example.com/v1beta");
		// A version the user typed is theirs to choose, so it is not stripped as it is for the OpenAI shape.
		expect(config.providers["custom-gw-pinned"].network_config?.base_url).toBe("https://gw.example.com/v1");
		expect(config.providers["custom-my-box"].network_config?.base_url).toBe("https://llm.example.com");
		expect(providerCannotListModels(gemini, "m-neon")).toBe(true);
		expect(providerCannotListModels(gemini, "m-local")).toBe(false);
	});

	it("gates every provider behind one local session key, with absolute sqlite stores that log token counts, never bodies", () => {
		const config = buildSidecarConfig(catalog(), "/data/dev3");
		expect(config.client.enforce_auth_on_inference).toBe(true);
		expect(config.client.allow_direct_keys).toBe(false);
		const vk = config.governance.virtual_keys[0];
		expect(vk.value).toBe("env.DEV3_BIFROST_VIRTUAL_KEY");
		expect(vk.provider_configs.map((p) => p.provider).sort()).toEqual(["custom-my-box", "openai", "openrouter"]);
		// Absolute, since the sidecar resolves paths against its own CWD.
		expect(config.config_store.config?.path).toBe("/data/dev3/config.db");
		expect(config.logs_store.config?.path).toBe("/data/dev3/logs.db");
		// Without a store type the sidecar refuses to boot.
		expect(config.config_store).toMatchObject({ enabled: true, type: "sqlite" });
		expect(config.logs_store.enabled).toBe(true);
		expect(config.client.enable_logging).toBe(true);
		expect(config.client.disable_content_logging).toBe(true);
	});
});

describe("resolveModelRoleLaunch — Claude Code", () => {
	const bindings = { opus: "m-main", sonnet: "m-fast" };

	describe("auto mode's server-side safety check", () => {
		it("is turned off when a slot is served by a non-Anthropic provider", () => {
			const plan = resolveModelRoleLaunch("claude", { sonnet: "m-fast" }, catalog(), RUNTIME);
			expect(plan?.env.CLAUDE_CODE_AUTO_MODE_SERVER).toBe("0");
		});

		it("is turned off for a custom endpoint even when it speaks the Anthropic format", () => {
			const base = catalog();
			const custom: ModelCatalog = {
				providers: [...base.providers, { id: "p-box", kind: "custom", label: "Box", baseUrl: "https://box.example.com", apiFormat: "anthropic" }],
				models: [...base.models, { id: "m-box", providerId: "p-box", name: "box", modelId: "claude-opus-5-5" }],
			};
			const plan = resolveModelRoleLaunch("claude", { opus: "m-box" }, custom, RUNTIME);
			expect(plan?.env.CLAUDE_CODE_AUTO_MODE_SERVER).toBe("0");
		});
	});

	it("points Claude at the sidecar by env only, binding slots to wire names, filling unassigned ones, and clearing a stale API key", () => {
		const plan = resolveModelRoleLaunch("claude", bindings, catalog(), RUNTIME);
		expect(plan?.env.ANTHROPIC_BASE_URL).toBe("http://127.0.0.1:41234/anthropic");
		expect(plan?.env.ANTHROPIC_AUTH_TOKEN).toBe("sk-bf-secret");
		expect(plan?.args).toEqual([]);
		expect(plan?.unsetEnv).toContain("ANTHROPIC_API_KEY");
		expect(plan?.env.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe("openai/my-main");
		expect(plan?.env.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe("openrouter/fast-gremlin");
		// An unassigned slot gets the launch model, never a Claude id the proxy cannot serve.
		expect(plan?.env.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe(plan?.modelFlag);
		expect(plan?.env.ANTHROPIC_DEFAULT_FABLE_MODEL).toBe(plan?.modelFlag);
		expect(plan?.env.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe("openai/my-main");
	});

	it("rewrites the launch model to the preset's slot or a bound one, never a Claude id the proxy cannot serve", () => {
		const cases: Array<[name: string, slots: Record<string, string>, preset: string, expected: string]> = [
			["the slot the preset already meant", bindings, "claude-sonnet-5", "openrouter/fast-gremlin"],
			["a bound slot when the preset's model matches none", { sonnet: "m-fast" }, "claude-opus-5", "openrouter/fast-gremlin"],
		];
		for (const [name, slots, preset, expected] of cases) {
			expect(resolveModelRoleLaunch("claude", slots, catalog(), RUNTIME, preset)?.modelFlag, name).toBe(expected);
		}
		expect(resolveModelRoleLaunch("claude", bindings, catalog(), RUNTIME, "claude-haiku-4-5")?.modelFlag).not.toContain("claude-");
	});
});

describe("resolveModelRoleLaunch — Codex CLI", () => {
	const bindings = { main: "m-main", subagent: "m-fast", review: "m-local" };

	it("hands Codex the session key and a Responses provider over HTTP, launching on the main role with each role's own model", () => {
		const plan = resolveModelRoleLaunch("codex", bindings, catalog(), RUNTIME);
		expect(plan?.env.OPENAI_API_KEY).toBe("sk-bf-secret");
		// The flag beats the config, so the launch model is rewritten to the main role.
		expect(plan?.modelFlag).toBe("openai/my-main");
		const args = plan?.args.join(" ") ?? "";
		expect(args).toContain(`model_providers.${CODEX_PROVIDER_KEY}.wire_api="responses"`);
		expect(args).toContain(`model_providers.${CODEX_PROVIDER_KEY}.supports_websockets=false`);
		expect(args).toContain(`model_providers.${CODEX_PROVIDER_KEY}.base_url="http://127.0.0.1:41234/openai/v1"`);
		expect(args).toContain(`model_provider="${CODEX_PROVIDER_KEY}"`);
		expect(args).toContain('model="openai/my-main"');
		expect(args).toContain('agents.default_subagent_model="openrouter/fast-gremlin"');
		expect(args).toContain('review_model="custom-my-box/local"');
	});
});

describe("validation", () => {
	it("reports duplicate names, orphaned models, unfinished rows, wire-hostile names and missing base URLs", () => {
		const cases: Array<[code: string, mutate: (c: ModelCatalog) => void, expected: object]> = [
			// A role binding must be unambiguous.
			["duplicate-name", (c) => void c.models.push({ id: "m-dup", providerId: "p-oai", name: "fast-gremlin", modelId: "gpt-5-mini" }), { modelId: "m-dup" }],
			["unknown-provider", (c) => void (c.providers = c.providers.filter((p) => p.id !== "p-or")), { modelId: "m-fast" }],
			// A half-typed row is unfinished, not malformed.
			["incomplete", (c) => void c.models.push({ id: "m-new", providerId: "p-oai", name: "", modelId: "" }), { modelId: "m-new" }],
			["invalid-name", (c) => void (c.models[0].name = "fast/gremlin"), {}],
			["missing-base-url", (c) => void (c.providers[2].baseUrl = ""), {}],
		];
		for (const [code, mutate, expected] of cases) {
			const bad = catalog();
			mutate(bad);
			expect(validateCatalog(bad), code).toEqual([expect.objectContaining({ code, ...expected })]);
		}
	});
});
