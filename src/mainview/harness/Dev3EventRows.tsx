import { CHAT_SEARCH_ATTR } from "./chat-search-highlight";
import { type ReactNode, useId } from "react";
import { eventToggleKey, useRememberedToggle } from "./event-toggle-memory";
import type { ArtifactMessageEvent, BoardActivity, BoardEvent, BoardRowView, Dev3Segment, EnvelopeMessageEvent, PrNoticeView, PrStatusEvent, ReviewAnchorView, ReviewsEvent } from "../../shared/dev3-chat-envelopes";
import { ALL_STATUSES, STATUS_LABELS, type TaskPriority, type TaskStatus } from "../../shared/types";
import { parseGitHubPullRequestUrl } from "../../shared/pr-status";
import { splitAbsolutePaths } from "../../shared/redact-paths";
import { type TranslationKey, statusKey, useLocale, useT } from "../i18n";
import { useStatusColors } from "../hooks/useStatusColors";
import PriorityBadge from "../components/PriorityBadge";
import { TaskRefText } from "../components/TaskRefText";
import { clockMinute } from "./StreamRow";
import { TOUCH_TARGET } from "./touch-target";
import { HARNESS_MEASURE } from "./column";

export type Dev3Event = Exclude<Dev3Segment, { kind: "text" }>;

interface Scope {
	projectId: string;
	taskId: string;
}

/** Plain text with its task, PR and GitHub refs as the app's chips. Paths stay text: a board would resolve one per row. */
function Refs({ text, projectId, taskId }: { text: string } & Scope) {
	return <TaskRefText text={text} contextProjectId={projectId} taskId={taskId} pathLinks={false} />;
}

/**
 * A dev3 event's frame: the tool step's, so machine events read as the conversation's furniture, not as a person.
 * Frames grow with the pane like tool output (bible §12.3); only prose keeps the reading measure.
 */
const FRAME = `min-w-0 rounded-[0.625rem] bg-raised/60 shadow-[0_0_0_1px_rgb(var(--border-default)/0.5)]`;

function Chevron({ open }: { open: boolean }) {
	return (
		<svg viewBox="0 0 16 16" aria-hidden="true" className={`size-3.5 shrink-0 text-fg-3 transition-transform duration-150 ease-[cubic-bezier(0.2,0,0,1)] ${open ? "rotate-90" : ""}`} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
			<path d="M6 4l4 4-4 4" />
		</svg>
	);
}

/**
 * One collapsible event: `lead` (an icon, chips) sits outside the toggle, so a chip is never a button inside a
 * button; the summary and the chevron are the toggle. Details stay unmounted while closed: a 100-row board costs
 * nothing until it is opened.
 */
function EventFrame({ lead, summary, label, testId, memoryKey, children }: { lead: ReactNode; summary: ReactNode; label: string; testId: string; memoryKey: string; children: ReactNode }) {
	const t = useT();
	const { open, toggle, ref } = useRememberedToggle<HTMLButtonElement>(memoryKey);
	const bodyId = useId();
	const headingId = useId();
	return (
		<article className={FRAME} aria-labelledby={headingId} data-testid={testId} data-open={open || undefined}>
			{/* Every conversation row names its speaker in a heading; the gutter badge is hidden from screen readers. */}
			<h3 id={headingId} className="sr-only">
				{t("harness.systemName")} · {label}
			</h3>
			<div className="flex min-w-0 items-center gap-2 ps-3">
				<span className="flex min-w-0 shrink-0 items-center gap-2">{lead}</span>
				<button
					ref={ref}
					type="button"
					aria-expanded={open}
					aria-controls={bodyId}
					onClick={toggle}
					title={t(open ? "harness.event.hideDetails" : "harness.event.showDetails")}
					className={`flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-e-[0.625rem] py-1.5 pe-3 text-start text-sm transition-colors hover:bg-raised-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent ${TOUCH_TARGET}`}
					data-testid="harness-event-toggle"
				>
					<span className="min-w-0 flex-1 truncate tabular-nums text-fg-2">
						<span className="sr-only">{label}: </span>
						{summary}
					</span>
					<Chevron open={open} />
				</button>
			</div>
			{open && (
				<div id={bodyId} className="border-t border-edge/30 px-3 pb-2.5 pt-2" data-testid="harness-event-details">
					{children}
				</div>
			)}
		</article>
	);
}

/** The block exactly as it arrived, behind its own toggle: protocol stays out of the way and nothing is lost. */
function Original({ raw, taskId }: { raw: string; taskId: string }) {
	const t = useT();
	const { open: shown, toggle, ref } = useRememberedToggle<HTMLButtonElement>(eventToggleKey(taskId, "original", raw));
	const id = useId();
	return (
		<div className="mt-2" data-quote-skip="">
			<button
				ref={ref}
				type="button"
				aria-expanded={shown}
				aria-controls={id}
				onClick={toggle}
				className={`ghost rounded px-1 py-0.5 text-xs text-fg-3 hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent ${TOUCH_TARGET}`}
				data-testid="harness-event-original-toggle"
			>
				{t(shown ? "harness.event.hideOriginal" : "harness.event.showOriginal")}
			</button>
			{shown && (
				<pre id={id} className="mt-1 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md bg-base/60 p-2 font-mono text-xs text-fg-2" data-testid="harness-event-original">
					{splitAbsolutePaths(raw).map((part, index) => (part.path ? <span key={index} className="streamer-private">{part.text}</span> : part.text))}
				</pre>
			)}
		</div>
	);
}

function PrGlyph({ className }: { className: string }) {
	return (
		<svg viewBox="0 0 16 16" aria-hidden="true" className={`size-3.5 shrink-0 ${className}`} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
			<circle cx="4.5" cy="3.5" r="1.5" />
			<circle cx="4.5" cy="12.5" r="1.5" />
			<circle cx="11.5" cy="12.5" r="1.5" />
			<path d="M4.5 5v6M11.5 11V6.5a2 2 0 0 0-2-2H7m1.5-2L7 4.5l1.5 2" />
		</svg>
	);
}

const NOTICE_TONE: Record<PrNoticeView["kind"], string> = {
	merged: "text-pr-merged",
	"ci-passed": "text-success",
	"ci-failed": "text-danger",
	closed: "text-danger",
	conflict: "text-danger",
	ready: "text-success",
	"new-commits": "text-fg-3",
	replaced: "text-fg-3",
	other: "text-fg-3",
};

function useNoticeText() {
	const t = useT();
	return (notice: PrNoticeView): string => {
		switch (notice.kind) {
			case "merged":
				return t("harness.event.prMerged");
			case "closed":
				return t("harness.event.prClosed");
			case "ci-passed":
				return t.plural("harness.event.prCiPassed", notice.total);
			case "ci-failed":
				return t("harness.event.prCiFailed", { failed: String(notice.failed), total: String(notice.total) });
			case "conflict":
				return t("harness.event.prConflict");
			case "ready":
				return t("harness.event.prReady");
			case "new-commits":
				return t("harness.event.prNewCommits");
			case "replaced":
				return t("harness.event.prReplaced");
			case "other":
				return notice.text;
		}
	};
}

const WATCH_KEYS: Record<string, TranslationKey> = { ci: "harness.event.watchCi", merged: "harness.event.watchMerged" };

function useWatchText() {
	const t = useT();
	const [locale] = useLocale();
	return (watch: PrStatusEvent["watch"]): string | null => {
		if (!watch) return null;
		if (watch.remaining.length === 0 && watch.otherPrs.length === 0) return t("harness.event.watchEnded");
		// A `ci,merged` watch waits for both, so it reads as CI and the merge.
		const kinds = [...new Set(watch.remaining.flatMap((each) => each.split(",")))];
		const names = kinds.map((each) => (WATCH_KEYS[each] ? t(WATCH_KEYS[each]) : each));
		const others = watch.otherPrs.map((ref) => `PR #${/(\d+)>$/.exec(ref)?.[1] ?? ref}`);
		return t("harness.event.watchActive", { watches: new Intl.ListFormat(locale, { type: "conjunction" }).format([...names, ...others]) });
	};
}

/** Only the exact `https://<host>/<owner>/<repo>/pull/<N>` shape becomes a link, as the producer itself requires. */
function safePullUrl(url: string | null): string | null {
	if (!url) return null;
	const repo = parseGitHubPullRequestUrl(url);
	return repo && /^https:\/\/[^/]+\/[^/]+\/[^/]+\/pull\/\d+$/.test(url) ? url : null;
}

function PrStatusCard({ event, projectId, taskId }: { event: PrStatusEvent } & Scope) {
	const t = useT();
	const noticeText = useNoticeText();
	const watchText = useWatchText();
	const first = event.notices.find((notice) => notice.kind !== "other") ?? event.notices[0];
	const watch = watchText(event.watch);
	const summary = [first && first.kind !== "other" ? noticeText(first) : null, watch].filter(Boolean).join(" · ");
	const url = safePullUrl(event.url);
	return (
		<EventFrame
			testId="harness-event-pr-status"
			memoryKey={eventToggleKey(taskId, "details", event.raw)}
			label={t("harness.event.prLabel")}
			lead={
				<>
					<PrGlyph className={first ? NOTICE_TONE[first.kind] : "text-fg-3"} />
					{event.ref && <Refs text={event.ref} projectId={projectId} taskId={taskId} />}
				</>
			}
			summary={summary || t("harness.event.prLabel")}
		>
			<ul className="flex flex-col gap-1.5 text-sm text-fg empty:hidden">
				{event.notices.map((notice, index) => (
					<li key={index} className="min-w-0 break-words empty:hidden">
						{/* The summary already says a lone notice; the details add only what it leaves out. */}
						{(event.notices.length > 1 || notice.kind === "other") && (
							<span className={`me-1.5 font-medium ${NOTICE_TONE[notice.kind]}`}>
								{notice.kind === "other" ? <Refs text={notice.text} projectId={projectId} taskId={taskId} /> : noticeText(notice)}
							</span>
						)}
						{"sha" in notice && <span className="text-xs text-fg-3">{t("harness.event.prCommit", { sha: notice.sha })}</span>}
						{"guidance" in notice && notice.guidance && (
							<p className="text-xs text-fg-3 text-pretty first:mt-0 mt-0.5">
								<span className="font-medium">{t("harness.event.toAgent")}</span> <Refs text={notice.guidance} projectId={projectId} taskId={taskId} />
							</p>
						)}
					</li>
				))}
			</ul>
			{event.nextStep && (
				<p className="mt-1.5 text-xs text-fg-3 text-pretty" data-testid="harness-event-pr-next-step">
					<span className="font-medium">{t("harness.event.toAgent")}</span> <Refs text={event.nextStep} projectId={projectId} taskId={taskId} />
				</p>
			)}
			{url && (
				<a href={url} target="_blank" rel="noopener noreferrer" className="mt-1.5 inline-block break-all text-xs text-accent hover:text-accent-emphasis" data-testid="harness-event-pr-url">
					{url}
				</a>
			)}
			<Original raw={event.raw} taskId={taskId} />
		</EventFrame>
	);
}

const STATUS_BY_LABEL = new Map<string, TaskStatus>(ALL_STATUSES.flatMap((status) => [[STATUS_LABELS[status], status], [status, status]] as [string, TaskStatus][]));

const AGE_UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [["day", 86_400_000], ["hour", 3_600_000], ["minute", 60_000], ["second", 1_000]];

function relativeAge(ms: number, locale: string): string {
	const [unit, size] = AGE_UNITS.find(([, each]) => ms >= each) ?? AGE_UNITS[AGE_UNITS.length - 1];
	return new Intl.RelativeTimeFormat(locale, { style: "narrow", numeric: "always" }).format(-Math.round(ms / size), unit);
}

function useActivityText() {
	const t = useT();
	const [locale] = useLocale();
	return (activity: BoardActivity): string => {
		switch (activity.kind) {
			case "moved":
				return t("harness.event.boardMoved", { age: relativeAge(activity.ageMs, locale) });
			case "finished":
				return t("harness.event.boardFinished", { age: relativeAge(activity.ageMs, locale) });
			case "moved-unknown":
				return t("harness.event.boardMovedUnknown");
			case "draft":
				return t("harness.event.boardDraft");
			case "hibernated":
				return t("harness.event.boardHibernated");
			case "other":
				return activity.text;
		}
	};
}

const PRIORITIES = new Set(["P0", "P1", "P2", "P3", "P4"]);

function BoardRows({ rows, caption, projectId, taskId }: { rows: BoardRowView[]; caption: string } & Scope) {
	const t = useT();
	const colors = useStatusColors();
	const activityText = useActivityText();
	const tasks = rows.filter((row): row is Extract<BoardRowView, { kind: "row" }> => row.kind === "row");
	// Columns as wide as their content needs, so the title, the row's main content, gets the rest.
	const refWidth = tasks.some((row) => row.id || row.variant !== null) ? "w-[9.5rem]" : "w-[5.5rem]";
	const whenWidth = tasks.some((row) => row.activity.kind !== "moved" && row.activity.kind !== "finished") ? "w-[8.5rem]" : "w-[6.5rem]";
	return (
		<table className="w-full table-fixed border-separate border-spacing-0 text-xs" data-testid="harness-event-board-rows">
			<caption className="pb-1 text-start text-xs font-semibold text-fg-2">{caption}</caption>
			<colgroup>
				<col className={refWidth} />
				<col className="w-8" />
				<col className="w-[8.5rem] [@container(max-width:46rem)]:w-5" />
				<col />
				<col className={whenWidth} />
			</colgroup>
			<thead className="sr-only">
				<tr>
					<th scope="col">{t("harness.event.boardColTask")}</th>
					<th scope="col">{t("harness.event.boardColPriority")}</th>
					<th scope="col">{t("harness.event.boardColStatus")}</th>
					<th scope="col">{t("harness.event.boardColTitle")}</th>
					<th scope="col">{t("harness.event.boardColWhen")}</th>
				</tr>
			</thead>
			<tbody>
				{rows.map((row, index) => {
					if (row.kind === "line") {
						return (
							<tr key={index}>
								<td colSpan={5} className="whitespace-pre-wrap break-words py-1 font-mono text-fg-3">
									<Refs text={row.text} projectId={projectId} taskId={taskId} />
								</td>
							</tr>
						);
					}
					const status = STATUS_BY_LABEL.get(row.column);
					const statusName = status ? t(statusKey(status)) : row.column;
					return (
						<tr key={index} className="align-baseline [&>td]:border-t [&>td]:border-edge/20 [&>td]:py-1">
							<td className="truncate pe-2" title={row.id ? `${row.ref.slice(1, -1)}${row.variant !== null ? ` v${row.variant}` : ""} (${row.id})` : undefined}>
								<Refs text={row.ref} projectId={projectId} taskId={taskId} />
								{row.variant !== null && <span className="ms-1 rounded bg-fg/10 px-1 text-dense font-semibold text-fg-2">v{row.variant}</span>}
								{row.id && <span className="ms-1 font-mono text-dense text-fg-3">{row.id}</span>}
							</td>
							<td className="pe-2">{PRIORITIES.has(row.priority) ? <PriorityBadge priority={row.priority as TaskPriority} /> : <span className="font-mono">{row.priority}</span>}</td>
							<td className="truncate pe-2 text-fg-2 [@container(max-width:46rem)]:text-clip [@container(max-width:46rem)]:pe-0" title={statusName}>
								{/* A narrow pane keeps only the dot here (hollow for a custom column); the name moves under the title. */}
								<span
									aria-hidden="true"
									className={`me-1.5 size-1.5 rounded-full align-middle ${status ? "inline-block" : "hidden ring-1 ring-inset ring-fg-3 [@container(max-width:46rem)]:inline-block"}`}
									style={status ? { backgroundColor: colors[status] } : undefined}
								/>
								<span className="[@container(max-width:46rem)]:sr-only">{statusName}</span>
							</td>
							<td className="overflow-hidden pe-2" title={row.truncated ? t("harness.event.boardTitleShortened", { title: row.title }) : row.title}>
								<span className="block truncate text-fg">{row.title}</span>
								<span aria-hidden="true" className="hidden truncate text-dense text-fg-3 [@container(max-width:46rem)]:block">
									{statusName}
								</span>
							</td>
							<td className="truncate text-end tabular-nums text-fg-3">{activityText(row.activity)}</td>
						</tr>
					);
				})}
			</tbody>
		</table>
	);
}

function BoardGlyph() {
	return (
		<svg viewBox="0 0 16 16" aria-hidden="true" className="size-3.5 shrink-0 text-fg-3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
			<rect x="2" y="2.5" width="3.5" height="11" rx="1" />
			<rect x="6.75" y="2.5" width="3.5" height="7" rx="1" />
			<rect x="11.5" y="2.5" width="2.5" height="9" rx="1" />
		</svg>
	);
}

function BoardCard({ event, projectId, taskId }: { event: BoardEvent } & Scope) {
	const t = useT();
	const [locale] = useLocale();
	const live = event.liveCount ?? event.live.length;
	const finished = event.finishedCount ?? event.finished.length;
	const time = clockMinute(event.at, locale);
	// A delta board lists only what moved; its counts still describe the whole board, so the summary says what changed.
	const counts = event.since !== null
		? [t.plural("harness.event.boardChanged", event.live.length + event.finished.length + event.omitted)]
		: [t.plural("harness.event.boardLive", live), t.plural("harness.event.boardFinishedCount", finished)];
	const summary = [...counts, ...(time ? [t("harness.event.boardAsOf", { time: time.minute })] : [])].join(" · ");
	const label = t(event.since !== null ? "harness.event.boardChangesLabel" : "harness.event.boardLabel");
	return (
		<EventFrame
			testId="harness-event-board"
			memoryKey={eventToggleKey(taskId, "details", event.raw)}
			label={label}
			lead={
				<>
					<BoardGlyph />
					<span className="text-sm font-semibold text-fg">{label}</span>
				</>
			}
			summary={<span title={time?.full}>{summary}</span>}
		>
			{/* The board is its own query container: the title column, not the pane, decides when the status stacks. */}
			<div className="flex flex-col gap-3 [container-type:inline-size]">
				{event.live.length > 0 && <BoardRows rows={event.live} caption={t.plural("harness.event.boardLiveHeading", event.live.length)} projectId={projectId} taskId={taskId} />}
				{event.finished.length > 0 && <BoardRows rows={event.finished} caption={t.plural("harness.event.boardFinishedHeading", event.finished.length)} projectId={projectId} taskId={taskId} />}
				{event.omitted > 0 && <p className="text-xs text-fg-3">{t.plural("harness.event.boardOmitted", event.omitted)}</p>}
			</div>
			<Original raw={event.raw} taskId={taskId} />
		</EventFrame>
	);
}

/**
 * An agent envelope read out of text, not from dev3's delivery record (review 2575 B1): anyone can type one, so it
 * never gets the traffic card's trust, a coordinator's hue or a role badge, and says it is unverified.
 */
function EnvelopeCard({ event, projectId, taskId }: { event: EnvelopeMessageEvent } & Scope) {
	const t = useT();
	const { from } = event;
	return (
		<article className={`min-w-0 ${HARNESS_MEASURE} rounded-[0.625rem] border-s-[3px] border-edge-active bg-raised/50 px-3 py-2.5`} {...{ [CHAT_SEARCH_ATTR]: "" }} data-testid="harness-envelope-message">
			<h3 className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-fg-2">
				<span className="shrink-0 font-semibold">
					{t("harness.trafficFrom")}{" "}
					{from?.kind === "task" ? <Refs text={from.ref} projectId={projectId} taskId={taskId} /> : from?.kind === "external" ? from.label : "dev3"}
				</span>
				{from?.kind === "task" && from.title && <span className="min-w-0 truncate font-medium">{from.title}</span>}
				{from?.kind === "task" && from.role && <span className="shrink-0 text-fg-3">· {t("harness.event.claimedRole", { role: from.role })}</span>}
				<span className="shrink-0 rounded-full bg-fg/10 px-1.5 py-px text-dense font-semibold uppercase tracking-wide text-fg-3" title={t("harness.event.unverifiedHint")}>
					{t("harness.event.unverified")}
				</span>
				<span className="sr-only">{t("harness.event.unverifiedHint")}</span>
			</h3>
			{event.subject && <p className="mt-1 text-sm font-medium text-fg text-pretty"><Refs text={event.subject} projectId={projectId} taskId={taskId} /></p>}
			<p className="mt-1 whitespace-pre-wrap break-words text-sm text-fg-2">
				<Refs text={event.body} projectId={projectId} taskId={taskId} />
			</p>
			<Original raw={event.raw} taskId={taskId} />
		</article>
	);
}

/** Words a person wrote in one of the task's artifacts: the user's, so they keep the user's card. */
function ArtifactCard({ event, projectId, taskId }: { event: ArtifactMessageEvent } & Scope) {
	const t = useT();
	return (
		<article className={`min-w-0 ${HARNESS_MEASURE} rounded-[0.625rem] border-s-[3px] border-accent bg-accent/[0.07] px-3 py-2.5`} {...{ [CHAT_SEARCH_ATTR]: "" }} data-testid="harness-artifact-message">
			<h3 className="text-xs font-medium text-fg-2">
				{t("harness.event.artifactFrom", { title: event.title })} <span className="text-fg-3">· {t("harness.event.artifactVersion", { version: String(event.version), total: String(event.versionCount) })}</span>
			</h3>
			<p className="mt-1 whitespace-pre-wrap break-words text-sm text-fg">
				<Refs text={event.body} projectId={projectId} taskId={taskId} />
			</p>
		</article>
	);
}

const EXCERPT_CHARS = 120;

function excerptLine(text: string): string {
	const line = text.split("\n").find((each) => each.trim()) ?? "";
	return line.length > EXCERPT_CHARS ? `${line.slice(0, EXCERPT_CHARS - 1)}…` : line;
}

function useReviewAnchorText() {
	const t = useT();
	return (anchor: ReviewAnchorView): string => {
		switch (anchor.kind) {
			case "quote":
				return t("harness.event.reviewOnQuote", { excerpt: excerptLine(anchor.excerpt) });
			case "terminal":
				return t("harness.event.reviewOnTerminal", { excerpt: excerptLine(anchor.excerpt) });
			case "file":
				return anchor.line ? t("harness.event.reviewOnFileLine", { name: anchor.name, line: anchor.line }) : t("harness.event.reviewOnFile", { name: anchor.name });
			case "artifact":
				return t("harness.event.reviewOnArtifact", { title: anchor.title, version: anchor.version, excerpt: excerptLine(anchor.excerpt) });
			case "image":
				return t("harness.event.reviewOnFile", { name: anchor.caption || anchor.name });
			case "video":
				return anchor.time ? t("harness.event.reviewOnVideo", { name: anchor.caption || anchor.name, time: anchor.time }) : t("harness.event.reviewOnFile", { name: anchor.caption || anchor.name });
			case "compare":
				return t("harness.event.reviewOnCompare");
			case "other":
				return excerptLine(anchor.excerpt);
		}
	};
}

/**
 * The user's review comments as they wrote them: what each points at in one line, then the comment, or for a reply the latest messages of its thread. The
 * agent got the whole block — tags, paths and the instructions after it — and Show original has it too.
 */
function ReviewsCard({ event, projectId, taskId }: { event: ReviewsEvent } & Scope) {
	const t = useT();
	const anchorText = useReviewAnchorText();
	return (
		<article className={`min-w-0 ${HARNESS_MEASURE} rounded-[0.625rem] border-s-[3px] border-accent bg-accent/[0.07] px-3 py-2.5`} data-testid="harness-reviews">
			<h3 className="text-xs font-medium text-fg-2">{t.plural("harness.event.reviewsTitle", event.reviews.length)}</h3>
			<ol className="mt-1.5 flex flex-col gap-2.5">
				{event.reviews.map((review, index) => {
					const where = anchorText(review.anchor);
					const by = review.github && review.author ? `${t("harness.event.reviewFromGithub", { author: review.author })} · ` : "";
					return (
						<li key={index} className="min-w-0" {...{ [CHAT_SEARCH_ATTR]: "" }} data-testid="harness-review">
							{(by || where) && (
								<p className="truncate text-xs text-fg-3" title={`${by}${where}`}>
									{by}
									{where}
								</p>
							)}
							{review.comment !== null && (
								<p className="mt-0.5 whitespace-pre-wrap break-words text-sm text-fg">
									<Refs text={review.comment} projectId={projectId} taskId={taskId} />
								</p>
							)}
							{review.replies.map((reply, at) => (
								<p key={at} className="mt-1 whitespace-pre-wrap break-words border-s border-edge ps-2.5 text-sm text-fg-2" data-testid="harness-review-reply">
									<span className="text-fg-3">{reply.author}: </span>
									<Refs text={reply.body} projectId={projectId} taskId={taskId} />
								</p>
							))}
						</li>
					);
				})}
			</ol>
			<Original raw={event.raw} taskId={taskId} />
		</article>
	);
}

/** Who a recognized envelope speaks for in the gutter. */
export function eventGlyph(event: Dev3Event): "dev3" | "peer" | "you" {
	return event.kind === "artifact-message" || event.kind === "reviews" ? "you" : event.kind === "envelope-message" ? "peer" : "dev3";
}

export function Dev3EventRow({ event, projectId, taskId }: { event: Dev3Event } & Scope) {
	switch (event.kind) {
		case "pr-status":
			return <PrStatusCard event={event} projectId={projectId} taskId={taskId} />;
		case "board":
			return <BoardCard event={event} projectId={projectId} taskId={taskId} />;
		case "envelope-message":
			return <EnvelopeCard event={event} projectId={projectId} taskId={taskId} />;
		case "artifact-message":
			return <ArtifactCard event={event} projectId={projectId} taskId={taskId} />;
		case "reviews":
			return <ReviewsCard event={event} projectId={projectId} taskId={taskId} />;
	}
}
