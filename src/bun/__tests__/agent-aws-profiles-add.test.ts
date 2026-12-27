import { expect, it, vi } from "vitest";
import { bedrockProfileEnv, resolveBedrockProfile } from "../../shared/llm-provider";
import type { CodingAgent } from "../../shared/types";

const store = vi.hoisted(() => ({ agents: [] as unknown[] }));
vi.mock("../agents", () => ({
	getAllAgents: async () => store.agents,
	saveAllAgents: async (agents: unknown[]) => void (store.agents = agents),
	updateStoredAgent: async (id: string, change: (agent: CodingAgent) => CodingAgent | undefined) => {
		store.agents = (store.agents as CodingAgent[]).map((agent) => (agent.id === id ? (change(agent) ?? agent) : agent));
	},
}));

import { addAgentAwsProfile, setAgentAwsProfiles } from "../agent-aws-profiles";

it("adds a found AWS profile beside the agent's own, and never points a listed name at another account", async () => {
	const bedrock = { geo: "global", profiles: [{ name: "team", awsProfile: "team-prod" }], defaultProfile: "team" };
	store.agents = [{ id: "a", name: "Claude", baseCommand: "claude", configurations: [], llmProvider: "bedrock", providerConfig: { bedrock } }, { id: "other" }];
	expect(await addAgentAwsProfile("a", { name: "team-prod", awsProfile: "team-prod" })).toBe("team");
	expect(await addAgentAwsProfile("a", { name: "team", awsProfile: "team", region: "eu-west-1" })).toBe("team (2)");
	const [agent, other] = store.agents as CodingAgent[];
	expect(agent.providerConfig?.bedrock).toEqual({ ...bedrock, profiles: [...bedrock.profiles, { name: "team (2)", awsProfile: "team", region: "eu-west-1" }] });
	expect(other).toEqual({ id: "other" });
});

it("launches an account in its own region when the agent lists its AWS profile without one", async () => {
	const profiles = [{ name: "prod", awsProfile: "prod" }];
	store.agents = [{ id: "a", name: "Claude", baseCommand: "claude", configurations: [], llmProvider: "bedrock", providerConfig: { bedrock: { profiles } } }];
	const name = await addAgentAwsProfile("a", { name: "prod", awsProfile: "prod", region: "us-west-2" });
	const { profile } = resolveBedrockProfile("bedrock", (store.agents as CodingAgent[])[0].providerConfig, name);
	expect(bedrockProfileEnv(profile)).toEqual({ AWS_PROFILE: "prod", AWS_REGION: "us-west-2" });
});

it("never answers with a duplicate name that runs on another account", async () => {
	const profiles = [{ name: "dev", awsProfile: "acct-a" }, { name: "dev", awsProfile: "acct-b" }];
	store.agents = [{ id: "a", name: "Claude", baseCommand: "claude", configurations: [], llmProvider: "bedrock", providerConfig: { bedrock: { profiles } } }];
	const name = await addAgentAwsProfile("a", { name: "acct-b", awsProfile: "acct-b" });
	expect(resolveBedrockProfile("bedrock", (store.agents as CodingAgent[])[0].providerConfig, name).profile?.awsProfile).toBe("acct-b");
});

it("keeps both of two profiles added at once, and a row the user has not finished", async () => {
	const unfinished = { name: "prod", awsProfile: "" };
	store.agents = [{ id: "a", name: "Claude", baseCommand: "claude", configurations: [], llmProvider: "bedrock", providerConfig: { bedrock: { profiles: [unfinished] } } }];
	await Promise.all([addAgentAwsProfile("a", { name: "one", awsProfile: "one" }), addAgentAwsProfile("a", { name: "two", awsProfile: "two" })]);
	expect((store.agents as CodingAgent[])[0].providerConfig?.bedrock?.profiles).toEqual([unfinished, { name: "one", awsProfile: "one" }, { name: "two", awsProfile: "two" }]);
});

it("keeps the AWS files of a listed account when a caller that cannot name them rewrites the list", async () => {
	const awsFiles = { AWS_CONFIG_FILE: "/client/config" };
	store.agents = [{ id: "a", name: "Claude", baseCommand: "claude", configurations: [], llmProvider: "bedrock", providerConfig: { bedrock: { profiles: [{ name: "client", awsProfile: "prod", awsFiles }] } } }];
	await setAgentAwsProfiles("a", [{ name: "client", awsProfile: "prod", region: "eu-west-1" }, { name: "own", awsProfile: "prod" }], undefined);
	expect((store.agents as CodingAgent[])[0].providerConfig?.bedrock?.profiles).toEqual([{ name: "client", awsProfile: "prod", region: "eu-west-1", awsFiles }, { name: "own", awsProfile: "prod" }]);
});
