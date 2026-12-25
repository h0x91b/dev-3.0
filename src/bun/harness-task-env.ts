/**
 * What a dev3 task's own processes see, the setup script and the agent's bash alike: the env a terminal launch gives
 * its pane (dev3's defaults, the project's env, the task's identity, the artifact starter, its ports, `dev3` on PATH).
 */
import { homedir } from "node:os";
import type { Project, Task } from "../shared/types";
import { claudeUserDir } from "./harness/claude-files";
import { artifactsOff, ensureArtifactTemplateEnv } from "./artifact-template";
import { createLogger } from "./logger";
import { rootProjectFor } from "./ops-worktree";
import { allocatePorts, buildPortEnv } from "./port-pool";
import { envOfResolvedProject, resolveOperationalProjectConfig } from "./repo-config";
import { AGENT_ENV_DEFAULTS, buildAgentEnv, buildTaskLifecycleEnv } from "./rpc-handlers/shared-pure";

const log = createLogger("harness-task-env");

/** The starter and the ports, per task: provisioning them copies files and takes the port lock, and a turn must not pay that each time. */
const provisioned = new Map<string, Promise<Record<string, string>>>();

/**
 * The project's env and config are re-read on every call, so an edit applies on the next turn like on a terminal's
 * next launch. `fresh` re-provisions the starter and the ports: preparation passes it, turns reuse what it made.
 */
export async function dev3TaskEnv(
	project: Project,
	task: Task,
	worktreePath: string,
	branchName?: string | null,
	opts?: { fresh?: boolean },
): Promise<Record<string, string>> {
	const rootProject = rootProjectFor(project, task);
	// Foreign code (a PR review) never supplies its own env or port count: the resolver reads only the root's config then.
	const resolved = await resolveOperationalProjectConfig(rootProject, worktreePath, { foreignCode: task.foreignCode });
	const portCount = resolved.portCount ?? 0;
	// Turning artifacts on or off reaches the next turn, so it is part of what was provisioned.
	const key = `${task.id}\0${worktreePath}\0${portCount}\0${artifactsOff(project)}`;
	let stable = opts?.fresh ? undefined : provisioned.get(key);
	if (!stable) {
		stable = provisionStable(project, task, worktreePath, portCount, () => provisioned.delete(key));
		provisioned.set(key, stable);
	}
	return {
		...AGENT_ENV_DEFAULTS,
		...(await envOfResolvedProject(resolved, rootProject)),
		...buildTaskLifecycleEnv(rootProject, task, worktreePath, branchName),
		...buildAgentEnv({}, task.id),
		...(await stable),
	};
}

/**
 * What the user's own shell in a dev3 task gets: the task's environment without the agent's part of it. PATH stays the
 * shell's own, because the agent's carries a guard over `pkill` and `killall`.
 */
export async function userShellEnv(project: Project, task: Task, worktreePath: string): Promise<Record<string, string>> {
	const env = await dev3TaskEnv(project, task, worktreePath);
	const projectEnv = await dev3TaskProjectEnv(project, task, worktreePath);
	for (const key of ["PATH", ...Object.keys(AGENT_ENV_DEFAULTS)]) {
		if (key in projectEnv) env[key] = projectEnv[key];
		else delete env[key];
	}
	return env;
}

/** The project's env a task's turn runs under (its config, the global agent defaults), with nothing provisioned. */
export async function dev3TaskProjectEnv(project: Project, task: Task, worktreePath: string): Promise<Record<string, string>> {
	const rootProject = rootProjectFor(project, task);
	return envOfResolvedProject(await resolveOperationalProjectConfig(rootProject, worktreePath, { foreignCode: task.foreignCode }), rootProject);
}

/** The Claude folder a task's turn and its `/skill:` list both read: the project's env over dev3's own, as a terminal Claude launch resolves it. */
export async function harnessClaudeDir(project: Project, task: Task, worktreePath: string, home = process.env.HOME || homedir()): Promise<string> {
	return claudeUserDir(home, { ...process.env, ...(await dev3TaskProjectEnv(project, task, worktreePath)) }, worktreePath);
}

/** Drops what {@link dev3TaskEnv} provisioned for a task, so a task torn down and prepared again gets its ports anew. */
export function forgetDev3TaskEnv(taskId: string): void {
	for (const key of provisioned.keys()) if (key.startsWith(`${taskId}\0`)) provisioned.delete(key);
}

async function provisionStable(
	project: Project,
	task: Task,
	worktreePath: string,
	portCount: number,
	retryNextTime: () => void,
): Promise<Record<string, string>> {
	const env = ensureArtifactTemplateEnv(project, task, worktreePath);
	if (portCount <= 0) return env;
	try {
		return { ...env, ...buildPortEnv(await allocatePorts(task.id, portCount)) };
	} catch (error) {
		log.error("Port allocation failed (non-fatal)", { taskId: task.id.slice(0, 8), portCount, error: String(error) });
		retryNextTime();
		return env;
	}
}
