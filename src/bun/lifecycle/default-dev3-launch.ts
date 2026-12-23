import { ACTIVE_STATUSES, isCoordinatorTask, type Task } from "../../shared/types";
import { coordinatorDev3Config } from "../../shared/coordinator-launch";
import { isAutoAccountId } from "../../shared/agent-accounts";
import { DEV3_AGENT_ID, isDev3Variant, launchDefault } from "../../shared/dev3-agent";
import { isOwnHarnessEnabled } from "../harness-visibility";
import { createLogger } from "../logger";
import { loadSettingsSync } from "../settings";
import type { LifecycleEvent, LifecycleTaskPatch } from "./events";

const log = createLogger("dev3-launch");

type Adopted = { task: Task; event: LifecycleEvent };

/** A start from To Do: the one write in which a task may still become, or be fixed as, a dev3 variant. */
function startsFromTodo(task: Task, event: LifecycleEvent): event is Extract<LifecycleEvent, { type: "moveRequested" }> {
	if (event.type !== "moveRequested" || task.status !== "todo" || task.worktreePath) return false;
	const target = event.target.status;
	return !!target && ACTIVE_STATUSES.includes(target);
}

function withPatch({ task, event }: Adopted, patch: LifecycleTaskPatch): Adopted {
	if (event.type !== "moveRequested") return { task, event };
	const launchPatch = { ...(patch.agentId !== undefined ? { agentId: patch.agentId } : {}), ...(patch.configId !== undefined ? { configId: patch.configId } : {}) };
	return {
		task: { ...task, ...patch },
		event: {
			...event,
			taskPatch: { ...event.taskPatch, ...patch },
			...(event.preparation ? { preparation: { ...event.preparation, launch: { ...event.preparation.launch, ...launchPatch } } } : {}),
		},
	};
}

/**
 * A start from To Do that names no agent runs the Settings default. When that default is dev3, the task becomes a dev3
 * variant in the very write that starts it (the only moment it may: `applyTaskUpdate`), so no terminal path ever
 * resolves an agent with no command. While Own harness is off the dev3 default counts as unset: the terminal default runs.
 */
export function adoptDefaultDev3Launch(task: Task, event: LifecycleEvent): Adopted {
	if (!startsFromTodo(task, event)) return { task, event };
	const agentId = event.taskPatch?.agentId ?? task.agentId;
	if (agentId) {
		if (agentId !== DEV3_AGENT_ID || !isCoordinatorTask(task)) return { task, event };
		const picked = event.taskPatch?.configId ?? (isDev3Variant(task) ? task.configId : null);
		return withPatch({ task, event }, { configId: coordinatorDev3Config(picked, task.foreignCode) });
	}
	// An automation's "default" is the terminal default: it predates dev3 and runs unattended.
	if (event.preparation?.launch.label === "automation") return { task, event };
	const launch = launchDefault(loadSettingsSync(), isOwnHarnessEnabled());
	if (launch.agentId !== DEV3_AGENT_ID) return { task, event };
	if (isCoordinatorTask(task)) launch.configId = coordinatorDev3Config(event.taskPatch?.configId, task.foreignCode, launch.configId);
	return withPatch({ task, event }, launch);
}

/**
 * Fixes a starting dev3 variant's account in the same write: the one picked, else the default right now. Unstamped, it
 * would follow every later change of the default, a silent account switch mid-task (review-2582 B1).
 */
export async function stampDev3LaunchAccount(
	adopted: Adopted,
	resolve: (pickedId: string | null | undefined) => Promise<{ id: string; label: string | null } | null>,
): Promise<Adopted> {
	const { task, event } = adopted;
	if (!startsFromTodo(task, event)) return adopted;
	// The launch names its agent and account in the patch; the record still holds the To Do values.
	const starting = { ...task, ...event.taskPatch };
	if (!isDev3Variant(starting)) return adopted;
	const picked = typeof starting.accountId === "string" ? starting.accountId : null;
	const account = await resolve(picked);
	if (!account) return adopted;
	return withPatch(adopted, { accountId: account.id, accountLabel: account.label });
}

/** A start that skipped the launch dialogs' own check still holds "auto": it is settled here, or the start is refused. */
async function settleDev3Auto(adopted: Adopted): Promise<Adopted> {
	const { task, event } = adopted;
	if (!startsFromTodo(task, event)) return adopted;
	const { agentId, configId, accountId, harnessThinkingLevel } = { ...task, ...event.taskPatch };
	if (!isDev3Variant({ agentId }) || !isAutoAccountId(accountId)) return adopted;
	const { routeDev3Launch } = await import("../dev3-launch-accounts");
	const { variants: [routed] } = await routeDev3Launch([{ agentId, configId, accountId }], { harnessThinkingLevel });
	return withPatch(adopted, { accountId: routed.accountId, accountPick: routed.accountPick });
}

export async function adoptDev3Launch(task: Task, event: LifecycleEvent): Promise<Adopted> {
	const adopted = await settleDev3Auto(adoptDefaultDev3Launch(task, event));
	const patchAgent = adopted.event.type === "moveRequested" ? adopted.event.taskPatch?.agentId : undefined;
	if (!isDev3Variant({ agentId: patchAgent ?? adopted.task.agentId })) return adopted;
	const { dev3LaunchAccount } = await import("../rpc-handlers/harness-conversation");
	try {
		return await stampDev3LaunchAccount(adopted, dev3LaunchAccount);
	} catch (error) {
		// The registry fails closed when unreadable. The start still goes ahead; the first turn stamps it or says why not.
		log.warn("Could not fix a starting dev3 variant's account", { taskId: task.id.slice(0, 8), error: String(error) });
		return adopted;
	}
}
