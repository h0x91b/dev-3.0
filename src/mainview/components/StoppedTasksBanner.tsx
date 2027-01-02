import { useMemo, useState } from "react";
import { isTaskBulkResumable, type Task } from "../../shared/types";
import { useT, type TFunction } from "../i18n";
import { api } from "../rpc";
import { toast } from "../toast";

const SHOWN_TASKS = 8;

/**
 * Resume every bulk-resumable stopped task across `projectIds` (or all projects when omitted)
 * and show one summary toast. Shared by the board banner and the Command Palette.
 */
export async function resumeStoppedTasksWithToast(t: TFunction, projectIds?: string[]): Promise<void> {
	try {
		const { resumed, failed } = await api.request.resumeStoppedTasks(
			projectIds && projectIds.length > 0 ? { projectIds } : {},
		);
		if (resumed === 0 && failed.length === 0) {
			toast.info(t("stoppedTasks.noneToResume"));
			return;
		}
		if (failed.length === 0) {
			toast.success(t.plural("stoppedTasks.resumed", resumed));
			return;
		}
		if (resumed > 0) {
			toast.info(t("stoppedTasks.resumedPartial", { resumed: String(resumed), failed: String(failed.length) }));
			return;
		}
		toast.error(t("stoppedTasks.failed", { error: failed[0]?.reason ?? "" }));
	} catch (err) {
		toast.error(t("stoppedTasks.failed", { error: String(err) }));
	}
}

interface StoppedTasksBannerProps {
	tasks: readonly Task[];
	projectIds: Iterable<string>;
}

/**
 * Conditional board strip shown only while ≥ 1 task on the current board is parked on a
 * retryable turn error (API/connection issue, rate limit). One click resumes them all.
 */
export default function StoppedTasksBanner({ tasks, projectIds }: StoppedTasksBannerProps) {
	const t = useT();
	const [resuming, setResuming] = useState(false);

	const stopped = useMemo(() => tasks.filter((task) => isTaskBulkResumable(task)), [tasks]);
	if (stopped.length === 0) return null;

	const names = stopped.slice(0, SHOWN_TASKS).map((task) => `#${task.seq}`).join(", ");
	const overflow = stopped.length > SHOWN_TASKS ? ` +${stopped.length - SHOWN_TASKS}` : "";

	async function handleResumeAll() {
		if (resuming) return;
		setResuming(true);
		try {
			await resumeStoppedTasksWithToast(t, [...projectIds]);
		} finally {
			setResuming(false);
		}
	}

	return (
		<div
			role="status"
			data-testid="stopped-tasks-banner"
			className="mx-6 mb-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl border border-edge bg-raised/90 px-3.5 py-2 text-xs"
		>
			<span className="text-warning-strong shrink-0" aria-hidden="true">⚠</span>
			<div className="min-w-[12rem] flex-1">
				<span className="font-medium text-fg">{t.plural("stoppedTasks.title", stopped.length)}</span>
				<span className="ml-2 font-mono text-fg-3 tabular-nums">{names}{overflow}</span>
			</div>
			<button
				type="button"
				data-testid="stopped-tasks-resume-all"
				onClick={() => void handleResumeAll()}
				disabled={resuming}
				aria-busy={resuming}
				className="min-h-7 shrink-0 rounded-md bg-accent-fill px-2.5 py-1 text-xs font-medium text-white transition-[background-color,transform] duration-150 ease-out hover:bg-accent-fill-hover disabled:cursor-wait disabled:opacity-60 motion-safe:active:scale-[0.96]"
			>
				{resuming
					? t("stoppedTasks.resuming")
					: stopped.length === 1
						? t("stoppedTasks.resumeOne")
						: t("stoppedTasks.resumeAll")}
			</button>
		</div>
	);
}
