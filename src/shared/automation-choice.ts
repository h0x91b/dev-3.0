import type { AutomationAgentChoice, AutomationBlock } from "./types/automations";
import type { LaunchVariant } from "./types";
import { type LaunchDefaultSettings, launchDefault } from "./dev3-agent";
import { OWN_AGENT_NAME } from "./own-agent-name";

/** `terminal-default`: saved before dev3 Agent could run an automation, and kept on the agent it always had. */
export type AutomationAgentMode = "pick" | "default" | "terminal-default";

export function automationAgentMode(choice: AutomationAgentChoice): AutomationAgentMode {
	if (choice.agentId) return "pick";
	return choice.defaultAgent === "launch" ? "default" : "terminal-default";
}

/** What a run would start on now, with nothing checked yet. */
export function automationVariant(choice: AutomationAgentChoice, settings: LaunchDefaultSettings, ownHarnessOn: boolean): LaunchVariant & { agentId: string } {
	const { agentId, configId, launch } = choice;
	if (agentId) return { ...(launch?.agentId === agentId ? launch : {}), agentId, configId };
	return launchDefault(settings, ownHarnessOn && automationAgentMode(choice) === "default");
}

/** In English, for the CLI, the log and a toast's fallback; the app says it in the user's language. */
export function automationBlockText(block: AutomationBlock): string {
	switch (block.reason) {
		case "dev3-off": return `${OWN_AGENT_NAME} is off. Turn it on in Settings or pick another agent for this automation.`;
		case "no-account": return "No dev3 account is signed in.";
		case "account-removed": return "The dev3 account this automation ran on was removed. Edit the automation to choose another one.";
		case "signed-out": return "Its dev3 account is signed out.";
		case "no-model": return "Its dev3 account does not offer the chosen model.";
		case "limit": return `Its dev3 account is at its usage limit${block.until ? ` until ${new Date(block.until).toISOString().slice(0, 16).replace("T", " ")}Z` : ""}.`;
		case "payment": return "An API key would pay for this run, and nobody allowed that for this automation.";
		case "auto": return block.detail ?? "Auto found no dev3 account for this run.";
		case "earlier-waits": return `An earlier run still waits for the user (task #${block.taskSeq ?? "?"}).`;
	}
}
