import { describe, expect, it } from "vitest";
import { applyBedrockProfileEnv, findConfig } from "../agents";
import { buildAgentEnv } from "../rpc-handlers/shared-pure";
import { bedrockProfilesFor, buildProviderEnv, resolveBedrockProfile, withBedrockGeo } from "../../shared/llm-provider";
import type { AgentConfiguration, CodingAgent, ProviderConfig } from "../../shared/types";

const PROFILES: ProviderConfig = {
	bedrock: {
		profiles: [
			{ name: "og", awsProfile: "og-aws-claude-code", region: "us-west-2" },
			{ name: "sandbox", awsProfile: "sandbox-aws-claude-code" },
		],
		defaultProfile: "sandbox",
	},
};

const bedrockAgent = (providerConfig: ProviderConfig = PROFILES, overrides?: Partial<CodingAgent>): CodingAgent => ({
	id: "claude-bedrock",
	name: "Claude · Bedrock",
	baseCommand: "claude",
	configurations: [],
	llmProvider: "bedrock",
	providerConfig,
	...overrides,
});

const config = (envVars?: Record<string, string>): AgentConfiguration => ({ id: "c1", name: "Auto", envVars });

describe("resolveBedrockProfile", () => {
	it("offers only usable Bedrock entries, the first per name, so a pick never resolves to another account", () => {
		// the native provider takes no profile even with a list stored
		expect(bedrockProfilesFor("anthropic", { anthropic: PROFILES.bedrock }), "the native provider takes no profile even with a list stored").toEqual([]);

		// drops entries with no AWS profile value
		expect(bedrockProfilesFor("bedrock", { bedrock: { profiles: [{ name: "x", awsProfile: " " }] } }), "drops entries with no AWS profile value").toEqual([]);

		// offers only the first entry per name, so a pick never resolves to another account
		const dup: ProviderConfig = { bedrock: { profiles: [{ name: "prod", awsProfile: "a" }, { name: "prod", awsProfile: "b" }] } };
		expect(bedrockProfilesFor("bedrock", dup).map((p) => p.awsProfile), "offers only the first entry per name, so a pick never resolves to another account").toEqual(["a"]);
		expect(resolveBedrockProfile("bedrock", dup, "prod").profile?.awsProfile, "offers only the first entry per name, so a pick never resolves to another account").toBe("a");
	});
});

describe("applyBedrockProfileEnv — launch env precedence", () => {
	it("the picked profile overrides the project's config.local.json env", () => {
		const extraEnv: Record<string, string> = {};
		const result = applyBedrockProfileEnv(bedrockAgent(), config(), extraEnv, { bedrockProfile: "og" });
		expect(result).toEqual({ resolvedBedrockProfile: "og" });
		// Same merge order the launch paths use: project env under the agent env.
		const projectEnv = { AWS_PROFILE: "sandbox", AWS_REGION: "eu-west-1" };
		const env = { ...projectEnv, ...buildAgentEnv(extraEnv, "t1") };
		expect(env.AWS_PROFILE).toBe("og-aws-claude-code");
		expect(env.AWS_REGION).toBe("us-west-2");
	});

	it("reports the asked-for profile an agent without profiles cannot run on, never another account in silence", () => {
		const env = {};
		expect(applyBedrockProfileEnv(bedrockAgent({}), config(), env, { bedrockProfile: "og" })).toEqual({ resolvedBedrockProfile: "og", bedrockProfileMissing: "og" });
		expect(applyBedrockProfileEnv(bedrockAgent({}), config(), env, {})).toEqual({});
		expect(env).toEqual({});
	});
});

it("runs a launch pinned to a model region there, in every model slot, and leaves the agent's own region alone", () => {
	const agent = bedrockAgent({ bedrock: { ...PROFILES.bedrock, geo: "global" } }, { configurations: [{ id: "auto", name: "Auto", model: "claude-opus-5-5" }] });
	const envFor = (configId: string) => {
		const picked = findConfig(agent, configId);
		return buildProviderEnv("bedrock", withBedrockGeo(agent, picked?.bedrockGeo).providerConfig, picked?.model);
	};
	const pinned = Object.entries(envFor("auto|geo=us")).filter(([key]) => key.includes("MODEL"));
	expect(pinned.length).toBeGreaterThan(1);
	for (const [key, id] of pinned) expect(id, key).toMatch(/^us\./);
	expect(envFor("auto").ANTHROPIC_MODEL).toBe("global.anthropic.claude-opus-5-5");
	expect(findConfig(agent, "auto|geo=mars")?.id).toBe("auto");
});
