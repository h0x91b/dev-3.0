import { getTaskTitle, type Project, type Task } from "../shared/types";
import { createLogger } from "./logger";

const log = createLogger("launch-limit-notice");

const NOTICES = {
	started: { messageKey: "kanban.launchLimitStarted", message: "Started without your answer: it had waited as long as your time limit allows." },
	carriedOut: { messageKey: "kanban.launchLimitCarriedOut", message: "An agent's request about this task went ahead without your answer: it had waited as long as your time limit allows." },
} as const;

/** The time limit approved an agent's launch request while the user was busy and no dialog had opened: say so. */
export function noticeLaunchLimitPassed(project: Project, task: Task, what: keyof typeof NOTICES): void {
	// Loaded on use: `shared` pulls in the desktop shell, which the approval modules do not need.
	void import("./rpc-handlers/shared").then(({ pushCliToast }) => pushCliToast({
		taskId: task.id, projectId: project.id, ...NOTICES[what], level: "info",
		taskSeq: task.seq, taskTitle: getTaskTitle(task), projectName: project.name, openAsCard: true,
	})).catch((err) => log.warn("notice not shown", { error: String(err) }));
}
