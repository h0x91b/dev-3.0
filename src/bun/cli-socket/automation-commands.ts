import { addAutomation, deleteAutomation, loadAutomations, updateAutomation } from "../automations-data";
import { currentDefaultAccount } from "../automation-launch";
import { refreshAutomationOutcomes } from "../automation-outcomes";
import * as data from "../data";
import { dev3Start } from "../../shared/coordinator-launch";
import { DEV3_AGENT_ID, onDefaultDev3Account } from "../../shared/dev3-agent";
import type { AutomationDraft } from "../../shared/types";
import { loadSettingsSync } from "../settings";
import { getPushMessage } from "../rpc-handlers";
import type { Handler } from "./shared";
import { findByIdPrefix } from "./task-resolution";

/** `--agent default` is the user's real default agent. A caller here may be an agent, so it never brings a consent to spend an API key. */
function agentDraft(agentId: string | undefined, configId: string | undefined): Pick<AutomationDraft, "agentId" | "configId" | "defaultAgent" | "defaultAccountId" | "launch"> {
	if (!agentId || agentId === "default") return { agentId: null, configId: null, defaultAgent: "launch", defaultAccountId: currentDefaultAccount() };
	if (agentId !== DEV3_AGENT_ID) return { agentId, configId: configId ?? null };
	const start = dev3Start(loadSettingsSync(), { coordinator: false });
	const named = { agentId, configId: configId ?? start.configId };
	const launch = onDefaultDev3Account(named, start);
	return launch === named ? named : { agentId, configId: launch.configId, launch };
}

export const automationHandlers: Record<string, Handler> = {

	"automations.list": async (params) => {
		const projectId = params.projectId as string;
		if (!projectId) throw new Error("projectId is required");
		const project = await data.getProject(projectId);
		await refreshAutomationOutcomes(project);
		return loadAutomations(project);
	},

	"automations.show": async (params) => {
		const projectId = params.projectId as string;
		const automationId = params.automationId as string;
		if (!projectId) throw new Error("projectId is required");
		if (!automationId) throw new Error("automationId is required");
		const project = await data.getProject(projectId);
		await refreshAutomationOutcomes(project);
		const automations = await loadAutomations(project);
		const automation = findByIdPrefix(automations, automationId, "automation");
		if (!automation) throw new Error(`Automation not found: ${automationId}`);
		return automation;
	},

	"automations.create": async (params) => {
		const projectId = params.projectId as string;
		if (!projectId) throw new Error("projectId is required");
		const project = await data.getProject(projectId);
		const automation = await addAutomation(project, {
			name: params.name as string,
			prompt: params.prompt as string,
			rrule: params.rrule as string,
			timezone: params.timezone as string,
			...agentDraft(params.agentId as string | undefined, params.configId as string | undefined),
			...(params.enabled !== undefined ? { enabled: Boolean(params.enabled) } : {}),
			...(params.catchUp !== undefined ? { catchUp: params.catchUp as "skip" | "runOnce" } : {}),
			...(params.selfCompletion !== undefined ? { selfCompletion: params.selfCompletion === true } : {}),
		});
		getPushMessage()?.("automationsUpdated", { projectId: project.id });
		return automation;
	},

	"automations.update": async (params) => {
		const projectId = params.projectId as string;
		const automationId = params.automationId as string;
		if (!projectId) throw new Error("projectId is required");
		if (!automationId) throw new Error("automationId is required");
		const project = await data.getProject(projectId);
		const automations = await loadAutomations(project);
		const automation = findByIdPrefix(automations, automationId, "automation");
		if (!automation) throw new Error(`Automation not found: ${automationId}`);
		const updates: Record<string, unknown> = {};
		for (const key of ["name", "prompt", "rrule", "timezone", "configId", "enabled", "catchUp", "selfCompletion"] as const) {
			if (params[key] !== undefined) updates[key] = params[key];
		}
		if (params.agentId !== undefined) Object.assign(updates, agentDraft(params.agentId as string, params.configId as string | undefined));
		const updated = await updateAutomation(project, automation.id, updates);
		getPushMessage()?.("automationsUpdated", { projectId: project.id });
		return updated;
	},

	"automations.delete": async (params) => {
		const projectId = params.projectId as string;
		const automationId = params.automationId as string;
		if (!projectId) throw new Error("projectId is required");
		if (!automationId) throw new Error("automationId is required");
		const project = await data.getProject(projectId);
		const automations = await loadAutomations(project);
		const automation = findByIdPrefix(automations, automationId, "automation");
		if (!automation) throw new Error(`Automation not found: ${automationId}`);
		await deleteAutomation(project, automation.id);
		getPushMessage()?.("automationsUpdated", { projectId: project.id });
		return { deleted: automation.id };
	},

	"automations.run": async (params) => {
		const projectId = params.projectId as string;
		const automationId = params.automationId as string;
		if (!projectId) throw new Error("projectId is required");
		if (!automationId) throw new Error("automationId is required");
		const project = await data.getProject(projectId);
		const automations = await loadAutomations(project);
		const automation = findByIdPrefix(automations, automationId, "automation");
		if (!automation) throw new Error(`Automation not found: ${automationId}`);
		// Lazy import: the scheduler pulls in the full task-creation pipeline
		// (worktree/PTY/Electrobun), which must not load at module-import time
		// for this file (unit tests import it with the pipeline mocked out).
		const { runAutomationNow } = await import("../automations-scheduler");
		return runAutomationNow(project, automation);
	},
};
