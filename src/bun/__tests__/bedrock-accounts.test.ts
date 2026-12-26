import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { accountProfile, withBedrockClaude } from "../../shared/bedrock-accounts";
import { withAwsProfile } from "../../shared/llm-provider";
import { type CodingAgent, DEFAULT_AGENTS } from "../../shared/types";
import { applyBedrockProfileEnv, mergeWithDefaults } from "../agents";
import { addBedrockAccount, listBedrockAccounts } from "../bedrock-accounts";
import { harnessAccount, listHarnessAccounts, registerHarnessAccount } from "../harness/accounts";

let root: string;
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "bedrock-accounts-"));
});

const launchEnv = (agent: CodingAgent, bedrockProfile?: string) => {
	const env: Record<string, string> = {};
	applyBedrockProfileEnv(agent, undefined, env, { bedrockProfile });
	return env;
};

describe("one Bedrock account", () => {
	it("runs a terminal launch and a dev3 Agent chat on the same AWS profile, region and file", async () => {
		const account = addBedrockAccount({ awsProfile: "work", env: { AWS_REGION: "eu-west-1", AWS_CONFIG_FILE: "/w/config", AWS_SECRET_ACCESS_KEY: "no" }, name: "Work" }, root);
		const agent = withBedrockClaude(DEFAULT_AGENTS, account, "new")?.find(({ id }) => id === "new") as CodingAgent;
		const where = { AWS_PROFILE: "work", AWS_REGION: "eu-west-1", AWS_CONFIG_FILE: "/w/config" };
		expect(launchEnv(agent)).toEqual(where);
		expect(JSON.parse(readFileSync(join(root, account.id, "auth.json"), "utf8"))).toEqual({ "amazon-bedrock": { type: "api_key", env: where } });
		expect((await harnessAccount(account.id, root)).env).toEqual({ AWS_CONFIG_FILE: "/w/config" });
	});

	it("applies the account to a Claude that starts through the user's own wrapper", () => {
		const wrapped = DEFAULT_AGENTS.map((agent) => (agent.id === "builtin-claude" ? { ...agent, baseCommand: "my-wrapper" } : agent));
		const agent = withBedrockClaude(wrapped, { id: "a", name: "Work", awsProfile: "work" }, "new")?.find(({ id }) => id === "new") as CodingAgent;
		expect(launchEnv(agent)).toEqual({ AWS_PROFILE: "work" });
	});

	it("lists an account dev3 Agent made earlier, skips one on a key, and adds none twice", () => {
		for (const [id, bedrock] of [["old", { type: "api_key", env: { AWS_PROFILE: "team" } }], ["key", { type: "api_key", key: "secret" }]] as const) {
			mkdirSync(join(root, id), { recursive: true });
			writeFileSync(join(root, id, "auth.json"), JSON.stringify({ "amazon-bedrock": bedrock }));
			registerHarnessAccount(id, "Amazon Bedrock", root);
		}
		expect(listBedrockAccounts(root)).toEqual([{ id: "old", name: "team", awsProfile: "team" }]);
		expect(addBedrockAccount({ awsProfile: "team" }, root).id).toBe("old");
		expect(listHarnessAccounts(root).accounts).toHaveLength(2);
	});
});

describe("agents saved before Bedrock accounts", () => {
	const saved: CodingAgent = { id: "mine", name: "Mine", baseCommand: "claude", configurations: [], llmProvider: "bedrock", providerConfig: { bedrock: { profiles: [{ name: "prod", awsProfile: "p", region: "us-east-1" }], defaultProfile: "prod" } } };

	it("stay as they are: no second Bedrock Claude, no moved profile", () => {
		expect(withBedrockClaude([...DEFAULT_AGENTS, saved], { id: "a", name: "x", awsProfile: "x" }, "new")).toBeNull();
		expect(mergeWithDefaults([saved])[0]).toEqual(saved);
		const { profiles, name } = withAwsProfile(saved.providerConfig?.bedrock?.profiles ?? [], accountProfile({ id: "a", name: "prod", awsProfile: "p", awsFiles: { AWS_CONFIG_FILE: "/other" } }));
		const grown = { ...saved, providerConfig: { bedrock: { profiles, defaultProfile: "prod" } } };
		expect(launchEnv(grown)).toEqual({ AWS_PROFILE: "p", AWS_REGION: "us-east-1" });
		expect(launchEnv(grown, name)).toEqual({ AWS_PROFILE: "p", AWS_CONFIG_FILE: "/other" });
	});

	it("gives the added agent presets Claude gains later, and keeps it deletable", () => {
		const added = withBedrockClaude(DEFAULT_AGENTS, { id: "a", name: "x", awsProfile: "x" }, "new")?.find(({ id }) => id === "new") as CodingAgent;
		const [first] = mergeWithDefaults([{ ...added, configurations: added.configurations.slice(1) }]);
		expect(first.configurations.map(({ id }) => id).sort()).toEqual(added.configurations.map(({ id }) => id).sort());
		expect(first).toMatchObject({ id: "new", isDefault: false, llmProvider: "bedrock" });
	});
});
