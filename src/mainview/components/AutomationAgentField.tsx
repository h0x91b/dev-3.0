import { useEffect, useState } from "react";
import { UNPICKED_ACCOUNT_ID } from "../../shared/agent-accounts";
import { findAgentConfig } from "../../shared/agent-live-models";
import { configNameWithGeo } from "../utils/bedrock-geo";
import { type AutomationAgentMode, automationAgentMode } from "../../shared/automation-choice";
import { dev3SwitchStart } from "../../shared/coordinator-launch";
import { DEV3_AGENT_ID, DEV3_MODE_ASK_CHANGES, onDefaultDev3Account, parseDev3ConfigId } from "../../shared/dev3-agent";
import type { AgentCheckResult, Automation, AutomationAgentChoice, AutomationLaunchCheck, CodingAgent, GlobalSettings, LaunchVariant } from "../../shared/types";
import { useAgents } from "../hooks/useAgents";
import { useLocale, useT } from "../i18n";
import { api } from "../rpc";
import { prettifyModel } from "../utils/agentPicker";
import { automationBlockReason } from "../utils/automationRuns";
import AgentConfigPicker from "./AgentConfigPicker";
import Select from "./Select";
import { OWN_AGENT_NAME } from "../../shared/own-agent-name";

export function automationChoiceOf(automation: Automation | null): AutomationAgentChoice {
	if (!automation) return { agentId: null, configId: null, defaultAgent: "launch" };
	const { agentId, configId, defaultAgent, launch, apiKeyAccountId, defaultAccountId } = automation;
	return { agentId, configId, defaultAgent, launch, apiKeyAccountId, defaultAccountId };
}

/** The account of a model nobody on the current account serves is still to be picked. */
export const automationChoiceReady = (choice: AutomationAgentChoice): boolean => choice.launch?.accountId !== UNPICKED_ACCOUNT_ID;

function launchName(agents: readonly CodingAgent[], { agentId, configId }: Pick<AutomationLaunchCheck, "agentId" | "configId">, t: ReturnType<typeof useT>): string {
	const agent = agents.find((each) => each.id === agentId);
	if (agentId === DEV3_AGENT_ID) {
		const dev3 = parseDev3ConfigId(configId);
		return [agent?.name ?? OWN_AGENT_NAME, dev3?.model && prettifyModel(dev3.model.id.replace(/(\d)-(\d{1,2})(?!\d)/, "$1.$2")), t(dev3?.mode === DEV3_MODE_ASK_CHANGES ? "harness.permissionsAsk" : "harness.permissionsBypass")].filter(Boolean).join(" · ");
	}
	const config = agent && configId ? findAgentConfig(agent, configId) : undefined;
	return [agent?.name ?? agentId, config && configNameWithGeo(config)].filter(Boolean).join(" · ");
}

/** What a run of `choice` would start on now, before any consent to an API key; kept current with the accounts, null until read. */
function useLaunchCheck(choice: AutomationAgentChoice, projectId: string): AutomationLaunchCheck | null {
	const key = JSON.stringify({ ...choice, apiKeyAccountId: undefined });
	const [answer, setAnswer] = useState<{ key: string; check: AutomationLaunchCheck } | null>(null);
	useEffect(() => {
		let latest = 0;
		const load = () => {
			const asked = ++latest;
			Promise.resolve()
				.then(() => api.request.checkAutomationLaunch({ choice: JSON.parse(key) as AutomationAgentChoice, projectId }))
				.then((check) => { if (asked === latest && check) setAnswer({ key, check }); }, () => {});
		};
		load();
		window.addEventListener("rpc:harnessAccountsChanged", load);
		return () => {
			latest = -1;
			window.removeEventListener("rpc:harnessAccountsChanged", load);
		};
	}, [key, projectId]);
	return answer?.key === key ? answer.check : null;
}

interface AutomationAgentFieldProps {
	/** As it was saved: only an automation that has the terminal default is offered it. */
	saved: AutomationAgentChoice;
	choice: AutomationAgentChoice;
	onChange: (update: (choice: AutomationAgentChoice) => AutomationAgentChoice) => void;
	projectId: string;
	labelClass: string;
}

/** Who runs an automation: the user's default agent, or a pick with the launch dialog's own fields. */
export default function AutomationAgentField({ saved, choice, onChange, projectId, labelClass }: AutomationAgentFieldProps) {
	const t = useT();
	const [locale] = useLocale();
	const agents = useAgents();
	const [availability, setAvailability] = useState<AgentCheckResult[]>([]);
	const [settings, setSettings] = useState<GlobalSettings | null>(null);
	const start = settings ? dev3SwitchStart(settings, { coordinator: false }) : undefined;
	const check = useLaunchCheck(choice, projectId);
	const mode = automationAgentMode(choice);

	useEffect(() => {
		api.request.checkAgentAvailability().then(setAvailability).catch(() => {});
		Promise.resolve().then(() => api.request.getGlobalSettings()).then((loaded) => setSettings(loaded ?? null), () => {});
	}, []);

	/** Each field of the picker reports on its own, some in one tick, so every change builds on the newest choice. */
	const patchLaunch = (patch: Partial<LaunchVariant>) => onChange((current) => {
		if (!current.agentId) return current;
		const base = current.launch?.agentId === current.agentId ? current.launch : {};
		const launch = { ...base, agentId: current.agentId, configId: current.configId, ...patch };
		return { ...current, agentId: launch.agentId, configId: launch.configId, launch };
	});

	function changeMode(next: AutomationAgentMode) {
		if (next === mode) return;
		if (next === "terminal-default") return onChange(() => ({ agentId: null, configId: null }));
		if (next === "default") return onChange(() => ({ agentId: null, configId: null, defaultAgent: "launch" }));
		const agent = agents.find((each) => each.id === check?.agentId) ?? agents[0];
		if (!agent) return;
		const configId = agent.id === check?.agentId && check.configId ? check.configId : agent.defaultConfigId ?? agent.configurations[0]?.id ?? null;
		const picked = { agentId: agent.id, configId };
		const launch = start ? onDefaultDev3Account(picked, start) : picked;
		onChange(() => ({ agentId: agent.id, configId: launch.configId, launch }));
	}

	const launch = choice.launch?.agentId === choice.agentId ? choice.launch : undefined;
	const { block } = check ?? {};
	const keyAllowed = (accountId: string) => choice.apiKeyAccountId === accountId;
	const keyAccount = check && block?.reason === "payment" ? check.accountId : null;
	// The picker's own Account field says what is wrong with a picked account; it knows nothing of limits or a switched-off dev3.
	const shownBlock = block && block.reason !== "payment" && (mode !== "pick" || block.reason === "limit" || block.reason === "dev3-off") ? block : null;

	return (
		<div className="space-y-2">
			<div>
				<label htmlFor="automation-agent" className={labelClass}>{t("launch.agent")}</label>
				<Select
					id="automation-agent"
					value={mode}
					options={[
						{ value: "default", label: t("automations.agentDefault") },
						...(automationAgentMode(saved) === "terminal-default" ? [{ value: "terminal-default", label: t("automations.agentTerminalDefault") }] : []),
						{ value: "pick", label: t("automations.agentPick") },
					]}
					onChange={(value) => changeMode(value as AutomationAgentMode)}
				/>
			</div>
			{mode === "pick" ? (
				<AgentConfigPicker
					idPrefix="automation"
					agents={agents}
					agentId={choice.agentId}
					configId={choice.configId}
					agentAvailability={availability}
					onChange={(next) => patchLaunch(next.agentId === choice.agentId ? next : { bedrockProfile: undefined, harnessThinkingLevel: undefined, ...next })}
					accountId={launch?.accountId}
					onAccountChange={(accountId) => patchLaunch({ accountId })}
					bedrockProfile={launch?.bedrockProfile}
					onBedrockProfileChange={(bedrockProfile) => patchLaunch({ bedrockProfile })}
					thinkingLevel={launch?.harnessThinkingLevel}
					onThinkingLevelChange={(harnessThinkingLevel) => patchLaunch({ harnessThinkingLevel })}
					projectId={projectId}
					pxpipeProxyEnabled={settings?.pxpipeProxyEnabled === true}
					dev3Start={start}
				/>
			) : (
				<p className="text-xs text-fg-3 text-pretty" data-testid="automation-agent-now">
					{check && t("automations.agentNow", { agent: launchName(agents, check, t) })}
					{mode === "terminal-default" && ` ${t("automations.agentTerminalNote")}`}
				</p>
			)}
			{shownBlock && (
				<p role="status" className="text-xs text-warning-strong text-pretty" data-testid="automation-agent-blocked">
					{t("automations.blockedNow", { reason: automationBlockReason(shownBlock, t, locale) })}
				</p>
			)}
			{keyAccount && (
				<div>
					<label className="flex items-start gap-2 text-sm text-fg cursor-pointer">
						<input
							type="checkbox"
							className="mt-0.5 accent-accent"
							checked={keyAllowed(keyAccount)}
							aria-describedby={keyAllowed(keyAccount) ? undefined : "automation-api-key-hint"}
							onChange={(event) => {
								const allowed = event.target.checked;
								onChange((current) => ({ ...current, apiKeyAccountId: allowed ? keyAccount : undefined }));
							}}
						/>
						<span>{t("automations.apiKeyAllow")}</span>
					</label>
					{!keyAllowed(keyAccount) && <p id="automation-api-key-hint" className="ms-6 mt-1 text-xs text-warning-strong text-pretty">{t("automations.apiKeyHint")}</p>}
				</div>
			)}
		</div>
	);
}
