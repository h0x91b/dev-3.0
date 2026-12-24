import { describeRestoreFailures, type RestoreSummary } from "../tmux-restart-restore";
import { pushCliToast } from "./shared";

/** One toast for a bulk resume: how many came back, and which did not and why. */
export function pushRestoreSummary(summary: RestoreSummary): void {
	const params = { resumed: summary.resumed, total: summary.total };
	if (summary.failed.length === 0) {
		pushCliToast({ taskId: null, projectId: null, level: "success", message: `Task sessions resumed: ${summary.resumed} of ${summary.total}.`, messageKey: "terminal.restoreDone", messageParams: params });
		return;
	}
	const failed = describeRestoreFailures(summary.failed);
	pushCliToast({
		taskId: null, projectId: null, level: "error", durationMs: 30_000,
		message: `Task sessions resumed: ${summary.resumed} of ${summary.total}. Not resumed — ${failed}`,
		messageKey: "terminal.restorePartial", messageParams: { ...params, failed },
	});
}
