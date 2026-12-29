import type { Project, Task } from "../shared/types";
import * as data from "./data";
import { isOwnHarnessEnabled, setOwnHarnessEnabled } from "./harness-visibility";
import { isDev3Variant } from "../shared/dev3-agent";
import { stopAllHarnessWorkers } from "./harness/runner";
import { OWN_AGENT_NAME } from "../shared/own-agent-name";

type Push = ((name: string, payload: unknown) => void) | null | undefined;

async function allProjects(): Promise<Project[]> {
	return [...await data.loadProjects(), ...await data.loadVirtualProjects()];
}

async function harnessTasks(includeChats = false): Promise<Task[]> {
	const found: Task[] = [];
	for (const project of await allProjects()) {
		for (const task of await data.loadTasksUnfiltered(project)) {
			if (isDev3Variant(task) || (includeChats && task.harnessChats?.length)) found.push(task);
		}
	}
	return found;
}

/** Every harness task on disk, whether the switch shows it or not; Settings quotes it while off. */
export async function countHarnessTasks(): Promise<number> {
	return (await harnessTasks()).length;
}

/** dev3 is in the renderer's agent list only while the switch is on: every open launch picker follows. */
async function pushLaunchAgents(push: Push): Promise<void> {
	push?.("agentsUpdated", await (await import("./agents")).getRendererAgents());
}

/**
 * Flip the Own harness switch and tell every open surface, reusing the board's own
 * events: going off removes each harness card before the push seam starts dropping
 * their ids, going on adds them back once it lets them through.
 */
export async function applyOwnHarnessSetting(enabled: boolean, push: Push): Promise<void> {
	if (enabled === isOwnHarnessEnabled()) return;
	const tasks = await harnessTasks(enabled);
	if (!enabled) {
		for (const task of tasks) push?.("taskRemoved", { projectId: task.projectId, taskId: task.id });
		setOwnHarnessEnabled(false);
		await pushLaunchAgents(push);
		// Off means nothing runs: the workers go, and with them every live turn and background command.
		await (await import("./rpc-handlers/harness-accounts")).closeAllHarnessSignIns();
		await stopAllHarnessWorkers(`${OWN_AGENT_NAME} was turned off`);
		const chats = await import("./rpc-handlers/harness-conversation");
		chats.stopHarnessCommands();
		chats.closeAwsSignIns();
		return;
	}
	setOwnHarnessEnabled(true);
	await pushLaunchAgents(push);
	for (const task of tasks) push?.("taskUpdated", { projectId: task.projectId, task });
	// Messages that arrived just before it went off waited on disk: they go out now. Lazy: the RPC layer is heavy.
	(await import("./rpc-handlers/harness-conversation")).drainAllHarnessInboxes(tasks);
}
