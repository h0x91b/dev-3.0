import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { type BranchStatus, type Project, type Task, resolveTaskCompareBaseBranch } from "../../shared/types";
import type { HarnessApproval, HarnessConversation } from "../../shared/harness-conversation";
import { useLocale, useT } from "../i18n";
import { useVisit } from "../harness/last-seen";
import { formatAway, sinceYouLeft } from "../harness/since-you-left";
import { runningRunIdOf, useHarnessConversation } from "../harness/useHarnessConversation";
import { branchStatusCacheKey, readLatestTaskBranchStatus, subscribeBranchStatusCache, writeCachedBranchStatus } from "../components/task-info-panel/branchStatusCache";
import { BRANCH_STATUS_POLL_TIMEOUT_MS, getDefaultTaskCompareRef, requestBranchStatus } from "../components/task-info-panel/branchStatusRequest";
import { taskHasGitBar } from "../task-header/builtin-git";
import type { TaskPanelProps } from "./registry";
import { APPROVAL_DECISION, focusDecisionCard, questionDecision, showDecision } from "../harness/DecisionDock";

export const SESSION_PANEL_ID = "builtin:session-panel";

/** How many changed files the panel lists before it says how many more there are. */
export const SESSION_MAX_FILES = 8;
/** How many files and subagents "Since you left" names before it only counts the rest. */
export const SINCE_MAX_ROWS = 5;

/** Only one approval is pending at a time; question cards stay as records, so a question is found by its call. */
type Decision = { kind: "approval" } | { kind: "question"; toolCallId: string };

/** The pending decision's card in this task's conversation, so a row can bring it into view. */
function decisionCard(taskId: string, decision: Decision): HTMLElement | null {
	const pane = document.querySelector(`[data-task-workspace="${CSS.escape(taskId)}"]`);
	const selector = decision.kind === "approval"
		? `[data-testid="harness-approval"]`
		: `[data-testid="harness-question"][data-tool-call-id="${CSS.escape(decision.toolCallId)}"]`;
	// The newest match: a provider that reuses a call id in a later turn must not send focus to the old card.
	const matches = pane?.querySelectorAll<HTMLElement>(selector);
	return matches && matches.length > 0 ? matches[matches.length - 1] : null;
}

/** Brings the card to the front of the decision dock, or into view where no dock shows it, and focuses the card itself. */
export function revealDecision(taskId: string, decision: Decision): void {
	if (showDecision(taskId, decision.kind === "approval" ? APPROVAL_DECISION : questionDecision(decision.toolCallId))) return;
	const card = decisionCard(taskId, decision);
	if (card) focusDecisionCard(card);
}

/** An expired batch has no Run left: it is a record in the stream, not something to act on. */
function waitingApproval(conversation: HarnessConversation): HarnessApproval | null {
	return conversation.approval && !conversation.approval.expired ? conversation.approval : null;
}

/**
 * A dev3 task's Session tab: what needs the user, whether the agent is busy, and what the
 * branch changed. Read-only. It loads only while it is the tab on screen.
 */
export function SessionPanel({ task, project, presentation }: TaskPanelProps) {
	if (presentation !== "docked" || !task) return null;
	return <SessionBody task={task} project={project} />;
}

function SessionBody({ task, project }: { task: Task; project: Project | undefined }) {
	const t = useT();
	const { state, live, reload } = useHarnessConversation(task.projectId, task.id);
	const conversation = state.status === "ready" ? state.conversation : null;
	const running = !!conversation && runningRunIdOf(conversation, live) !== null;
	const hasGit = !!project && taskHasGitBar(project, task);
	const files = useBranchFiles(task, project, hasGit);
	// A pending decision is the one thing to act on, so the summary never pushes it down.
	const waitsOnUser = !!conversation && (!!waitingApproval(conversation) || !!conversation.question);
	const since = conversation && <SinceSection taskId={task.id} conversation={conversation} />;

	return (
		<div className="h-full min-h-0 overflow-y-auto p-3" data-testid="session-panel">
			<div className="flex flex-col gap-3">
				{!waitsOnUser && since}
				{state.status === "failed" ? (
					<FailedLine message={t("sessionPanel.loadFailed")} onRetry={() => void reload()} />
				) : (
					<WaitingSection taskId={task.id} conversation={conversation} running={running} />
				)}
				{waitsOnUser && since}
				{hasGit && <FilesSection files={files} />}
			</div>
		</div>
	);
}

function Section({ title, testId, children }: { title: string; testId: string; children: React.ReactNode }) {
	return (
		<section className="rounded-xl border border-edge/60 bg-base/40 px-3.5 py-3" data-testid={testId}>
			<h3 className="mb-2 text-micro font-bold uppercase tracking-[0.07em] text-fg-3">{title}</h3>
			<div className="flex flex-col gap-1 text-sm-plus text-fg-2">{children}</div>
		</section>
	);
}

function FailedLine({ message, onRetry }: { message: string; onRetry: () => void }) {
	const t = useT();
	return (
		<p className="flex items-center gap-2 text-xs text-fg-3" role="status">
			<span className="min-w-0 flex-1 truncate">{message}</span>
			<button type="button" onClick={onRetry} className="shrink-0 rounded-md px-1.5 py-0.5 text-accent hover:text-accent-emphasis focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60">
				{t("sessionPanel.retry")}
			</button>
		</p>
	);
}

function RowLink({ onClick, testId, children }: { onClick: () => void; testId: string; children: React.ReactNode }) {
	return (
		<button
			type="button"
			onClick={onClick}
			data-testid={testId}
			className="-mx-1.5 flex min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-left text-accent hover:bg-raised-hover hover:text-accent-emphasis focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
		>
			{children}
		</button>
	);
}

/** What the agent did while the user was away from this conversation; absent on a first visit or when nothing came. */
function SinceSection({ taskId, conversation }: { taskId: string; conversation: HarnessConversation }) {
	const t = useT();
	const [locale] = useLocale();
	const visit = useVisit(taskId);
	if (!visit?.from || visit.until === undefined) return null;
	const summary = sinceYouLeft(conversation, visit.from.id, visit.until);
	if (!summary) return null;
	const { replies, files, subagents, lastReply, partial } = summary;
	const away = formatAway(visit.arrivedAt - visit.from.at, locale);
	const counts = [
		replies > 0 && t.plural("sessionPanel.sinceReplies", replies),
		files.length > 0 && t.plural("sessionPanel.sinceFiles", files.length),
	].filter(Boolean).join(" · ");
	const moreFiles = Math.max(0, files.length - SINCE_MAX_ROWS);
	const moreSubagents = Math.max(0, subagents.length - SINCE_MAX_ROWS);
	return (
		<Section title={t("sessionPanel.sinceYouLeft", { duration: away })} testId="session-since">
			{lastReply && <p className="line-clamp-2 py-0.5 text-fg" data-testid="session-since-reply">{lastReply}</p>}
			{counts && <p className="py-0.5 text-fg-3">{counts}</p>}
			{files.slice(0, SINCE_MAX_ROWS).map((path) => (
				<p key={path} className="flex min-w-0 items-center gap-2 py-0.5" data-testid="session-since-file">
					<FilePath path={path} />
				</p>
			))}
			{moreFiles > 0 && <p className="text-xs text-fg-3">{t.plural("sessionPanel.moreFiles", moreFiles)}</p>}
			{subagents.slice(0, SINCE_MAX_ROWS).map((label, index) => (
				<p key={index} className="min-w-0 truncate py-0.5" data-testid="session-since-subagent">{t("sessionPanel.sinceSubagent", { label })}</p>
			))}
			{moreSubagents > 0 && <p className="text-xs text-fg-3">{t.plural("sessionPanel.moreSubagents", moreSubagents)}</p>}
			{partial && <p className="text-xs text-fg-3" data-testid="session-since-partial">{t("sessionPanel.sincePartial")}</p>}
		</Section>
	);
}

function WaitingSection({ taskId, conversation, running }: { taskId: string; conversation: HarnessConversation | null; running: boolean }) {
	const t = useT();
	if (!conversation) {
		return (
			<Section title={t("sessionPanel.waiting")} testId="session-waiting">
				<p className="text-fg-3">{t("sessionPanel.loading")}</p>
			</Section>
		);
	}
	const { question, queued } = conversation;
	const approval = waitingApproval(conversation);
	const pending = (approval ? 1 : 0) + (question ? 1 : 0);
	const call = approval?.calls.find((c) => c.gated) ?? approval?.calls[0];
	return (
		<Section title={pending > 0 ? t("sessionPanel.waitingCount", { count: String(pending) }) : t("sessionPanel.waiting")} testId="session-waiting">
			{approval && call && (
				<RowLink onClick={() => revealDecision(taskId, { kind: "approval" })} testId="session-approval">
					<span className="min-w-0 truncate">
						{approval.subagent ? t("sessionPanel.approvalFromSubagent", { label: approval.subagent.label, call: call.summary }) : t("sessionPanel.approval", { call: call.summary })}
					</span>
				</RowLink>
			)}
			{question && (
				<RowLink onClick={() => revealDecision(taskId, { kind: "question", toolCallId: question.toolCallId })} testId="session-question">
					<span className="min-w-0 truncate">{t("sessionPanel.question", { question: question.question })}</span>
				</RowLink>
			)}
			{running && pending === 0 && (
				<p className="flex items-center gap-2 py-1" data-testid="session-running">
					<span aria-hidden="true" className="h-2 w-2 flex-shrink-0 rounded-full bg-accent motion-safe:animate-pulse" />
					{t("sessionPanel.running")}
				</p>
			)}
			{queued > 0 && <p className="py-1 text-fg-3" data-testid="session-queued">{t.plural("sessionPanel.queued", queued)}</p>}
			{pending === 0 && !running && queued === 0 && <p className="py-1 text-fg-3" data-testid="session-idle">{t("sessionPanel.nothingWaiting")}</p>}
		</Section>
	);
}

type BranchFiles = { status: "loading" } | { status: "failed"; retry: () => void } | { status: "ready"; branch: BranchStatus };

/**
 * The branch's changes as the task header last read them (same compare ref, same poll), so the two
 * never disagree and nothing polls twice. Only with nothing read yet does it ask once, the header's way.
 */
function useBranchFiles(task: Task, project: Project | undefined, hasGit: boolean): BranchFiles {
	const cached = useSyncExternalStore(subscribeBranchStatusCache, () => readLatestTaskBranchStatus(task.id));
	const [failed, setFailed] = useState(false);
	const [attempt, setAttempt] = useState(0);
	const generation = useRef(0);
	const needsFetch = !cached && hasGit;
	useEffect(() => {
		if (!needsFetch || !project) return;
		const mine = ++generation.current;
		setFailed(false);
		const compareRef = getDefaultTaskCompareRef(resolveTaskCompareBaseBranch(task, project), project);
		requestBranchStatus({ projectId: task.projectId, taskId: task.id, compareRef: compareRef || undefined }, BRANCH_STATUS_POLL_TIMEOUT_MS).then(
			(status) => mine === generation.current && writeCachedBranchStatus(branchStatusCacheKey(task.id, compareRef), status),
			() => mine === generation.current && setFailed(true),
		);
		return () => {
			generation.current++;
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps -- one ask per task, project and retry
	}, [needsFetch, task.id, project?.id, attempt]);
	const retry = useCallback(() => setAttempt((n) => n + 1), []);
	if (cached) return { status: "ready", branch: cached };
	return failed ? { status: "failed", retry } : { status: "loading" };
}

/** A path as its file name, with the folder before it muted and cut first when the row is short. */
function FilePath({ path }: { path: string }) {
	const slash = path.lastIndexOf("/");
	const dir = slash >= 0 ? path.slice(0, slash + 1) : "";
	const name = path.slice(slash + 1);
	return (
		<span className="flex min-w-0 flex-1 font-mono text-xs" title={path}>
			{dir && <span className="min-w-0 truncate text-fg-3" style={{ flexShrink: 100 }}>{dir}</span>}
			<span className="max-w-full flex-shrink-0 truncate text-fg">{name}</span>
		</span>
	);
}

function Delta({ insertions, deletions }: { insertions: number; deletions: number }) {
	return (
		<span className="flex-shrink-0 font-mono text-xs tabular-nums">
			<span className="text-success">+{insertions}</span> <span className="text-danger">−{deletions}</span>
		</span>
	);
}

function FilesSection({ files }: { files: BranchFiles }) {
	const t = useT();
	if (files.status === "loading") {
		return (
			<Section title={t("sessionPanel.files")} testId="session-files">
				<p className="text-fg-3">{t("sessionPanel.loading")}</p>
			</Section>
		);
	}
	if (files.status === "failed") {
		return (
			<Section title={t("sessionPanel.files")} testId="session-files">
				<FailedLine message={t("sessionPanel.filesFailed")} onRetry={files.retry} />
			</Section>
		);
	}
	const { diffFileStats, diffFiles } = files.branch;
	const shown = diffFileStats.slice(0, SESSION_MAX_FILES);
	const more = Math.max(0, diffFiles - shown.length);
	return (
		<Section title={diffFiles > 0 ? t("sessionPanel.filesCount", { count: String(diffFiles) }) : t("sessionPanel.files")} testId="session-files">
			{shown.length === 0 && <p className="py-1 text-fg-3">{t("sessionPanel.noFiles")}</p>}
			{shown.map((file) => (
				<p key={file.path} className="flex min-w-0 items-center gap-2 py-0.5" data-testid="session-file">
					<FilePath path={file.path} />
					<Delta insertions={file.insertions} deletions={file.deletions} />
				</p>
			))}
			{more > 0 && <p className="pt-1 text-xs text-fg-3">{t.plural("sessionPanel.moreFiles", more)}</p>}
		</Section>
	);
}
