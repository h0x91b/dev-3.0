import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { type BranchStatus, type Project, type Task, resolveTaskCompareBaseBranch } from "../../shared/types";
import type { HarnessComposerChoice, HarnessConversation, HarnessModelOption, HarnessUsage } from "../../shared/harness-conversation";
import { useLocale, useT } from "../i18n";
import type { TaskInlineDiffRequest } from "../components/task-inline-diff";
import { useVisit } from "../harness/last-seen";
import { formatAway, sinceYouLeft } from "../harness/since-you-left";
import { runningRunIdOf, useHarnessConversation } from "../harness/useHarnessConversation";
import { branchStatusCacheKey, readLatestTaskBranchStatus, subscribeBranchStatusCache, writeCachedBranchStatus } from "../components/task-info-panel/branchStatusCache";
import { BRANCH_STATUS_POLL_TIMEOUT_MS, getDefaultTaskCompareRef, requestBranchStatus } from "../components/task-info-panel/branchStatusRequest";
import { taskHasGitBar } from "../task-header/builtin-git";
import type { TaskPanelProps } from "./registry";
import { APPROVAL_DECISION, focusDecisionCard, questionDecision, showDecision } from "../harness/DecisionDock";
import { pendingDecisions, waitingApproval } from "../harness/decision-count";
import { refreshHarnessUsage, useHarnessUsage } from "../harness/usage-live";
import { contextPercent } from "../harness/ComposerUsageMeter";
import { formatTokens, formatUsd } from "../harness/composer-commands";
import { api } from "../rpc";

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

/**
 * A dev3 task's Session tab: what needs the user, whether the agent is busy, and what the
 * branch changed. Read-only. It loads only while it is the tab on screen.
 */
export function SessionPanel({ task, project, presentation, openDiff }: TaskPanelProps) {
	if (presentation !== "docked" || !task) return null;
	return <SessionBody task={task} project={project} openDiff={openDiff} />;
}

function SessionBody({ task, project, openDiff }: { task: Task; project: Project | undefined; openDiff?: (request: TaskInlineDiffRequest) => void }) {
	const t = useT();
	const { state, live, reload } = useHarnessConversation(task.projectId, task.id);
	const conversation = state.status === "ready" ? state.conversation : null;
	const running = !!conversation && runningRunIdOf(conversation, live) !== null;
	const hasGit = !!project && taskHasGitBar(project, task);
	const files = useBranchFiles(task, project, hasGit);
	const openFile = openDiff && project ? (path: string) => openDiff(fileDiffRequest(task, project, path)) : undefined;
	// A pending decision is the one thing to act on, so the summary never pushes it down.
	const waitsOnUser = !!conversation && (!!waitingApproval(conversation) || !!conversation.question);
	const since = conversation && <SinceSection taskId={task.id} conversation={conversation} files={files} />;

	return (
		<div className="h-full min-h-0 overflow-y-auto p-4" data-testid="session-panel">
			<div className="flex flex-col gap-3">
				{!waitsOnUser && since}
				{state.status === "failed" ? (
					<FailedLine message={t("sessionPanel.loadFailed")} onRetry={() => void reload()} />
				) : (
					<WaitingSection taskId={task.id} conversation={conversation} running={running} />
				)}
				{waitsOnUser && since}
				{hasGit && <FilesSection files={files} onOpen={openFile} />}
				{conversation && <UsageSection projectId={task.projectId} taskId={task.id} choice={conversation.composer.choice} />}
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

function Section({ title, meta, testId, children }: { title: string; meta?: string; testId: string; children: React.ReactNode }) {
	return (
		<section className="rounded-xl bg-base/50 px-3.5 py-3 shadow-[0_0_0_1px_rgb(var(--border-default)/0.55)]" data-testid={testId}>
			<div className="mb-2 flex items-baseline gap-2">
				<h3 className="min-w-0 flex-1 truncate text-micro font-bold uppercase tracking-[0.07em] text-fg-2">{title}</h3>
				{meta && <span className="flex-shrink-0 text-micro text-fg-3">{meta}</span>}
			</div>
			<div className="flex flex-col text-sm-plus text-fg">{children}</div>
		</section>
	);
}

const ICONS = {
	reply: <path d="M2.5 3.5h11v7.5H8l-3 2.5V11H2.5z" />,
	file: <><path d="M4 1.8h5l3 3v9.4H4z" /><path d="M9 1.8v3h3" /></>,
	fork: <><circle cx="4" cy="3.5" r="1.5" /><circle cx="12" cy="3.5" r="1.5" /><circle cx="8" cy="12.5" r="1.5" /><path d="M4 5v1c0 2 4 2.2 4 5M12 5v1c0 2-4 2.2-4 5" /></>,
	shield: <><path d="M8 1.8l5 2v4c0 3.2-2.2 5.4-5 6.4-2.8-1-5-3.2-5-6.4v-4z" /><path d="M8 5.5v3M8 10.5v.01" /></>,
	question: <><circle cx="8" cy="8" r="6.2" /><path d="M6.3 6.2a1.8 1.8 0 1 1 2.5 1.7c-.5.2-.8.6-.8 1.1v.4M8 11.4v.01" /></>,
} as const;

/** A row's leading glyph, 14 px on the text's first line. */
function RowIcon({ name }: { name: keyof typeof ICONS }) {
	return (
		<svg aria-hidden="true" viewBox="0 0 16 16" className="mt-[3px] h-3.5 w-3.5 flex-shrink-0 self-start text-fg-3" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
			{ICONS[name]}
		</svg>
	);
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

function RowLink({ onClick, icon, testId, title, label, children }: { onClick: () => void; icon?: keyof typeof ICONS; testId: string; title?: string; label?: string; children: React.ReactNode }) {
	return (
		<button
			type="button"
			onClick={onClick}
			data-testid={testId}
			title={title}
			aria-label={label}
			className="group -mx-1.5 flex min-w-0 items-center gap-2 rounded-md px-1.5 py-[3px] text-left text-accent transition-colors duration-150 hover:bg-raised-hover hover:text-accent-emphasis focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
		>
			{icon && <RowIcon name={icon} />}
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
function SinceSection({ taskId, conversation, files: branchFiles }: { taskId: string; conversation: HarnessConversation; files: BranchFiles }) {
	const t = useT();
	const [locale] = useLocale();
	const visit = useVisit(taskId);
	if (!visit?.from || visit.until === undefined) return null;
	const summary = sinceYouLeft(conversation, visit.from.id, visit.until);
	if (!summary) return null;
	const { replies, files, subagents, lastReply, partial } = summary;
	const away = formatAway(visit.arrivedAt - visit.from.at, locale);
	const stats = branchFiles.status === "ready" ? branchFiles.branch.diffFileStats : [];
	const moreFiles = Math.max(0, files.length - SINCE_MAX_ROWS);
	const moreSubagents = Math.max(0, subagents.length - SINCE_MAX_ROWS);
	return (
		<Section title={t("sessionPanel.sinceYouLeft", { duration: away })} meta={replies > 1 ? t.plural("sessionPanel.sinceReplies", replies) : undefined} testId="session-since">
			{lastReply && (
				<Row icon="reply">
					<span className="line-clamp-2 min-w-0" data-testid="session-since-reply">{lastReply}</span>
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
					<span className="min-w-0 truncate" data-testid="session-since-subagent">{t("sessionPanel.sinceSubagent", { label })}</span>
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
	const pending = pendingDecisions(conversation);
	const call = approval?.calls.find((c) => c.gated) ?? approval?.calls[0];
	return (
		<Section title={pending > 0 ? t("sessionPanel.waitingCount", { count: String(pending) }) : t("sessionPanel.waiting")} testId="session-waiting">
			{approval && call && (
				<RowLink onClick={() => revealDecision(taskId, { kind: "approval" })} icon="shield" testId="session-approval" title={call.summary}>
					<WithCode
						code={call.summary}
						text={(value) => (approval.subagent ? t("sessionPanel.approvalFromSubagent", { label: approval.subagent.label, call: value }) : t("sessionPanel.approval", { call: value }))}
					/>
				</RowLink>
			)}
			{question && (
				<RowLink onClick={() => revealDecision(taskId, { kind: "question", toolCallId: question.toolCallId })} icon="question" testId="session-question" title={question.question}>
					<span className="min-w-0 truncate">
						<span className="sr-only">{t("sessionPanel.answerPrefix")} </span>
						{question.question}
					</span>
				</RowLink>
			)}
			{running && pending === 0 && (
				<p className="flex items-center gap-2 py-[3px]" data-testid="session-running">
					<span aria-hidden="true" className="mx-[3px] h-2 w-2 flex-shrink-0 rounded-full bg-accent motion-safe:animate-pulse" />
					{t("sessionPanel.running")}
				</p>
			)}
			{queued > 0 && <p className="py-[3px] text-fg-3" data-testid="session-queued">{t.plural("sessionPanel.queued", queued)}</p>}
			{pending === 0 && !running && queued === 0 && <p className="py-[3px] text-fg-3" data-testid="session-idle">{t("sessionPanel.nothingWaiting")}</p>}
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
					<RowLink key={file.path} onClick={() => onOpen(file.path)} testId="session-file" title={t("sessionPanel.openFileDiff", { path: file.path, insertions: String(file.insertions), deletions: String(file.deletions) })} label={t("sessionPanel.openFileDiff", { path: file.path, insertions: String(file.insertions), deletions: String(file.deletions) })}>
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

/** At this share of the window used the bar turns red, as the composer's meter does. */
const CONTEXT_DANGER_PERCENT = 90;

/** Each account's model list, read once per app session: the card needs only the next turn's context window. */
const modelLists = new Map<string, Promise<HarnessModelOption[]>>();

function readModels(accountId: string): Promise<HarnessModelOption[]> {
	const cached = modelLists.get(accountId);
	if (cached) return cached;
	const list = api.request.listHarnessModels({ accountId });
	modelLists.set(accountId, list);
	// A failed read is asked again next time.
	list.catch(() => {
		if (modelLists.get(accountId) === list) modelLists.delete(accountId);
	});
	return list;
}

function useContextWindow(choice: HarnessComposerChoice | null): number | undefined {
	const [models, setModels] = useState<HarnessModelOption[] | null>(null);
	const accountId = choice?.accountId ?? null;
	useEffect(() => {
		setModels(null);
		if (!accountId) return;
		let live = true;
		readModels(accountId).then((next) => live && setModels(next), () => {});
		return () => {
			live = false;
		};
	}, [accountId]);
	// The model the next turn runs: the pick, else the launch default, which the list puts first (as the composer does).
	const model = choice?.model ? models?.find((option) => option.provider === choice.model?.provider && option.id === choice.model?.id) : models?.[0];
	return model?.contextWindow;
}

/** Tests start from an empty model cache. */
export function _resetSessionModelLists(): void {
	modelLists.clear();
}

const totalTokens = (usage: HarnessUsage) => usage.tokens.input + usage.tokens.output + usage.tokens.cacheRead + usage.tokens.cacheWrite;

function UsageRow({ label, value }: { label: string; value: string }) {
	return (
		<div className="flex items-baseline justify-between gap-3 py-[3px]">
			<dt className="flex-shrink-0 text-fg-2">{label}</dt>
			<dd className="min-w-0 truncate text-end tabular-nums text-fg" title={value}>{value}</dd>
		</div>
	);
}

/**
 * What the session used, from the same live store as the composer's meter, so the two never disagree.
 * Absent until a reply has spent anything; a failed read with nothing to show says so, with Retry.
 */
function UsageSection({ projectId, taskId, choice }: { projectId: string; taskId: string; choice: HarnessComposerChoice | null }) {
	const t = useT();
	const { usage, error } = useHarnessUsage(projectId, taskId, choice?.accountId ?? null);
	const contextWindow = useContextWindow(choice);
	if (!usage) {
		if (!error) return null;
		return (
			<Section title={t("sessionPanel.usage")} testId="session-usage">
				<FailedLine message={t("sessionPanel.usageFailed")} onRetry={() => void refreshHarnessUsage(projectId, taskId)} />
			</Section>
		);
	}
	if (usage.replies === 0) return null;
	const percent = contextPercent(usage, contextWindow);
	const left = percent === null ? null : 100 - percent;
	const cost = usage.costUsd != null ? `$${formatUsd(usage.costUsd)}` : null;
	const context =
		usage.contextTokens === null
			? t("harness.sessionContextUnknown")
			: contextWindow && left !== null
				? t("harness.sessionContextOf", { used: formatTokens(usage.contextTokens), window: formatTokens(contextWindow), percent: String(left) })
				: formatTokens(usage.contextTokens);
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
				<UsageRow label={t("harness.sessionContext")} value={context} />
				<UsageRow label={t("sessionPanel.usageTokens")} value={formatTokens(totalTokens(usage))} />
				{(cost !== null || usage.subscription) && (
					<UsageRow label={t("sessionPanel.usageCost")} value={cost === null ? t("harness.sessionCostSubscription") : usage.subscription ? t("harness.sessionCostPartial", { cost }) : cost} />
				)}
			</dl>
		</Section>
	);
}
