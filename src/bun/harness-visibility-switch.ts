import type { Project, Task } from "../shared/types";
import * as data from "./data";
import { isOwnHarnessEnabled, setOwnHarnessEnabled } from "./harness-visibility";
import { isDev3Variant } from "../shared/dev3-agent";
import { stopAllHarnessWorkers } from "./harness/runner";

type Push = ((name: string, payload: unknown) => void) | null | undefined;

async function allProjects(): Promise<Project[]> {
	return [...await data.loadProjects(), ...await data.loadVirtualProjects()];
}

async function harnessTasks(): Promise<Task[]> {
	const found: Task[] = [];
	for (const project of await allProjects()) {
		for (const task of await data.loadTasksUnfiltered(project)) {
			if (isDev3Variant(task)) found.push(task);
		}
	}
	return found;
}

/** Every harness task on disk, whether the switch shows it or not; Settings quotes it while off. */
export async function countHarnessTasks(): Promise<number> {
	return (await harnessTasks()).length;
}

/**
 * Flip the Own harness switch and tell every open surface, reusing the board's own
 * events: going off removes each harness card before the push seam starts dropping
 * their ids, going on adds them back once it lets them through.
 */
export async function applyOwnHarnessSetting(enabled: boolean, push: Push): Promise<void> {
	if (enabled === isOwnHarnessEnabled()) return;
	const tasks = await harnessTasks();
	if (!enabled) {
		for (const task of tasks) push?.("taskRemoved", { projectId: task.projectId, taskId: task.id });
		setOwnHarnessEnabled(false);
		// Off means nothing runs: the workers go, and with them every live turn.
		await (await import("./rpc-handlers/harness-accounts")).closeAllHarnessSignIns();
		await stopAllHarnessWorkers("the own harness was turned off");
		return;
	}
	setOwnHarnessEnabled(true);
	for (const task of tasks) push?.("taskUpdated", { projectId: task.projectId, task });
	// Messages that arrived just before it went off waited on disk: they go out now. Lazy: the RPC layer is heavy.
	(await import("./rpc-handlers/harness-conversation")).drainAllHarnessInboxes(tasks);
}
