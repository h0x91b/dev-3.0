/**
 * What a dev3 task's own processes see, the setup script and the agent's bash alike: the env a terminal launch gives
 * its pane (dev3's defaults, the project's env, the task's identity, the artifact starter, its ports, `dev3` on PATH).
 */
import type { Project, Task } from "../shared/types";
import { ensureArtifactTemplateEnv } from "./artifact-template";
import { createLogger } from "./logger";
import { rootProjectFor } from "./ops-worktree";
import { allocatePorts, buildPortEnv } from "./port-pool";
import { resolveProjectEnv } from "./repo-config";
import { AGENT_ENV_DEFAULTS, buildAgentEnv, buildTaskLifecycleEnv } from "./rpc-handlers/shared-pure";

const log = createLogger("harness-task-env");

export async function dev3TaskEnv(project: Project, task: Task, worktreePath: string, branchName?: string | null): Promise<Record<string, string>> {
	const rootProject = rootProjectFor(project, task);
	const env: Record<string, string> = {
		...AGENT_ENV_DEFAULTS,
		// Foreign code (a PR review) never supplies its own env: the resolver reads only the root's config then.
		...(await resolveProjectEnv(rootProject, worktreePath, { foreignCode: task.foreignCode })),
		...buildTaskLifecycleEnv(rootProject, task, worktreePath, branchName),
		...buildAgentEnv({}, task.id),
		...ensureArtifactTemplateEnv(project, task, worktreePath),
	};
	const portCount = project.portCount ?? 0;
	if (portCount > 0) {
		try {
			Object.assign(env, buildPortEnv(await allocatePorts(task.id, portCount)));
		} catch (error) {
			log.error("Port allocation failed (non-fatal)", { taskId: task.id.slice(0, 8), portCount, error: String(error) });
		}
	}
	return env;
}
