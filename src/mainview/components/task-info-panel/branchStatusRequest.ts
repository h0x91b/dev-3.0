import type { BranchStatus, Project } from "../../../shared/types";
import { api } from "../../rpc";

// The global RPC timeout is 6 minutes; a lost status request must surface as an error much sooner.
export const BRANCH_STATUS_POLL_TIMEOUT_MS = 20_000;
export const BRANCH_STATUS_REFRESH_TIMEOUT_MS = 45_000;

export function requestBranchStatus(
	params: { taskId: string; projectId: string; compareRef?: string; refresh?: boolean },
	timeoutMs: number,
): Promise<BranchStatus> {
	let timer: ReturnType<typeof setTimeout>;
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(
			() => reject(new Error(`Branch status request timed out after ${timeoutMs / 1000} s`)),
			timeoutMs,
		);
	});
	return Promise.race([api.request.getBranchStatus(params), timeout]).finally(() => clearTimeout(timer));
}

export function getDefaultTaskCompareRef(taskBaseBranch: string, project: Project): string {
	// An Operations task's base is its own repo's, stored on the task; the backend resolves the ref.
	if (project.kind === "virtual") return "";
	const projectBaseBranch = project.defaultBaseBranch || "main";
	const projectDefaultCompareRef = project.defaultCompareRef;

	if (taskBaseBranch !== projectBaseBranch) {
		return taskBaseBranch;
	}

	if (!projectDefaultCompareRef) {
		return project.defaultCompareRefMode === "local" ? taskBaseBranch : "";
	}
	return projectDefaultCompareRef;
}
