import { formatTaskRefFor } from "../../shared/task-refs";
import { harnessOwnerTaskId } from "../../shared/harness-chats";
import { type ReactNode, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import PriorityBadge from "../components/PriorityBadge";
import { AwayHistory } from "../harness/AwayList";
import { useSteadyOrder } from "../harness/useSteadyOrder";
import { type BranchStatus, type Project, type Task, resolveTaskCompareBaseBranch } from "../../shared/types";
import type { HarnessComposerAccount, HarnessComposerChoice, HarnessComposerState, HarnessConversation, HarnessUsage } from "../../shared/harness-conversation";
import HarnessAccountName from "../harness/HarnessAccountName";
import { accountOrdinal } from "../harness/model-routes";
import { plainRefs } from "../../shared/task-refs";
import { hasTextRefs, TaskRefText } from "../components/TaskRefText";
import { DEV3_CONVERSATION_TAB } from "../components/TaskTabs";
import { focusHarnessChat } from "../harness/chat-selection";
import { OVER_CONTROL } from "../harness/OptionText";
import { useLocale, useT } from "../i18n";
import type { TaskInlineDiffRequest } from "../components/task-inline-diff";
import { HarnessIcon } from "../harness/HarnessIcon";
import { useVisit } from "../harness/last-seen";
import { formatAway, sinceYouLeft } from "../harness/since-you-left";
import { runningRunIdOf, useHarnessConversation } from "../harness/useHarnessConversation";
import { branchStatusCacheKey, readLatestTaskBranchStatus, subscribeBranchStatusCache, writeCachedBranchStatus } from "../components/task-info-panel/branchStatusCache";
import { BRANCH_STATUS_POLL_TIMEOUT_MS, getDefaultTaskCompareRef, requestBranchStatus } from "../components/task-info-panel/branchStatusRequest";
import { taskHasGitBar } from "../task-header/builtin-git";
import type { TaskPanelProps } from "./registry";
import { FailedLine, Section } from "./panel-cards";
import { APPROVAL_DECISION, focusDecisionCard, PAYMENT_DECISION, questionDecision, showDecision, taskApprovalDecision } from "../harness/DecisionDock";
import { waitingCardText } from "../harness/WaitingLine";
import { useTaskApprovals } from "../harness/task-approvals";
import { revealJobCard, useCoordinatorJobs } from "../harness/JobCard";
import type { CoordinatorJob } from "../../shared/coordinator-jobs";
import { revealWaitingCard, useWaitingCards } from "../harness/waiting-cards";
import type { TaskApproval } from "../../shared/task-approvals";
import type { WaitingCard } from "../../shared/waiting-cards";
import { pendingDecisions, waitingApproval } from "../harness/decision-count";
import { refreshHarnessUsage, useHarnessUsage } from "../harness/usage-live";
import { openTopic, useCoordinatorQuestions } from "../harness/topic-store";
import { coordinatorTopics, questionTopicKey } from "../harness/topics";
import { contextPercent, contextSummary, liveContext } from "../harness/ComposerUsageMeter";
import { formatTokens, formatUsd } from "../harness/composer-commands";
import type { HarnessContextBudgets } from "../../shared/harness-context-budget";
import { useNextHarnessModel } from "../harness/model-lists";

export const SESSION_PANEL_ID = "builtin:session-panel";

/** How many changed files the panel lists before it says how many more there are. */
export const SESSION_MAX_FILES = 8;
/** How many files and subagents "Since you left" names before it only counts the rest. */
export const SINCE_MAX_ROWS = 5;

/** Only one approval is pending at a time; question cards stay as records, so a question is found by its id. */
type Decision = { kind: "approval" } | { kind: "payment" } | { kind: "question"; questionId: string };

/** The pending decision's card in this task's conversation, so a row can bring it into view. */
function decisionCard(taskId: string, decision: Decision): HTMLElement | null {
	const pane = document.querySelector(`[data-task-workspace="${CSS.escape(harnessOwnerTaskId(taskId))}"]`);
	const selector = decision.kind === "approval"
		? `[data-testid="harness-approval"]`
		: decision.kind === "payment" ? `[data-testid="harness-payment"]`
		: `[data-testid="harness-question"][data-question-id="${CSS.escape(decision.questionId)}"]`;
	// The newest match: the same question asked twice shows its record twice.
	const matches = pane?.querySelectorAll<HTMLElement>(selector);
	return matches && matches.length > 0 ? matches[matches.length - 1] : null;
}

/** A dev3 task's joined terminal may cover its conversation: brings it in front. An added chat's is the one selected. */
export function showConversation(taskId: string): void {
	if (harnessOwnerTaskId(taskId) === taskId) flushSync(() => focusHarnessChat(taskId, DEV3_CONVERSATION_TAB));
}

/** Brings the card to the front of the decision dock, or into view where no dock shows it, and focuses the card itself. */
export function revealDecision(taskId: string, decision: Decision): void {
	showConversation(taskId);
	if (showDecision(taskId, decision.kind === "approval" ? APPROVAL_DECISION : decision.kind === "payment" ? PAYMENT_DECISION : questionDecision(decision.questionId))) return;
	const card = decisionCard(taskId, decision);
	if (card) focusDecisionCard(card);
}

/**
 * A dev3 task's Session tab: what needs the user, whether the agent is busy, and what the
 * branch changed. Read-only. It loads only while it is the tab on screen.
 */
export function SessionPanel({ taskId, task, project, presentation, openDiff }: TaskPanelProps) {
	if (presentation !== "docked" || !task) return null;
	return <SessionBody taskId={taskId} task={task} project={project} openDiff={openDiff} />;
}

function SessionBody({ taskId, task, project, openDiff }: { taskId: string; task: Task; project: Project | undefined; openDiff?: (request: TaskInlineDiffRequest) => void }) {
	const t = useT();
	const { state, live, reload } = useHarnessConversation(task.projectId, taskId);
	const conversation = state.status === "ready" ? state.conversation : null;
	const running = !!conversation && runningRunIdOf(conversation, live) !== null;
	const hasGit = !!project && taskHasGitBar(project, task);
	const files = useBranchFiles(task, project, hasGit);
	const openFile = openDiff && project ? (path: string) => openDiff(fileDiffRequest(task, project, path)) : undefined;
	// A pending decision is the one thing to act on, so the summary never pushes it down.
	const cards = useWaitingCards(task.projectId, taskId);
	const asked = useTaskApprovals(task.projectId, taskId);
	const failed = useCoordinatorJobs(task.projectId, taskId).filter((job) => job.state === "failed");
	const waitsOnUser = !!conversation && pendingDecisions(conversation) + cards.length + asked.length + failed.length > 0;
	useCoordinatorQuestions();
	const topics = coordinatorTopics(task, taskId);
	// A coordinator's chat has its two lists for it.
	const since = conversation && !conversation.composer.coordinator && <SinceSection projectId={task.projectId} taskId={taskId} conversation={conversation} files={files} />;

	return (
		<div className="harness-session h-full min-h-0 overflow-y-auto p-4" data-testid="session-panel">
			<div className="flex flex-col gap-3">
				{!waitsOnUser && since}
				{state.status === "failed" ? (
					<FailedLine message={t("sessionPanel.loadFailed")} onRetry={() => void reload()} />
				) : (
					<WaitingSection projectId={task.projectId} taskId={taskId} conversation={conversation} running={running} cards={cards} asked={asked} failed={failed} topics={topics} />
				)}
				{waitsOnUser && since}
				{conversation?.away && <AwayHistory list="news" away={conversation.away} projectId={task.projectId} taskId={taskId} topics={topics} />}
				{conversation?.away && <AwayHistory list="decided" away={conversation.away} projectId={task.projectId} taskId={taskId} topics={topics} />}
				{hasGit && <FilesSection files={files} onOpen={openFile} />}
				{conversation && <UsageSection projectId={task.projectId} taskId={taskId} choice={conversation.composer.choice} budgets={conversation.composer.contextBudgets} accounts={conversation.composer.accounts} mode={conversation.composer.subscription?.mode} />}
			</div>
		</div>
	);
}

/** The branch diff opened on one file, against the compare ref the panel reads its files from. */
function fileDiffRequest(task: Task, project: Project, path: string): TaskInlineDiffRequest {
	const baseBranch = resolveTaskCompareBaseBranch(task, project);
	const compareRef = getDefaultTaskCompareRef(baseBranch, project);
	return { mode: "branch", pinMode: true, compareRef: compareRef || undefined, compareLabel: compareRef || baseBranch, focusFile: path };
}

const ICONS = {
	reply: "message-square-text",
	file: "file-pen-line",
	fork: "bot",
	shield: "shield-question",
	send: "send-horizontal",
	question: "askBubble",
	failed: "triangle-alert",
} as const;

function RowIcon({ name }: { name: keyof typeof ICONS }) {
	return <HarnessIcon name={ICONS[name]} className="mt-[3px] size-3.5 shrink-0 self-start text-fg-3" />;
}

/** One line of a card: an optional glyph, then its content. */
function Row({ icon, testId, children }: { icon?: keyof typeof ICONS; testId?: string; children: React.ReactNode }) {
	return (
		<div className="flex min-w-0 items-center gap-2 py-[3px]" data-testid={testId}>
			{icon && <RowIcon name={icon} />}
			{children}
		</div>
	);
}

const ROW_LINK = "group -mx-1.5 flex min-w-0 items-center gap-2 rounded-md px-1.5 py-[3px] text-left text-accent transition-colors duration-150 hover:bg-raised-hover hover:text-accent-emphasis";
const ROW_FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60";

/** `over`: the content holds chips, so the button is stretched under it instead of around it. */
function RowLink({ onClick, icon, lead, testId, title, label, over = false, children }: { onClick: () => void; icon?: keyof typeof ICONS; /** In the icon's place. */ lead?: React.ReactNode; testId: string; title?: string; label?: string; over?: boolean; children: React.ReactNode }) {
	if (over) {
		return (
			<div className={`relative ${ROW_LINK}`}>
				<button type="button" onClick={onClick} data-testid={testId} title={title} aria-label={label} className={`absolute inset-0 rounded-md ${ROW_FOCUS}`} />
				{icon && <RowIcon name={icon} />}
				{lead}
				<span className={`flex min-w-0 ${OVER_CONTROL}`}>{children}</span>
			</div>
		);
	}
	return (
		<button
			type="button"
			onClick={onClick}
			data-testid={testId}
			title={title}
			aria-label={label}
			className={`${ROW_LINK} ${ROW_FOCUS}`}
		>
			{icon && <RowIcon name={icon} />}
			{lead}
			{children}
		</button>
	);
}

/** A translated sentence with one value set in mono, the way a command reads in the chat. */
function WithCode({ text, code }: { text: (value: string) => string; code: string }) {
	const marker = "\u0000";
	const [before, after = ""] = text(marker).split(marker);
	return (
		<span className="min-w-0 truncate">
			{before}
			<code className="font-mono text-xs">{code}</code>
			{after}
		</span>
	);
}

/** What the agent did while the user was away from this conversation; absent on a first visit or when nothing came. */
function SinceSection({ projectId, taskId, conversation, files: branchFiles }: { projectId: string; taskId: string; conversation: HarnessConversation; files: BranchFiles }) {
	const t = useT();
	const [locale] = useLocale();
	const visit = useVisit(taskId);
	if (!visit?.from || visit.until === undefined) return null;
	const summary = sinceYouLeft(conversation, visit.from.id, visit.until);
	if (!summary) return null;
	const { replies, files, subagents, lastReply, partial } = summary;
	const refs = (text: string) => <TaskRefText text={text} contextProjectId={projectId} taskId={harnessOwnerTaskId(taskId)} pathLinks={false} />;
	const away = formatAway(visit.arrivedAt - visit.from.at, locale);
	const stats = branchFiles.status === "ready" ? branchFiles.branch.diffFileStats : [];
	const moreFiles = Math.max(0, files.length - SINCE_MAX_ROWS);
	const moreSubagents = Math.max(0, subagents.length - SINCE_MAX_ROWS);
	return (
		<Section title={t("sessionPanel.sinceYouLeft", { duration: away })} meta={replies > 1 ? t.plural("sessionPanel.sinceReplies", replies) : undefined} testId="session-since">
			{lastReply && (
				<Row icon="reply">
					<span className="line-clamp-2 min-w-0" data-testid="session-since-reply">{refs(lastReply)}</span>
				</Row>
			)}
			{files.slice(0, SINCE_MAX_ROWS).map((path) => {
				const stat = stats.find((file) => file.path === path);
				return (
					<Row key={path} icon="file">
						<span className="flex min-w-0 flex-1 items-center gap-2" data-testid="session-since-file">
							<FilePath path={path} />
						</span>
						{stat && <Delta insertions={stat.insertions} deletions={stat.deletions} />}
					</Row>
				);
			})}
			{moreFiles > 0 && <MoreLine text={t.plural("sessionPanel.moreFiles", moreFiles)} />}
			{subagents.slice(0, SINCE_MAX_ROWS).map((label, index) => (
				<Row key={index} icon="fork">
					<span className="min-w-0 truncate" data-testid="session-since-subagent">{refs(t("sessionPanel.sinceSubagent", { label }))}</span>
				</Row>
			))}
			{moreSubagents > 0 && <MoreLine text={t.plural("sessionPanel.moreSubagents", moreSubagents)} />}
			{partial && <p className="pt-1 text-xs text-fg-3" data-testid="session-since-partial">{t("sessionPanel.sincePartial")}</p>}
		</Section>
	);
}

/** "+N more", lined up with the rows' text past their glyphs. */
function MoreLine({ text, indent = true }: { text: string; indent?: boolean }) {
	return <p className={`pt-0.5 text-xs text-fg-3 ${indent ? "pl-[22px]" : ""}`}>{text}</p>;
}

function WaitingSection({ projectId, taskId, conversation, running, cards, asked, failed, topics }: { projectId: string; taskId: string; conversation: HarnessConversation | null; running: boolean; cards: readonly WaitingCard[]; asked: readonly TaskApproval[]; failed: readonly CoordinatorJob[]; topics: boolean }) {
	const t = useT();
	const { shown: open, hold } = useSteadyOrder(conversation?.questions.open ?? [], (question) => question.id);
	if (!conversation) {
		return (
			<Section title={t("sessionPanel.waiting")} testId="session-waiting">
				<p className="text-fg-3">{t("sessionPanel.loading")}</p>
			</Section>
		);
	}
	const { queued } = conversation;
	const approval = waitingApproval(conversation);
	const pending = pendingDecisions(conversation) + cards.length + asked.length + failed.length;
	// In the order of the bar above the composer: a permission request runs out, an unsent message waits for good.
	const rowsOf = (kind: WaitingCard["kind"], icon: "shield" | "send") => cards.filter((card) => card.kind === kind).map((card) => (
		<RowLink
			key={card.key}
			icon={icon}
			testId="session-waiting-card"
			title={card.task.title}
			onClick={() => {
				showConversation(taskId);
				revealWaitingCard(taskId, card);
			}}
		>
			<span className="min-w-0 truncate">{waitingCardText(t, card)}{card.task.title && <span className="text-fg-3"> · {card.task.title}</span>}</span>
		</RowLink>
	));
	const call = approval?.calls.find((c) => c.gated) ?? approval?.calls[0];
	return (
		<Section title={pending > 0 ? t("sessionPanel.waitingCount", { count: String(pending) }) : t("sessionPanel.waiting")} testId="session-waiting">
			{rowsOf("permission", "shield")}
			{conversation.composer.payment && (
				<RowLink onClick={() => revealDecision(taskId, { kind: "payment" })} icon="shield" testId="session-payment">
					{t(conversation.composer.payment.declined ? "harness.paymentDeclinedHeading" : "harness.paymentHeading")}
				</RowLink>
			)}
			{approval && call && (
				<RowLink onClick={() => revealDecision(taskId, { kind: "approval" })} icon="shield" testId="session-approval" title={call.summary}>
					<WithCode
						code={call.summary}
						text={(value) => (approval.subagent ? t("sessionPanel.approvalFromSubagent", { label: approval.subagent.label, call: value }) : t("sessionPanel.approval", { call: value }))}
					/>
				</RowLink>
			)}
			{asked.map((each) => (
				<RowLink key={taskApprovalDecision(each)} onClick={() => {
					showConversation(taskId);
					showDecision(taskId, taskApprovalDecision(each));
				}} icon="shield" testId="session-task-approval" title={each.task.title}>
					<span className="min-w-0 truncate">{t("waitingCards.permission", { task: `#${each.task.seq}` })}<span className="text-fg-3"> · {each.task.title}</span></span>
				</RowLink>
			))}
			{failed.map((job) => (
				<RowLink key={job.taskId} onClick={() => {
					showConversation(taskId);
					revealJobCard(job.taskId);
				}} icon="failed" testId="session-job-failed" title={job.title}>
					<span className="min-w-0 truncate">{t("sessionPanel.jobFailed", { task: `#${job.seq}` })}<span className="text-fg-3"> · {job.title}</span></span>
				</RowLink>
			))}
			<div {...hold} className="contents">
			{open.map((question) => (
				<RowLink key={question.id} onClick={() => (topics ? openTopic(taskId, questionTopicKey(question)) : revealDecision(taskId, { kind: "question", questionId: question.id }))} lead={<PriorityBadge priority={question.priority} />} testId="session-question" title={plainRefs(question.question)} {...((question.about || hasTextRefs(question.question)) && { over: true, label: `${t("sessionPanel.answerPrefix")} ${plainRefs(question.question)}` })}>
					<span className="min-w-0 truncate">
						<span className="sr-only">{t("sessionPanel.answerPrefix")} </span>
						{question.coordinator && <span className="text-fg-3">{t("sessionPanel.questionHeld")} </span>}
						<TaskRefText text={question.about ? `${formatTaskRefFor(question.about.seq, question.about.projectId, projectId)} ${question.question}` : question.question} contextProjectId={projectId} taskId={harnessOwnerTaskId(taskId)} pathLinks={false} />
					</span>
				</RowLink>
			))}
			</div>
			{rowsOf("offer", "send")}
			{running && pending === 0 && (
				<p className="flex items-center gap-2 py-[3px]" data-testid="session-running">
					<HarnessIcon name="beadTriangle" className="mx-[3px] size-2 shrink-0 text-accent motion-safe:animate-pulse" />
					{t("sessionPanel.running")}
				</p>
			)}
			{queued > 0 && <p className="py-[3px] text-fg-3" data-testid="session-queued">{t.plural("sessionPanel.queued", queued)}</p>}
			{pending === 0 && open.length === 0 && !running && queued === 0 && <p className="py-[3px] text-fg-3" data-testid="session-idle">{t("sessionPanel.nothingWaiting")}</p>}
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
function FilePath({ path, link = false }: { path: string; link?: boolean }) {
	const slash = path.lastIndexOf("/");
	const dir = slash >= 0 ? path.slice(0, slash + 1) : "";
	const name = path.slice(slash + 1);
	return (
		<span className="flex min-w-0 flex-1 font-mono text-xs" title={path}>
			{dir && <span className={`min-w-0 truncate ${link ? "" : "text-fg-3"}`} style={{ flexShrink: 100 }}>{dir}</span>}
			<span className={`max-w-full flex-shrink-0 truncate ${link ? "" : "text-fg"}`}>{name}</span>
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

function FilesSection({ files, onOpen }: { files: BranchFiles; onOpen?: (path: string) => void }) {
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
			{shown.length === 0 && <p className="py-[3px] text-fg-3">{t("sessionPanel.noFiles")}</p>}
			{shown.map((file) =>
				onOpen ? (
					<RowLink key={file.path} onClick={() => onOpen(file.path)} testId="session-file" title={file.path} label={t("sessionPanel.openFileDiff", { path: file.path, insertions: String(file.insertions), deletions: String(file.deletions) })}>
						<FilePath path={file.path} link />
						<Delta insertions={file.insertions} deletions={file.deletions} />
					</RowLink>
				) : (
					<Row key={file.path} testId="session-file">
						<FilePath path={file.path} />
						<Delta insertions={file.insertions} deletions={file.deletions} />
					</Row>
				),
			)}
			{more > 0 && <MoreLine text={t.plural("sessionPanel.moreFiles", more)} indent={false} />}
		</Section>
	);
}

/** At this share used, of the window or up to compaction, the bar turns red, as the composer's meter does. */
const CONTEXT_DANGER_PERCENT = 90;

const totalTokens = (usage: HarnessUsage) => usage.tokens.input + usage.tokens.output + usage.tokens.cacheRead + usage.tokens.cacheWrite;

function UsageRow({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
	return (
		<div className="flex items-baseline justify-between gap-3 py-[3px]">
			<dt className="flex-shrink-0 text-fg-2">{label}</dt>
			<dd className="min-w-0 text-end tabular-nums text-fg">
				<span className="block break-words text-pretty">{value}</span>
				{hint && <span className="mt-0.5 block text-xs text-fg-muted text-pretty">{hint}</span>}
			</dd>
		</div>
	);
}

/**
 * What the session used, from the same live store as the composer's meter, so the two never disagree.
 * Absent until a reply has spent anything; a failed read with nothing to show says so, with Retry.
 */
function UsageSection({ projectId, taskId, choice, budgets, accounts, mode }: { projectId: string; taskId: string; choice: HarnessComposerChoice | null; budgets: HarnessContextBudgets | undefined; accounts: HarnessComposerAccount[] | undefined; mode: NonNullable<HarnessComposerState["subscription"]>["mode"] | undefined }) {
	const t = useT();
	const { usage, error } = useHarnessUsage(projectId, taskId, choice?.accountId ?? null);
	const model = useNextHarnessModel(choice, budgets, accounts);
	if (!usage) {
		if (!error) return null;
		return (
			<Section title={t("sessionPanel.usage")} testId="session-usage">
				<FailedLine message={t("sessionPanel.usageFailed")} onRetry={() => void refreshHarnessUsage(projectId, taskId)} />
			</Section>
		);
	}
	if (usage.replies === 0) return null;
	const payer = accounts?.find(({ id }) => id === choice?.accountId);
	const percent = contextPercent(usage, model);
	const cost = usage.costUsd != null ? `$${formatUsd(usage.costUsd)}` : null;
	const context = contextSummary(t, usage, model);
	return (
		<Section title={t("sessionPanel.usage")} testId="session-usage">
			{percent !== null && (
				<div
					role="meter"
					aria-label={t("harness.sessionContext")}
					aria-valuemin={0}
					aria-valuemax={100}
					aria-valuenow={percent}
					aria-valuetext={context}
					className="mb-2 mt-0.5 h-1.5 overflow-hidden rounded-full bg-edge/45"
					data-testid="session-usage-bar"
				>
					<div className={`h-full rounded-full transition-[width] duration-300 ease-out ${percent >= CONTEXT_DANGER_PERCENT ? "bg-danger" : "bg-accent"}`} style={{ width: `${percent}%` }} />
				</div>
			)}
			<dl className="flex flex-col">
				{payer && <UsageRow label={t("harness.account")} value={<HarnessAccountName account={payer} provider={model?.provider} ordinal={accountOrdinal(accounts ?? [], payer, model?.provider)} />} />}
				{mode && payer && <UsageRow label={t("sessionPanel.usageChosen")} value={t(mode === "auto" ? "sessionPanel.usageByAuto" : mode === "key" ? "sessionPanel.usageByKey" : "sessionPanel.usageByHand")} />}
				<UsageRow label={t("harness.sessionContext")} value={context} hint={liveContext(usage)?.estimated ? t("harness.sessionContextEstimated") : undefined} />
				<UsageRow label={t("sessionPanel.usageTokens")} value={formatTokens(totalTokens(usage))} />
				{/* A subscription with no priced call costs nothing to show: the row goes, as the composer's meter drops it. */}
				{cost !== null && <UsageRow label={t("sessionPanel.usageCost")} value={usage.subscription ? t("harness.sessionCostPartial", { cost }) : cost} />}
			</dl>
		</Section>
	);
}
