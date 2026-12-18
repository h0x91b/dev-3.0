import { useCallback, useEffect, useRef, useState } from "react";
import type { BranchStatus } from "../../shared/types";
import type { HarnessConversation } from "../../shared/harness-conversation";
import { useT } from "../i18n";
import { api } from "../rpc";
import { runningRunIdOf, useHarnessConversation } from "../harness/useHarnessConversation";
import type { TaskPanelProps } from "./registry";

export const SESSION_PANEL_ID = "builtin:session";

/** How many changed files the panel lists before it says how many more there are. */
export const SESSION_MAX_FILES = 8;

type Decision = "approval" | "question";

/** The pending decision's card in this task's conversation, so a row can bring it into view. */
function decisionCard(taskId: string, kind: Decision): HTMLElement | null {
	const pane = document.querySelector(`[data-task-workspace="${CSS.escape(taskId)}"]`);
	return pane?.querySelector<HTMLElement>(`[data-testid="harness-${kind}"]`) ?? null;
}

export function revealDecision(taskId: string, kind: Decision): void {
	const card = decisionCard(taskId, kind);
	if (!card) return;
	card.scrollIntoView({ block: "center", behavior: "smooth" });
	card.querySelector<HTMLElement>("button:not([disabled]), textarea, input")?.focus({ preventScroll: true });
}

/**
 * A dev3 task's Session tab: what needs the user, whether the agent is busy, and what the
 * branch changed. Read-only. It loads only while it is the tab on screen.
 */
export function SessionPanel({ taskId, task, presentation }: TaskPanelProps) {
	const projectId = task?.projectId;
	if (presentation !== "docked" || !projectId) return null;
	return <SessionBody projectId={projectId} taskId={taskId} />;
}

function SessionBody({ projectId, taskId }: { projectId: string; taskId: string }) {
	const t = useT();
	const { state, live, reload } = useHarnessConversation(projectId, taskId);
	const conversation = state.status === "ready" ? state.conversation : null;
	const running = !!conversation && runningRunIdOf(conversation, live) !== null;
	const files = useBranchFiles(projectId, taskId, running);

	return (
		<div className="h-full min-h-0 overflow-y-auto p-3" data-testid="session-panel">
			<div className="flex flex-col gap-3">
				{state.status === "failed" ? (
					<FailedLine message={t("sessionPanel.loadFailed")} onRetry={() => void reload()} />
				) : (
					<WaitingSection taskId={taskId} conversation={conversation} running={running} />
				)}
				<FilesSection files={files} />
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

function WaitingSection({ taskId, conversation, running }: { taskId: string; conversation: HarnessConversation | null; running: boolean }) {
	const t = useT();
	if (!conversation) {
		return (
			<Section title={t("sessionPanel.waiting")} testId="session-waiting">
				<p className="text-fg-3">{t("sessionPanel.loading")}</p>
			</Section>
		);
	}
	const { approval, question, queued } = conversation;
	const pending = (approval ? 1 : 0) + (question ? 1 : 0);
	const call = approval?.calls.find((c) => c.gated) ?? approval?.calls[0];
	return (
		<Section title={pending > 0 ? t("sessionPanel.waitingCount", { count: String(pending) }) : t("sessionPanel.waiting")} testId="session-waiting">
			{approval && call && (
				<RowLink onClick={() => revealDecision(taskId, "approval")} testId="session-approval">
					<span className="min-w-0 truncate">{t("sessionPanel.approval", { call: call.summary })}</span>
				</RowLink>
			)}
			{question && (
				<RowLink onClick={() => revealDecision(taskId, "question")} testId="session-question">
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

/** The branch's changed files against its base: loaded on show and again whenever a turn ends. */
function useBranchFiles(projectId: string, taskId: string, running: boolean): BranchFiles {
	const [files, setFiles] = useState<BranchFiles>({ status: "loading" });
	const generation = useRef(0);
	const load = useCallback(() => {
		const mine = ++generation.current;
		api.request.getBranchStatus({ projectId, taskId }).then(
			(branch) => mine === generation.current && setFiles({ status: "ready", branch }),
			() => mine === generation.current && setFiles({ status: "failed", retry: load }),
		);
	}, [projectId, taskId]);
	const wasRunning = useRef(running);
	useEffect(() => {
		if (wasRunning.current && !running) load();
		wasRunning.current = running;
	}, [running, load]);
	useEffect(() => {
		setFiles({ status: "loading" });
		load();
		return () => {
			generation.current++;
		};
	}, [load]);
	return files;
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
					<span className="min-w-0 flex-1 truncate font-mono text-xs" title={file.path}>{file.path}</span>
					<Delta insertions={file.insertions} deletions={file.deletions} />
				</p>
			))}
			{more > 0 && <p className="pt-1 text-xs text-fg-3">{t.plural("sessionPanel.moreFiles", more)}</p>}
		</Section>
	);
}
