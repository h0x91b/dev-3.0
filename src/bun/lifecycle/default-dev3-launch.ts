import { ACTIVE_STATUSES, type Task } from "../../shared/types";
import { DEV3_AGENT_ID, DEV3_MODE_NEVER_ASK, parseDev3ConfigId } from "../../shared/dev3-agent";
import { isOwnHarnessEnabled } from "../harness-visibility";
import { loadSettingsSync } from "../settings";
import type { LifecycleEvent } from "./events";

/**
 * A start from To Do that names no agent runs the Settings default. When that default is dev3, the task becomes a dev3
 * variant in the very write that starts it (the only moment it may: `applyTaskUpdate`), so no terminal path ever
 * resolves an agent with no command. While Own harness is off nothing is adopted and the preparation refuses.
 */
export function adoptDefaultDev3Launch(task: Task, event: LifecycleEvent): { task: Task; event: LifecycleEvent } {
	if (event.type !== "moveRequested" || task.status !== "todo" || task.worktreePath || task.agentId || event.taskPatch?.agentId) return { task, event };
	const target = event.target.status;
	if (!target || !ACTIVE_STATUSES.includes(target) || !isOwnHarnessEnabled()) return { task, event };
	const settings = loadSettingsSync();
	if (settings.defaultAgentId !== DEV3_AGENT_ID) return { task, event };
	const configId = parseDev3ConfigId(settings.defaultConfigId) ? settings.defaultConfigId : DEV3_MODE_NEVER_ASK;
	const patch = { agentId: DEV3_AGENT_ID, configId };
	return {
		task: { ...task, ...patch },
		event: {
			...event,
			taskPatch: { ...event.taskPatch, ...patch },
			...(event.preparation ? { preparation: { ...event.preparation, launch: { ...event.preparation.launch, ...patch } } } : {}),
		},
	};
}
