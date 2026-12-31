import type { AgentLaunchRequest, LaunchVariant, Project, Task } from "../shared/types";
import { findAgentConfig } from "../shared/agent-live-models";
import { offeredConfigurations } from "../shared/superseded-models";
import { ACTIVE_STATUSES, agentLaunchTimes, buildTaskDialogSubject, DEFAULT_PRIORITY, getTaskTitle } from "../shared/types";
import type { SpawnAgentResult } from "../shared/conversation-handoff-model";
import { createAgentRequest, getAgentRequestState, setAgentRequestLaunchChoice, setAgentLaunchDialog, addCaller, newLaunchCallers, runWithLaunchCallers, type LaunchCallers } from "./agent-requests";
import { launchRequesterFields, launchRequesterSummary } from "./cli-session-approval";
import { listAgentAccounts } from "./agent-accounts";
import { agentAccountKind, isAutoAccountId, isRoutableAccountKind } from "../shared/agent-accounts";
import { applyBinaryPathOverride, getAllAgents, getRendererAgents } from "./agents";
import { brokenCustomPath, customExecutableMessage, enforcedCustomBinaryPaths } from "./executable";
import { getTask } from "./data";
import { taskTerminalBackendIdentity } from "./task-terminal-backend";
import { noticeLaunchLimitPassed } from "./launch-limit-notice";
import { loadSettings } from "./settings";
import { getPushMessage } from "./rpc-handlers/shared-pure";
import { settingsConfigHandlers } from "./rpc-handlers/settings-config";
import { taskTerminalAlive, tmuxPtyHandlers } from "./rpc-handlers/tmux-pty";
import type { ApprovalReason } from "../shared/approval-reason";
import { dev3LaunchSuggestion, type SuggestionTarget } from "./dev3-launch-suggestion";
import { assertCanAddTerminalAgent, DEV3_JOIN_TAKEOVER_REFUSAL } from "./dev3-task-terminal";
import { assertTerminalAgent, DEV3_AGENT_ID, isDev3Variant } from "../shared/dev3-agent";

interface SpawnOptions {
	project: Project;
	task: Task;
	requester: Task | null;
	choice: Pick<LaunchVariant, "agentId" | "configId">;
	prompt?: string;
	handoff: boolean;
	/** tmux only: open the agent in this named window ("tab") of the task session instead of splitting the current one. */
	window?: string;
	/** With `handoff`: retell this agent pane's own conversation (`--from <handle>`, resolved to its pane). */
	handoffFrom?: { paneId: string; agent: string };
	/** The new agent becomes the task's main agent. */
	asMain?: boolean;
	/** With `handoff`: close the agent it came from once its current turn ends. */
	closeSource?: boolean;
	/** Why the requester asks (`--reason`), shown in the dialog. */
	reason?: ApprovalReason;
}

/** IDs only: presets may carry credentials in envVars, and this output lands in agent transcripts. */
export async function listCliAgents() {
	const { pxpipeProxyEnabled } = await loadSettings();
	return (await getRendererAgents()).map((agent) => ({
		id: agent.id,
		name: agent.name,
		configurations: offeredConfigurations(agent, { pxpipeProxyEnabled }).map(({ id, name, model, effort }) => ({ id, name, model, effort })),
	}));
}

type SpawnOutcome = { approved: false; stale?: boolean } | { approved: true; spawn: SpawnAgentResult };
const pendingSpawns = new Map<string, { signature: string; result: Promise<SpawnOutcome>; callers: LaunchCallers }>();

/** Check a launch variant, account included, against the installed agents; fills in the default agent and config. */
export async function validateLaunchVariant(choice: LaunchVariant): Promise<LaunchVariant> {
	const settings = await loadSettings();
	const all = await getAllAgents();
	const id = choice.agentId ?? settings.defaultAgentId;
	const agent = all.find((a) => a.id === id);
	if (!agent) throw new Error(`Unknown agent "${id}" — see dev3 agent list.`);
	const globalConfigId = !choice.agentId && agent.configurations.some((c) => c.id === settings.defaultConfigId) ? settings.defaultConfigId : undefined;
	const configId = choice.configId ?? globalConfigId ?? agent.defaultConfigId ?? agent.configurations[0]?.id ?? null;
	if (configId && !findAgentConfig(agent, configId)) throw new Error(`Unknown config "${configId}" for agent "${id}".`);
	// A dev3 account is checked as the launch starts (`routeDev3Launch`).
	if (choice.accountId !== undefined && id !== DEV3_AGENT_ID) {
		const config = findAgentConfig(agent, configId);
		const agentWithPath = applyBinaryPathOverride(agent, settings.agentBinaryPaths, enforcedCustomBinaryPaths(settings));
		const family = agentAccountKind(config?.baseCommandOverride || agentWithPath.baseCommand, agentWithPath.agentFamily);
		if (!family) throw new Error(`Agent "${id}" does not support managed accounts.`);
		if (isAutoAccountId(choice.accountId)) {
			if (!isRoutableAccountKind(family)) throw new Error(`Auto account balancing is not available for "${id}".`);
		} else if (choice.accountId !== null && !(await listAgentAccounts())[family].accounts.some((a) => a.id === choice.accountId)) {
			throw new Error(`Unknown ${family} account "${choice.accountId}".`);
		}
	}
	const availability = await settingsConfigHandlers.checkAgentAvailability();
	const check = availability.find((a) => a.agentId === id);
	if (!check?.installed) {
		const broken = check?.customPathError ? brokenCustomPath(id, enforcedCustomBinaryPaths(settings)) : null;
		if (broken) throw new Error(customExecutableMessage(agent.name, broken));
		throw new Error(`Agent "${id}" is not installed.${check?.installCommand ? ` Install it with: ${check.installCommand}` : ""}`);
	}
	return { ...choice, agentId: id, configId };
}

/**
 * A requesting agent's `--agent`/`--config` suggestion for a task launch dialog,
 * held to the same checks as a spawn. Never carries an account: that stays the
 * human's pick in the dialog.
 */
export async function validateLaunchSuggestion(choice: Pick<LaunchVariant, "agentId" | "configId">, target?: SuggestionTarget): Promise<LaunchVariant> {
	if (!choice.agentId) throw new Error("--config requires --agent (see dev3 agent list).");
	if (choice.agentId === DEV3_AGENT_ID) return dev3LaunchSuggestion(choice.configId, target);
	return validateLaunchVariant({ agentId: choice.agentId, configId: choice.configId });
}

async function assertRunning(task: Task): Promise<void> {
	assertCanAddTerminalAgent(task);
	// A dev3 task has no terminal until an agent joins it: the first one opens it.
	if (isDev3Variant(task)) {
		if (!task.worktreePath || task.hibernated || task.draft || task.preparing || task.shuttingDown || !ACTIVE_STATUSES.includes(task.status)) throw new Error("The target task must be running with a worktree — start or wake it first.");
		return;
	}
	if (!task.worktreePath || task.hibernated || task.draft || !ACTIVE_STATUSES.includes(task.status)) throw new Error("The target task must have a running terminal and worktree — start or wake it first.");
	// An active card can outlive its terminal (a machine restart); asking first would approve a split that cannot happen.
	if (!(await taskTerminalAlive(task))) throw new Error("The target task's terminal is not running — resume it first with `dev3 agent resume`.");
}

async function performSpawn(opts: SpawnOptions): Promise<SpawnOutcome> {
	const { project, task, requester, prompt, handoff, window, handoffFrom, asMain, closeSource } = opts;
	assertTerminalAgent(opts.choice.agentId);
	await assertRunning(task);
	if (isDev3Variant(task) && (handoff || window || handoffFrom || asMain || closeSource)) throw new Error(`${DEV3_JOIN_TAKEOVER_REFUSAL} Drop --handoff, --window, --from, --as-main and --close-source.`);
	if (window && taskTerminalBackendIdentity(task) === "native") throw new Error("--window needs a tmux task terminal: the native terminal backend has no tabs. Run without --window to split the current tab.");
	if ((handoffFrom || closeSource) && !handoff) throw new Error("--from and --close-source need --handoff.");
	if ((handoffFrom || asMain || closeSource) && taskTerminalBackendIdentity(task) === "native") throw new Error("--from, --as-main and --close-source need a tmux task terminal.");
	const takeover = { ...(handoffFrom ? { handoffFrom } : {}), ...(asMain ? { asMain } : {}), ...(closeSource ? { closeSource } : {}) };
	// Account overrides belong to the human approval response, never the caller.
	let choice = await validateLaunchVariant({ agentId: opts.choice.agentId, configId: opts.choice.configId });
	// The new pane starts on the task's AWS account; the dialog seeds from this.
	if (task.bedrockProfile !== undefined) choice = { ...choice, bedrockProfile: task.bedrockProfile };
	let limitPassed = false;
	if (requester) {
		const push = getPushMessage();
		if (!push) throw new Error("No app window is connected — cannot ask the user for approval");
		const launchTimes = agentLaunchTimes(await loadSettings());
		// Only pendingSpawns may join a retry; a task-start approval authorizes a different action.
		if (getAgentRequestState("launch", task.id).state === "pending") throw new Error("Another launch approval is pending for this task — answer it before adding an agent.");
		const subject = buildTaskDialogSubject(task, project);
		const { requestId, decision, autoApproveAt } = createAgentRequest("launch", task.id, project.id, {
			...launchTimes, dialog: { taskTitle: getTaskTitle(task), subject, requester: launchRequesterSummary(requester), ...(opts.reason ? { reason: opts.reason } : {}) },
		});
		setAgentRequestLaunchChoice(requestId, { variants: [choice] });
		const request: AgentLaunchRequest = {
			requestId, taskId: task.id, projectId: project.id, taskTitle: getTaskTitle(task), targetStatus: task.status,
			scratch: false, ...launchRequesterFields(requester),
			subject, defaultPriority: task.priority ?? DEFAULT_PRIORITY,
			canAddVariants: false, autoApproveAt, spawn: { choice, prompt, handoff, ...(window ? { window } : {}), ...takeover, ...(isDev3Variant(task) ? { joinsDev3: true as const } : {}) },
			...(opts.reason ? { reason: opts.reason } : {}),
		};
		setAgentLaunchDialog(request);
		push("agentLaunchRequested", request);
		const answer = await decision;
		if (!answer.approved) return { approved: false, ...(answer.stale ? { stale: true } : {}) };
		limitPassed = answer.limitPassed === true;
		if (answer.launch) {
			if (answer.launch.variants.length !== 1) throw new Error("Adding an agent requires exactly one agent choice.");
			choice = await validateLaunchVariant(answer.launch.variants[0]);
		}
	}
	const current = await getTask(project, task.id);
	await assertRunning(current);
	if (current.worktreePath !== task.worktreePath || current.lifecycleStartedAt !== task.lifecycleStartedAt) throw new Error("The target task's run changed while waiting — no agent was started.");
	const spawn = await tmuxPtyHandlers.spawnAgentInTask({
		taskId: task.id, projectId: project.id, ...choice, prompt, handoff, ...(requester ? { requestedByAgent: true } : {}), ...(window ? { window } : {}),
		...(handoffFrom ? { handoffFromPaneId: handoffFrom.paneId } : {}), ...(asMain ? { asMain } : {}), ...(closeSource ? { closeSource } : {}),
	});
	if (limitPassed) noticeLaunchLimitPassed(project, task, "started");
	return { approved: true, spawn };
}

/** Retries join the whole operation, not just approval: one answer opens one pane. */
export async function spawnCliAgent(opts: SpawnOptions): Promise<SpawnOutcome> {
	const signature = JSON.stringify({
		choice: opts.choice, prompt: opts.prompt, handoff: opts.handoff, window: opts.window, requester: opts.requester?.id,
		from: opts.handoffFrom?.paneId, asMain: opts.asMain, closeSource: opts.closeSource,
	});
	const existing = pendingSpawns.get(opts.task.id);
	if (existing) {
		if (existing.signature !== signature) throw new Error("Another agent spawn is pending for this task — wait for its answer first.");
		addCaller(existing.callers);
		return existing.result;
	}
	const callers = newLaunchCallers();
	const result = runWithLaunchCallers(callers, () => performSpawn(opts));
	pendingSpawns.set(opts.task.id, { signature, result, callers });
	try { return await result; } finally { pendingSpawns.delete(opts.task.id); }
}
