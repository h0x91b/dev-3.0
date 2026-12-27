import { useEffect, useId, useState } from "react";
import type { CoordinatorJob, CoordinatorJobState } from "../../shared/coordinator-jobs";
import { PathLink } from "../components/TaskRefText";
import { HarnessReplyMarkdown } from "../components/pr-review/markdown";
import { type TFunction, type TranslationKey, useLocale, useT } from "../i18n";
import { api } from "../rpc";
import { openTaskBySeq } from "../task-ref-open";
import { coordinatedRead } from "./coordinated-read";
import { errorText } from "./error-text";
import { HarnessIcon } from "./HarnessIcon";
import { failureText, providerFailureHint } from "./provider-failure";
import { formatSubagentDuration } from "./SubagentCard";
import { StreamRow } from "./StreamRow";
import { TOUCH_TARGET } from "./touch-target";

const jobs = coordinatedRead<CoordinatorJob>({
	read: (projectId, taskId) => api.request.getCoordinatorJobs({ projectId, taskId }),
	events: new Set(["turn-started", "turn-ended", "tool-started", "approval", "questions", "queued", "restarted", "retry-wait"]),
	hears: (list, chatId) => list.some((job) => job.taskId === chatId),
	concerns: (list, task, coordinatorId) => list.some((job) => job.taskId === task.id) || (!!task.coordinatorJob && task.origin?.kind === "task" && task.origin.taskId === coordinatorId),
});

/** The jobs the user gave this coordinator, oldest first; none in any other chat. */
export const useCoordinatorJobs = jobs.use;

const STATE: Record<CoordinatorJobState, { key: TranslationKey; tone: string }> = {
	new: { key: "jobCard.new", tone: "text-accent" },
	working: { key: "jobCard.working", tone: "text-accent" },
	waits: { key: "jobCard.waits", tone: "text-warning-strong" },
	stopped: { key: "jobCard.stopped", tone: "text-fg-3" },
	failed: { key: "jobCard.failed", tone: "text-danger" },
	done: { key: "jobCard.done", tone: "text-success" },
};

/** A longer answer opens cut, so the next card stays in reach. */
const LONG_RESULT_CHARS = 1_600;

const nameOf = (path: string): string => path.split(/[\\/]/).pop() || path;

function doingWords(t: TFunction, doing: CoordinatorJob["doing"]): string {
	const file = doing?.path && nameOf(doing.path);
	if (doing?.tool === "read" && file) return t("jobCard.reading", { file });
	if ((doing?.tool === "write" || doing?.tool === "edit") && file) return t("jobCard.writing", { file });
	return t(doing ? "jobCard.acting" : "jobCard.thinking");
}

function useWorkTime(job: CoordinatorJob): string | null {
	const [locale] = useLocale();
	const [now, setNow] = useState(Date.now);
	const since = job.state === "working" && job.runningSince ? Date.parse(job.runningSince) : null;
	useEffect(() => {
		if (since === null) return;
		setNow(Date.now());
		const timer = setInterval(() => setNow(Date.now()), 1_000);
		return () => clearInterval(timer);
	}, [since]);
	const ms = job.workMs + (since === null ? 0 : Math.max(0, now - since));
	return ms >= 1_000 ? formatSubagentDuration(ms, locale) : null;
}

/** What the coordinator is for, above the first job of a chat that starts with one. */
export function CoordinatorIntro({ folder }: { folder: string }) {
	const t = useT();
	return (
		<StreamRow>
			<h3 className="text-base font-semibold text-fg text-balance">{t("jobCard.introTitle", { folder })}</h3>
			<p className="mt-1 text-sm text-fg-2 text-pretty">{t("jobCard.introBody")}</p>
		</StreamRow>
	);
}

/** One job from its start to its result, changed in place. dev3 draws it: the coordinator's model is never asked. */
export function JobCard({ job, projectId, coordinatorId, onAsk }: { job: CoordinatorJob; projectId: string; coordinatorId: string; onAsk: () => void }) {
	const t = useT();
	const [locale] = useLocale();
	const headingId = useId();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [whole, setWhole] = useState(false);
	const time = useWorkTime(job);
	const { key, tone } = STATE[job.state];
	// The answer links a file it names; only the others are said here.
	const files = job.files.filter((file) => !job.result?.includes(nameOf(file)));
	const long = (job.result?.length ?? 0) > LONG_RESULT_CHARS;
	const act = async (run: () => Promise<unknown>) => {
		if (busy) return;
		setBusy(true);
		setError(null);
		try {
			await run();
		} catch (err) {
			setError(errorText(t, err));
		} finally {
			await jobs.refresh(projectId, coordinatorId);
			setBusy(false);
		}
	};
	const ids = { projectId: job.projectId, taskId: job.taskId };
	const button = `inline-flex items-center justify-center gap-2 text-sm max-sm:w-full ${TOUCH_TARGET}`;
	return (
		<StreamRow>
			<section className="dev3-ui card" aria-labelledby={headingId} data-testid="job-card" data-state={job.state}>
				<div className="flex items-center gap-3">
					<span role="status" className={`inline-flex items-center gap-1.5 text-xs font-semibold ${tone}`}>
						{job.state === "done" ? <HarnessIcon name="circle-check" className="size-3.5" /> : <span aria-hidden className="size-2 rounded-full bg-current" />}
						{t(key)}
					</span>
					{time && <span className="ms-auto text-xs tabular-nums text-fg-3">{time}</span>}
				</div>
				<h4 id={headingId} className="mt-1.5 text-base font-semibold text-fg text-pretty [overflow-wrap:anywhere]">{job.state === "new" ? job.ask : job.title}</h4>
				{job.state === "working" && <p className="mt-1 text-sm text-fg-2">{job.retrying ? t("jobCard.retrying") : doingWords(t, job.doing)}</p>}
				{job.state === "waits" && <p className="mt-1 text-sm text-fg-2 text-pretty">{t("jobCard.waitsBody")}</p>}
				{job.state === "failed" && <p className="mt-1 text-sm text-fg-2 text-pretty [overflow-wrap:anywhere]">{failureText(t, job) ?? t("jobCard.failedBody")}{job.failure && <span className="block text-fg-3">{providerFailureHint(t, locale, job.failure)}</span>}</p>}
				{job.result && (
					<div className="mt-3">
						<div className={long && !whole ? "max-h-80 overflow-hidden [mask-image:linear-gradient(to_bottom,black_80%,transparent)]" : ""} inert={long && !whole}>
							<HarnessReplyMarkdown body={job.result} projectId={job.projectId} taskId={job.taskId} extensionBlocks={false} />
						</div>
						{long && <button type="button" className={`ghost mt-1 text-sm ${TOUCH_TARGET}`} aria-expanded={whole} onClick={() => setWhole(!whole)}>{t(whole ? "jobCard.less" : "jobCard.whole")}</button>}
					</div>
				)}
				{files.length > 0 && (
					<p className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-fg-2">
						<span>{t("jobCard.files")}</span>
						{files.map((file) => <PathLink key={file} path={file} contextProjectId={job.projectId} taskId={job.taskId} label={nameOf(file)}>{file}</PathLink>)}
					</p>
				)}
				{error && <p role="alert" className="mt-2 text-xs text-danger">{error}</p>}
				<div className="mt-3 flex flex-wrap gap-2">
					{job.startable && <button type="button" disabled={busy} className={`primary ${button}`} onClick={() => void act(() => api.request.startCoordinatorJob(ids))}>{t(job.state === "failed" ? "jobCard.startAgain" : "jobCard.start")}</button>}
					{job.state === "done" && <button type="button" className={button} onClick={onAsk}>{t("jobCard.ask")}</button>}
					{!job.startable && <button type="button" className={button} onClick={() => void openTaskBySeq({ seq: job.seq, ...ids }, { t, taskId: coordinatorId })}>{t(job.state === "done" ? "jobCard.how" : job.state === "working" || job.state === "waits" ? "jobCard.watch" : "jobCard.open")}</button>}
					{job.state === "working" && job.runId && <button type="button" disabled={busy} className={`ghost ${button}`} onClick={() => void act(() => api.request.abortHarnessTurn({ ...ids, runId: job.runId }))}>{t("jobCard.stop")}</button>}
				</div>
			</section>
			{job.state === "working" && <p className="mt-3 text-sm text-fg-3 text-pretty">{t("jobCard.leave")}</p>}
		</StreamRow>
	);
}
