import { useEffect } from "react";
import { DEV3_AGENT_ID, launchDefault, withoutDev3Agent } from "../../../shared/dev3-agent";
import type { AgentConfiguration, AgentFamily, BedrockGeo, BedrockProfile, CodingAgent, GlobalSettings, LlmProvider, ProviderConfig, ProviderSettings } from "../../../shared/types";
import { ownHarnessOn } from "../../../shared/own-harness";
import { coordinatorFallbackName, coordinatorStartDefault } from "../../../shared/coordinator-launch";
import { agentAwsProvider, withAwsProfile } from "../../../shared/llm-provider";
import { randomUUID } from "../../uuid";
import AgentConfigPicker from "../AgentConfigPicker";
import { toast } from "../../toast";
import type { TFunction } from "../../i18n";
import { COORDINATOR_BLOCK_KEYS, useCoordinatorDev3Block } from "../../hooks/useCoordinatorDev3Block";
import AgentList from "./AgentList";
import CommandPreview from "./CommandPreview";
import SettingsEntry from "./SettingsEntry";
import SettingsSection from "./SettingsSection";
import type { AgentAvailability } from "./useAgentAvailability";
import { buildCommandPreview } from "./utils";

interface AgentSettingsSectionProps {
	t: TFunction;
	agents: CodingAgent[];
	globalSettings: GlobalSettings;
	availability: AgentAvailability;
	onAgentsChange: (updated: CodingAgent[]) => void | Promise<void>;
	onDefaultAgentChange: (agentId: string) => void;
	onDefaultConfigChange: (configId: string) => void;
	/** The dev3 account new launches start on: `"auto"` or an account id. */
	onDefaultAccountChange: (accountId: string, pays: { provider: string; key: boolean } | null) => void;
	onCoordinatorDefaultChange: (agentId: string, configId: string | null) => void;
	onCoordinatorAccountChange: (accountId: string) => void;
	/** Opens the page of one agent, dev3 Agent's included. */
	onOpenAgent: (agentId: string) => void;
}

/** Settings → Agents: every agent in one list, then which of them starts. Each agent's own settings are on its page. */
export default function AgentSettingsSection({
	t,
	agents: launchAgents,
	globalSettings,
	availability,
	onAgentsChange,
	onDefaultAgentChange,
	onDefaultConfigChange,
	onDefaultAccountChange,
	onCoordinatorDefaultChange,
	onCoordinatorAccountChange,
	onOpenAgent,
}: AgentSettingsSectionProps) {
	// dev3 may be the default or coordinator agent, but it is never stored among the terminal agents.
	const agents = withoutDev3Agent(launchAgents);
	const { reload } = availability;
	useEffect(reload, [reload]);

	const dev3On = ownHarnessOn(globalSettings);
	const shownDefault = launchDefault(globalSettings, dev3On);
	const selectedDefaultAgent = launchAgents.find((agent) => agent.id === shownDefault.agentId);
	// dev3 has no command line to preview.
	const defaultAgentConfigs = selectedDefaultAgent?.id === DEV3_AGENT_ID ? [] : selectedDefaultAgent?.configurations || [];
	// While Own harness is off a dev3 default counts as unset: say which agent launches instead.
	const dev3DefaultParked = globalSettings.defaultLaunchAgentId === DEV3_AGENT_ID && shownDefault.agentId !== DEV3_AGENT_ID;
	const coordinatorDefault = coordinatorStartDefault(launchAgents, globalSettings, dev3On);
	// The picker keeps showing the choice; the note under it says why another agent starts for now.
	const coordinatorBlock = useCoordinatorDev3Block(coordinatorDefault?.agentId === DEV3_AGENT_ID ? coordinatorDefault.configId : null, coordinatorDefault?.accountId ?? undefined);
	const coordinatorFallback = coordinatorFallbackName(agents, globalSettings);
	const dev3CoordinatorParked = !dev3On && globalSettings.coordinatorLaunchAgentId === DEV3_AGENT_ID;

	function persistAgents(updated: CodingAgent[]) {
		// Persistence is immediate (§8) — a rejected write used to vanish silently.
		Promise.resolve(onAgentsChange(updated)).catch(() =>
			toast.error(t("settings.agentsSaveFailed"), { source: "settings" }),
		);
	}

	/** The AWS profile a Bedrock agent starts on is the agent's own default, wherever that agent is picked here. */
	function defaultAwsProfile(agentId: string | null | undefined) {
		const agent = agents.find((item) => item.id === agentId);
		const provider = agentAwsProvider(agent);
		if (!agent || !provider) return {};
		const settings = agent.providerConfig?.[provider];
		const patch = (next: Pick<ProviderSettings, "profiles" | "defaultProfile" | "geo">) =>
			persistAgents(agents.map((item) => (item.id === agent.id ? { ...item, providerConfig: { ...item.providerConfig, [provider]: { ...settings, ...next } } } : item)));
		return {
			bedrockProfile: settings?.defaultProfile ?? null,
			onBedrockProfileChange: (name: string | null | undefined) => patch({ defaultProfile: name ?? undefined }),
			onFoundAwsProfile: (found: BedrockProfile) => {
				const { profiles, name } = withAwsProfile(settings?.profiles ?? [], found);
				patch({ profiles, defaultProfile: name });
			},
			onBedrockGeoChange: (geo: BedrockGeo) => patch({ geo }),
		};
	}

	function addAgent() {
		const agentId = randomUUID();
		const configId = randomUUID();
		persistAgents([...agents, { id: agentId, name: "New Agent", baseCommand: "", configurations: [{ id: configId, name: "Default" }], defaultConfigId: configId }]);
		onOpenAgent(agentId);
	}

	return (
		<>
			<SettingsSection prominent title={t("settings.allAgents")} helpTopicId="settings.agents">
				<SettingsEntry anchor="agents-editor">
					<AgentList t={t} agents={agents} dev3On={dev3On} availability={availability} onOpenAgent={onOpenAgent} onAddAgent={addAgent} />
				</SettingsEntry>
			</SettingsSection>
			<SettingsSection prominent title={t("settings.whichAgentStarts")}>
			<SettingsEntry anchor="default-agent">
			<div>
				<p className="block text-fg text-sm font-semibold mb-2">
					{t("settings.defaultAgent")}
				</p>
				<p className="text-fg-3 text-sm mb-3">
					{t("settings.defaultAgentDesc")}
				</p>
				<AgentConfigPicker
					idPrefix="default-agent"
					agents={launchAgents}
					agentId={shownDefault.agentId}
					configId={shownDefault.configId}
					onDefaultAccountChange={onDefaultAccountChange}
					{...defaultAwsProfile(shownDefault.agentId)}
					agentAvailability={availability.results}
					pxpipeProxyEnabled={globalSettings.pxpipeProxyEnabled ?? false}
					onChange={(next) => {
						if (next.agentId && next.agentId !== shownDefault.agentId) {
							// Switching provider also resets the config to that agent's
							// default — the same value the picker just computed, so a
							// single persist keeps agent + config consistent.
							onDefaultAgentChange(next.agentId);
						} else if (next.configId) {
							onDefaultConfigChange(next.configId);
						}
					}}
				/>
				{dev3DefaultParked && (
					<p className="text-fg-3 text-xs mt-2" data-testid="default-agent-dev3-off">
						{t("settings.defaultAgentDev3Off", { agent: selectedDefaultAgent?.name ?? shownDefault.agentId })}
					</p>
				)}

{defaultAgentConfigs.length > 0 ? (() => {
				const selectedConfig =
					defaultAgentConfigs.find(
						(config) => config.id === shownDefault.configId,
					) ?? defaultAgentConfigs[0];
				if (!selectedConfig) return null;
				return (
					<div className="mt-4">
						<ConfigPreviewCard
							config={selectedConfig}
							agentBaseCommand={selectedDefaultAgent?.baseCommand ?? ""}
							agentFamily={selectedDefaultAgent?.agentFamily}
							t={t}
							llmProvider={selectedDefaultAgent?.llmProvider}
							providerConfig={selectedDefaultAgent?.providerConfig}
							opencodeProtocol={selectedDefaultAgent?.opencodeProtocol}
						/>
					</div>
				);
			})() : null}
			</div>

			</SettingsEntry>
			<SettingsEntry anchor="coordinator-agent">
			<div>
				<p className="block text-fg text-sm font-semibold mb-2">
					{t("settings.coordinatorAgent")}
				</p>
				<p className="text-fg-3 text-sm mb-3">
					{t("settings.coordinatorAgentDesc")}
				</p>
				<AgentConfigPicker
					idPrefix="coordinator-agent"
					agents={launchAgents}
					agentId={coordinatorDefault?.agentId ?? null}
					configId={coordinatorDefault?.configId ?? null}
					accountId={coordinatorDefault?.accountId}
					onDefaultAccountChange={onCoordinatorAccountChange}
					{...defaultAwsProfile(coordinatorDefault?.agentId)}
					agentAvailability={availability.results}
					pxpipeProxyEnabled={globalSettings.pxpipeProxyEnabled ?? false}
					onChange={(next) => {
						if (next.agentId) onCoordinatorDefaultChange(next.agentId, next.configId);
					}}
				/>
				{dev3CoordinatorParked && (
					<p className="text-fg-3 text-xs mt-2" data-testid="coordinator-agent-dev3-off">
						{t("settings.coordinatorAgentDev3Off", { agent: coordinatorFallback })}
					</p>
				)}
				{coordinatorBlock && (
					<p className="text-warning-strong text-xs mt-2" role="status" data-testid="coordinator-agent-dev3-blocked">
						{t(COORDINATOR_BLOCK_KEYS[coordinatorBlock], { agent: coordinatorFallback })}
					</p>
				)}
			</div>
			</SettingsEntry>
			</SettingsSection>
		</>
	);
}

function ConfigPreviewCard({
	config,
	agentBaseCommand,
	agentFamily,
	t,
	llmProvider,
	providerConfig,
	opencodeProtocol,
}: {
	config: AgentConfiguration;
	agentBaseCommand: string;
	agentFamily?: AgentFamily;
	t: TFunction;
	llmProvider?: LlmProvider;
	providerConfig?: ProviderConfig;
	opencodeProtocol?: CodingAgent["opencodeProtocol"];
}) {
	const { command, envLine } = buildCommandPreview(agentBaseCommand, config, llmProvider, providerConfig, agentFamily, undefined, opencodeProtocol);

	return (
		<details>
			<summary className="text-fg-3 text-xs cursor-pointer hover:text-fg transition-colors select-none">
				{t("settings.showLaunchCommand")}
			</summary>
			<div className="mt-2">
				<CommandPreview command={command} envLine={envLine} />
			</div>
		</details>
	);
}
