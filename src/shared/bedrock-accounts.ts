/**
 * One Amazon Bedrock account for terminal agents and dev3 Agent: a dev3 harness account whose Bedrock sign-in names an
 * AWS profile. See decisions/2026/12/26/one-bedrock-account.md.
 */
import type { AWS_FILE_ENV_KEYS } from "./aws-profiles";
import { agentAwsProvider, withAwsProfile } from "./llm-provider";
import { type BedrockProfile, type CodingAgent, DEFAULT_AGENTS, LLM_PROVIDER } from "./types";

/** Files other than the default `~/.aws` ones that the profile is read from. */
export type AwsFileEnv = Partial<Record<(typeof AWS_FILE_ENV_KEYS)[number], string>>;

export interface BedrockAccount {
	id: string;
	/** The user's own name for it, else the AWS profile's. Personal: streamer-masked. */
	name: string;
	awsProfile: string;
	region?: string;
	awsFiles?: AwsFileEnv;
}

const CLAUDE_AGENT_ID = "builtin-claude";
export const BEDROCK_CLAUDE_AGENT_NAME = "Claude · Bedrock";

/** The entry an agent keeps for an account, so that a launch, a resume and an older dev3 all find it on the agent. */
export function accountProfile(account: BedrockAccount): BedrockProfile {
	const { name, awsProfile, region, awsFiles } = account;
	return { name, awsProfile, ...(region ? { region } : {}), ...(awsFiles ? { awsFiles } : {}) };
}

/** `agents` with a Claude that runs on Bedrock with this account; null when one is there already, or no Claude is known. */
export function withBedrockClaude(agents: readonly CodingAgent[], account: BedrockAccount, newId: string): CodingAgent[] | null {
	if (agents.some((agent) => agentAwsProvider(agent) === LLM_PROVIDER.BedrockClaude)) return null;
	const at = agents.findIndex(({ id }) => id === CLAUDE_AGENT_ID);
	const claude = DEFAULT_AGENTS.find(({ id }) => id === CLAUDE_AGENT_ID);
	if (at < 0 || !claude) return null;
	const { profiles, name } = withAwsProfile([], accountProfile(account));
	const added: CodingAgent = {
		...claude,
		id: newId,
		name: BEDROCK_CLAUDE_AGENT_NAME,
		isDefault: false,
		presetsFrom: CLAUDE_AGENT_ID,
		// The user's own path to Claude Code, which the shipped record does not have.
		baseCommand: agents[at].baseCommand,
		...(agents[at].agentFamily ? { agentFamily: agents[at].agentFamily } : {}),
		llmProvider: LLM_PROVIDER.BedrockClaude,
		providerConfig: { [LLM_PROVIDER.BedrockClaude]: { profiles, defaultProfile: name } },
	};
	// A wrapper command says nothing about its family, and the profile applies only to an agent known to be Claude.
	const known = agentAwsProvider(added) ? added : { ...added, agentFamily: "claude" as const };
	return [...agents.slice(0, at + 1), known, ...agents.slice(at + 1)];
}
