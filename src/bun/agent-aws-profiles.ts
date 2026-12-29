import type { BedrockProfile, CodingAgent, LlmProvider } from "../shared/types";
import { AWS_FILE_ENV_KEYS, bedrockProfileEnv } from "../shared/aws-profiles";
import { agentAwsProvider, agentBedrockProfiles, withAwsProfile } from "../shared/llm-provider";
import { DEV3_AGENT } from "../shared/dev3-agent";
import { getAllAgents, saveAllAgents, updateStoredAgent } from "./agents";
import { OWN_AGENT_FULL_NAME } from "../shared/own-agent-name";

export interface AgentAwsProfiles {
	agentId: string;
	name: string;
	provider: LlmProvider;
	profiles: BedrockProfile[];
	defaultProfile: string | null;
}

function describe(agent: CodingAgent, provider: LlmProvider): AgentAwsProfiles {
	return {
		agentId: agent.id,
		name: agent.name,
		provider,
		profiles: agentBedrockProfiles(agent),
		defaultProfile: agent.providerConfig?.[provider]?.defaultProfile ?? null,
	};
}

function assertKeepsAwsProfiles(agentId: string | undefined): void {
	if (agentId === DEV3_AGENT.id) throw new Error(`${OWN_AGENT_FULL_NAME.en}, keeps no AWS profiles: it runs on its own accounts in Settings → Accounts.`);
}

/** Every agent on a Bedrock backend, or just `agentId`. */
export async function listAgentAwsProfiles(agentId?: string): Promise<AgentAwsProfiles[]> {
	assertKeepsAwsProfiles(agentId);
	const agents = await getAllAgents();
	if (agentId && !agents.some((a) => a.id === agentId)) throw new Error(`Unknown agent "${agentId}" — see dev3 agent list.`);
	return agents.flatMap((agent) => {
		if (agentId && agent.id !== agentId) return [];
		const provider = agentAwsProvider(agent);
		if (!provider) {
			if (agentId) throw new Error(`Agent "${agentId}" is not on an Amazon Bedrock backend — set its LLM provider in Settings → Agents first.`);
			return [];
		}
		return [describe(agent, provider)];
	});
}

function pickAwsFiles(files: unknown): BedrockProfile["awsFiles"] {
	const env = bedrockProfileEnv(files);
	const picked = Object.fromEntries(AWS_FILE_ENV_KEYS.flatMap((key) => (env[key] ? [[key, env[key]]] : [])));
	return Object.keys(picked).length > 0 ? picked : undefined;
}

/** Check a profile list a caller wants stored; returns the cleaned list. */
export function validateAwsProfiles(profiles: unknown, defaultProfile: unknown): { profiles: BedrockProfile[]; defaultProfile: string | undefined } {
	if (!Array.isArray(profiles)) throw new Error("profiles must be an array.");
	const seen = new Set<string>();
	const clean = profiles.map((raw, i): BedrockProfile => {
		const entry = raw as Partial<BedrockProfile> | null;
		const name = typeof entry?.name === "string" ? entry.name.trim() : "";
		const awsProfile = typeof entry?.awsProfile === "string" ? entry.awsProfile.trim() : "";
		const region = typeof entry?.region === "string" ? entry.region.trim() : "";
		if (!name || !awsProfile) throw new Error(`Profile #${i + 1} needs both a name and an AWS profile.`);
		if (seen.has(name)) throw new Error(`Profile name "${name}" is listed twice.`);
		seen.add(name);
		const awsFiles = pickAwsFiles(entry?.awsFiles);
		return { name, awsProfile, ...(region ? { region } : {}), ...(awsFiles ? { awsFiles } : {}) };
	});
	if (defaultProfile !== undefined && defaultProfile !== null && typeof defaultProfile !== "string") throw new Error("defaultProfile must be a string.");
	const def = typeof defaultProfile === "string" && defaultProfile.trim() ? defaultProfile.trim() : undefined;
	if (def && !seen.has(def)) throw new Error(`Default profile "${def}" is not in the list.`);
	return { profiles: clean, defaultProfile: def };
}

/** Replace an agent's whole AWS profile list. `defaultProfile` undefined keeps the
 *  current default while still listed; null clears it. */
export async function setAgentAwsProfiles(agentId: string, profiles: unknown, defaultProfile: unknown): Promise<AgentAwsProfiles> {
	assertKeepsAwsProfiles(agentId);
	const valid = validateAwsProfiles(profiles, defaultProfile);
	const agents = await getAllAgents();
	const agent = agents.find((a) => a.id === agentId);
	if (!agent) throw new Error(`Unknown agent "${agentId}" — see dev3 agent list.`);
	const provider = agentAwsProvider(agent);
	if (!provider) throw new Error(`Agent "${agentId}" is not on an Amazon Bedrock backend — set its LLM provider in Settings → Agents first.`);
	const { defaultProfile: oldDefault, ...rest } = agent.providerConfig?.[provider] ?? {};
	// No default given: keep the current one while it is still listed. `null` clears it.
	if (defaultProfile === undefined && oldDefault && valid.profiles.some((p) => p.name === oldDefault)) valid.defaultProfile = oldDefault;
	// The files decide which account a profile name means. A caller that names none (the CLI cannot) keeps the stored ones.
	const stored = agentBedrockProfiles(agent);
	const kept = valid.profiles.map((entry): BedrockProfile => {
		const awsFiles = entry.awsFiles ?? stored.find(({ name, awsProfile }) => name === entry.name && awsProfile === entry.awsProfile)?.awsFiles;
		return awsFiles ? { ...entry, awsFiles } : entry;
	});
	const updated: CodingAgent = {
		...agent,
		providerConfig: {
			...agent.providerConfig,
			[provider]: { ...rest, profiles: kept, ...(valid.defaultProfile ? { defaultProfile: valid.defaultProfile } : {}) },
		},
	};
	await saveAllAgents(agents.map((a) => (a.id === agentId ? updated : a)));
	return describe(updated, provider);
}

/** Offer a profile from the user's AWS files on an agent. Returns the entry's name, which a launch picks it by; one already listed is kept. */
export async function addAgentAwsProfile(agentId: string, profile: BedrockProfile): Promise<string> {
	const [wanted] = validateAwsProfiles([profile], undefined).profiles;
	// Says why when the agent is unknown or not on Bedrock.
	await listAgentAwsProfiles(agentId);
	let added: string | undefined;
	await updateStoredAgent(agentId, (agent) => {
		const provider = agentAwsProvider(agent);
		if (!provider) return undefined;
		// The stored list, not the offered one: a row Settings holds half filled in stays.
		const listed = agent.providerConfig?.[provider]?.profiles ?? [];
		const { profiles, name } = withAwsProfile(listed, wanted);
		added = name;
		if (profiles === listed) return undefined;
		return { ...agent, providerConfig: { ...agent.providerConfig, [provider]: { ...agent.providerConfig?.[provider], profiles } } };
	});
	if (added === undefined) throw new Error(`Agent "${agentId}" changed while its AWS profile was saved.`);
	return added;
}
