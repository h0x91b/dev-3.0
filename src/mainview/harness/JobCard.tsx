import { type RefObject, useEffect, useId, useRef, useState } from "react";
import type { CoordinatorJob, CoordinatorJobState, JobStep } from "../../shared/coordinator-jobs";
import { PathLink } from "../components/TaskRefText";
import { HarnessReplyMarkdown } from "../components/pr-review/markdown";
import { type TFunction, type TranslationKey, useLocale, useT } from "../i18n";
import { api } from "../rpc";
import { activateTerminalPath } from "../terminal-path-open";
import { useResolvedTextPath } from "../text-path-links";
import { openTaskBySeq } from "../task-ref-open";
import { coordinatedRead } from "./coordinated-read";
import { errorText } from "./error-text";
import { hasUnsentDraft } from "./HarnessComposer";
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

const jobCardId = (taskId: string) => `job-card-${taskId}`;
export const revealJobCard = (taskId: string): void => document.getElementById(jobCardId(taskId))?.scrollIntoView({ block: "center" });

const STATE: Record<CoordinatorJobState, { key: TranslationKey; tone: string }> = {
	new: { key: "jobCard.new", tone: "text-accent" },
	queued: { key: "jobCard.queued", tone: "text-fg-3" },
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

function stepWords(t: TFunction, { tool, what }: JobStep): string {
	if (what && tool === "read") return t("jobCard.stepRead", { file: what });
	if (what && (tool === "write" || tool === "edit")) return t(tool === "write" ? "jobCard.stepSaved" : "jobCard.stepChanged", { file: what });
	return what ? t("jobCard.stepRan", { command: what }) : t("jobCard.stepUsed", { tool });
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

/** The result counts as seen once its card is on screen in a focused window; the job then stops calling the user. */
function useSeen(job: CoordinatorJob, done: boolean): RefObject<HTMLElement | null> {
	const card = useRef<HTMLElement | null>(null);
	const { projectId, taskId } = job;
	useEffect(() => {
		const node = card.current;
		if (!done || !node) return;
		let seen = false;
		let told = false;
		const mark = () => {
			if (!seen || told || !document.hasFocus()) return;
			told = true;
			void api.request.seeCoordinatorJob({ projectId, taskId, unsent: hasUnsentDraft(taskId) }).catch(() => { told = false; });
		};
		const observer = new IntersectionObserver((changes) => {
			seen = changes[changes.length - 1].isIntersecting;
			mark();
		});
		observer.observe(node);
		window.addEventListener("focus", mark);
		return () => {
			observer.disconnect();
			window.removeEventListener("focus", mark);
		};
	}, [done, projectId, taskId]);
	return card;
}

/** More than this and the files stay links in the answer and the list. */
const MOST_FILES = 2;

/** Shows only once the file is found where the job said it is. */
function OpenFileButton({ file, job, primary }: { file: string; job: CoordinatorJob; primary: boolean }) {
	const t = useT();
	const found = useResolvedTextPath(file, job.projectId, job.taskId);
	if (!found || found.kind !== "file") return null;
	return (
		<button type="button" className={`${primary ? "primary " : ""}inline-flex max-w-full items-center justify-center gap-2 text-sm max-sm:w-full ${TOUCH_TARGET}`} onClick={() => void activateTerminalPath(found, t, undefined, job.taskId)}>
			<HarnessIcon name="file-pen-line" className="size-4 shrink-0" />
			<span className="truncate">{t("jobCard.openFile", { file: nameOf(file) })}</span>
		</button>
	);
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
export function JobCard({ job, projectId, coordinatorId, onAsk, onAccounts }: { job: CoordinatorJob; projectId: string; coordinatorId: string; onAsk: () => void; onAccounts: () => void }) {
	const t = useT();
	const [locale] = useLocale();
	const headingId = useId();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [whole, setWhole] = useState(false);
	const [showSteps, setShowSteps] = useState(false);
	const stepsId = useId();
	const time = useWorkTime(job);
	const card = useSeen(job, job.state === "done");
	const aboutAccount = job.state === "failed" && !!job.failure && ["sign-in", "account-changed", "access"].includes(job.failure.kind);
	const { key, tone } = STATE[job.state];
	// The first have their buttons and the answer links what it names; only the others are said here.
	const files = job.files.slice(MOST_FILES).filter((file) => !job.result?.includes(nameOf(file)));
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
			<section ref={card} className="dev3-ui card" aria-labelledby={headingId} id={jobCardId(job.taskId)} data-testid="job-card" data-state={job.state}>
				<div className="flex items-center gap-3">
					<span role="status" className={`inline-flex items-center gap-1.5 text-xs font-semibold ${tone}`}>
						{job.state === "done" ? <HarnessIcon name="circle-check" className="size-3.5" /> : <span aria-hidden className="size-2 rounded-full bg-current" />}
						{t(key)}
					</span>
					{time && <span className="ms-auto text-xs tabular-nums text-fg-3">{time}</span>}
				</div>
				<h4 id={headingId} className="mt-1.5 text-base font-semibold text-fg text-pretty [overflow-wrap:anywhere]">{job.title}</h4>
				{job.state === "working" && <p className="mt-1 text-sm text-fg-2">{job.retrying ? t("jobCard.retrying") : doingWords(t, job.doing)}</p>}
				{job.state === "queued" && <p className="mt-1 text-sm text-fg-2 text-pretty">{job.behind ? t("jobCard.behind", { title: job.behind }) : t("jobCard.behindAny")}</p>}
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
					{job.state !== "working" && job.state !== "waits" && job.files.slice(0, MOST_FILES).map((file, index) => <OpenFileButton key={file} file={file} job={job} primary={index === 0 && job.state === "done"} />)}
					{aboutAccount && <button type="button" className={`primary ${button}`} onClick={onAccounts}>{t(job.failure?.credential === "api_key" ? "jobCard.fixKey" : "jobCard.signIn")}</button>}
					{job.retryRunId && <button type="button" disabled={busy} className={aboutAccount ? button : `primary ${button}`} onClick={() => void act(() => api.request.retryHarnessTurn({ ...ids, runId: job.retryRunId! }).then(({ retried }) => { if (!retried) throw new Error(t("harness.retryUnavailable")); }))}>{t("jobCard.tryAgain")}</button>}
					{job.startable && <button type="button" disabled={busy} className={job.state === "queued" ? button : `primary ${button}`} onClick={() => void act(() => api.request.startCoordinatorJob(ids))}>{t(job.state === "failed" ? "jobCard.startAgain" : job.state === "queued" ? "jobCard.startNow" : "jobCard.start")}</button>}
					{job.state === "done" && <button type="button" className={button} onClick={onAsk}>{t("jobCard.ask")}</button>}
					{job.state === "done" && job.steps && <button type="button" className={button} aria-expanded={showSteps} aria-controls={stepsId} onClick={() => setShowSteps(!showSteps)}>{t(showSteps ? "jobCard.hideHow" : "jobCard.how")}</button>}
					{!job.startable && !job.closed && <button type="button" className={button} onClick={() => void openTaskBySeq({ seq: job.seq, ...ids }, { t, taskId: coordinatorId })}>{t(job.state === "working" || job.state === "waits" ? "jobCard.watch" : "jobCard.open")}</button>}
					{job.state === "working" && job.runId && <button type="button" disabled={busy} className={`ghost ${button}`} onClick={() => void act(() => api.request.abortHarnessTurn({ ...ids, runId: job.runId }))}>{t("jobCard.stop")}</button>}
				</div>
				{job.state === "done" && job.steps && showSteps && (
					<ol id={stepsId} className="mt-3 space-y-1 border-t border-edge pt-3 text-sm text-fg-2" data-testid="job-steps">
						{job.steps.map((step, index) => (
							<li key={index} className="[overflow-wrap:anywhere]">{stepWords(t, step)}{step.failed && <span className="text-danger"> · {t("jobCard.stepFailed")}</span>}</li>
						))}
					</ol>
				)}
			</section>
			{job.state === "working" && <p className="mt-3 text-sm text-fg-3 text-pretty">{t("jobCard.leave")}</p>}
		</StreamRow>
	);
}
