import { getTaskTitle, type Project, type Task } from "../../shared/types";
import { isDev3Variant } from "../../shared/dev3-agent";
import { formatTaskRef } from "../../shared/task-refs";
import { validateSecretCommand } from "../../shared/secret-request";
import { SecretRequests } from "../secret-requests";
import { runSecretCommand } from "../secret-command";
import { getPushMessage } from "./shared-pure";
import { resolveTaskFromParams } from "../cli-socket/task-resolution";
import type { Handler } from "../cli-socket/shared";

/**
 * Why the task cannot run a secret command, with the way out; null when it can.
 * Always names the project: the caller may stand on another board, where a bare ref resolves wrong.
 */
function secretRunRefusal(project: Project, task: Task): string | null {
	const ref = `Task ${formatTaskRef(task.seq, project.id)}`;
	if (task.status === "completed" || task.status === "cancelled") {
		return `${ref} is ${task.status}. Secret commands need an active task: pass --task <id> for one that is still open.`;
	}
	if (!task.worktreePath) return `${ref} has no worktree yet. Start the task, then run this command again.`;
	if (task.hibernated) {
		const wake = `dev3 task wake --task ${task.id} --project ${project.id}${isDev3Variant(task) ? "" : " --shell"}`;
		return `${ref} is hibernated, so it has no live terminal. Run \`${wake}\`, then run this command again.`;
	}
	return null;
}

const requests = new SecretRequests(async (request, secret, signal) => {
	const { project, task } = await resolveTaskFromParams(request as unknown as Record<string, unknown>);
	if (task.worktreePath !== request.cwd || (task.lifecycleStartedAt ?? null) !== request.runStartedAt
		|| secretRunRefusal(project, task)) {
		throw new Error("The task run changed.");
	}
	return await runSecretCommand(request, secret, signal);
}, (name, payload) => getPushMessage()?.(name, payload));

export const secretCliHandlers: Record<string, Handler> = {
	"secret.run": async (params, ctx) => {
		validateSecretCommand(params.env, params.command);
		if (!getPushMessage()) throw new Error("Connect an app window to answer the secret request.");
		const { project, task } = await resolveTaskFromParams(params);
		const refusal = secretRunRefusal(project, task);
		if (refusal) throw new Error(refusal);
		return await requests.request({
			projectId: project.id, taskId: task.id, taskTitle: getTaskTitle(task), taskSeq: task.seq,
			env: params.env as string, command: params.command, cwd: task.worktreePath!, runStartedAt: task.lifecycleStartedAt ?? null,
		}, ctx?.signal);
	},
};

export const secretHandlers = {
	listSecretRequests: async () => requests.list(),
	respondToSecretRequest: async (params: { requestId: string; secret?: string }) => {
		try { return requests.respond(params.requestId, params.secret); }
		finally { delete params.secret; }
	},
};
