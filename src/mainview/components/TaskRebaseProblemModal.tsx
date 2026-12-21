import { createPortal } from "react-dom";
import type { TaskRebaseOutcome } from "../../shared/types";
import { useT } from "../i18n";
import { useFocusTrap } from "../utils/useFocusTrap";
import { useEscapeKey } from "../hooks/useEscapeKey";
import { RescanIcon } from "./HeaderIcons";

/**
 * Everything Rebase can leave that the user has to act on. A clean rebase or abort never opens this.
 * `agent-unavailable`: conflicts were predicted, but no agent could take the handoff, so the
 * direct rebase is offered — it runs only on the user's click and pauses on the conflicts.
 */
export type TaskRebaseProblem =
	| Extract<TaskRebaseOutcome, { kind: "paused" | "refused" | "changed" }>
	| { kind: "error"; error: string }
	| { kind: "agent-unavailable" };

export type TaskRebaseAction = "rebase" | "continue" | "abort";

interface TaskRebaseProblemModalProps {
	problem: TaskRebaseProblem;
	busy: TaskRebaseAction | null;
	onRetry: () => void;
	onContinue: () => void;
	onAbort: () => void;
	onClose: () => void;
}

const BUTTON_SHAPE = "px-4 py-2 text-sm font-medium border rounded-xl transition-colors disabled:opacity-50 disabled:cursor-not-allowed";
const SECONDARY_BUTTON = `${BUTTON_SHAPE} text-fg-2 hover:text-fg bg-elevated hover:bg-elevated-hover border-edge`;
const DANGER_BUTTON = `${BUTTON_SHAPE} text-danger bg-elevated hover:bg-danger/10 border-danger/40`;
const PRIMARY_BUTTON = "header-anim px-4 py-2 text-sm font-medium text-white bg-accent-fill hover:bg-accent-fill-hover rounded-xl transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2";

/**
 * The task Rebase's only popup, shaped like the project Pull's error modal: it
 * opens when git refused, failed, or paused on conflicts — never on success.
 */
function TaskRebaseProblemModal({ problem, busy, onRetry, onContinue, onAbort, onClose }: TaskRebaseProblemModalProps) {
	const t = useT();
	const trapRef = useFocusTrap<HTMLDivElement>();
	useEscapeKey(onClose);

	const title = {
		paused: t("infoPanel.rebasePausedTitle"),
		refused: t("infoPanel.rebaseRefusedTitle"),
		changed: t("infoPanel.rebaseChangedTitle"),
		error: t("infoPanel.rebaseErrorTitle"),
		"agent-unavailable": t("infoPanel.rebaseNoAgentTitle"),
	}[problem.kind];
	const lead = problem.kind === "paused"
		? t("infoPanel.rebasePausedLead")
		: problem.kind === "refused"
			? t("infoPanel.rebaseRefusedLead")
			: problem.kind === "changed"
				? t("infoPanel.rebaseChangedLead")
				: problem.kind === "agent-unavailable"
					? t("infoPanel.rebaseNoAgentLead")
					: null;
	const output = problem.kind === "error" ? problem.error : problem.kind === "paused" || problem.kind === "refused" ? problem.output : "";
	const working = busy !== null;

	// Portal: the header's `backdrop-filter` would otherwise contain `position: fixed`
	// (decisions/-stacking-context-fixed-positioning.md), same as GitPullErrorModal.
	return createPortal(
		<div
			data-task-rebase-modal={problem.kind}
			className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50"
			onClick={onClose}
		>
			{/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}
			<div
				ref={trapRef}
				role="dialog"
				aria-modal="true"
				aria-labelledby="task-rebase-modal-title"
				aria-describedby={lead ? "task-rebase-modal-lead" : undefined}
				tabIndex={-1}
				className="relative bg-overlay border border-edge rounded-2xl shadow-2xl w-[42rem] max-w-[90vw] max-h-[80vh] flex flex-col outline-none"
				onClick={(e) => e.stopPropagation()}
			>
				<div className="flex items-center justify-between px-6 pt-6 pb-4 border-b border-edge">
					<div className="flex items-center gap-2 min-w-0">
						<span
							className="text-xl leading-none text-danger shrink-0"
							style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
							aria-hidden="true"
						>
							{"\u{F0027}"}
						</span>
						<h2 id="task-rebase-modal-title" className="text-fg text-lg font-semibold text-balance">
							{title}
						</h2>
					</div>
					<button
						type="button"
						onClick={onClose}
						className="text-fg-muted hover:text-fg transition-colors p-1 -mr-1 rounded-lg hover:bg-fg/5 shrink-0"
						aria-label={t("infoPanel.rebaseClose")}
					>
						<svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24" aria-hidden="true">
							<path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
						</svg>
					</button>
				</div>

				<div className="px-6 py-4 overflow-auto flex-1 flex flex-col gap-3">
					{lead && (
						<p id="task-rebase-modal-lead" className="text-sm text-fg-2 text-pretty">
							{lead}
							{problem.kind === "refused" && problem.timedOut && ` ${t("infoPanel.rebaseTimedOut")}`}
						</p>
					)}
					{problem.kind === "paused" && problem.conflictedFiles.length > 0 && (
						<section aria-labelledby="task-rebase-conflicts">
							<h3 id="task-rebase-conflicts" className="text-xs font-semibold text-fg-3 mb-1.5">
								{t("infoPanel.rebaseConflictedFiles")}
							</h3>
							<ul data-testid="task-rebase-conflicts" className="text-xs font-mono text-fg bg-elevated border border-edge rounded-xl px-3 py-2 max-h-32 overflow-auto select-text">
								{problem.conflictedFiles.map((file) => (
									<li key={file} className="break-all">{file}</li>
								))}
							</ul>
						</section>
					)}
					{output && (
						<section aria-labelledby="task-rebase-output">
							{problem.kind !== "error" && (
								<h3 id="task-rebase-output" className="text-xs font-semibold text-fg-3 mb-1.5">
									{t("infoPanel.rebaseGitOutput")}
								</h3>
							)}
							<pre
								data-testid="task-rebase-output"
								className="text-fg-2 text-xs font-mono whitespace-pre-wrap break-words bg-elevated border border-edge rounded-xl p-3 select-text"
							>
								{output}
							</pre>
						</section>
					)}
				</div>

				<div className="flex flex-wrap items-center gap-2 px-6 pt-2 pb-6">
					{problem.kind === "paused" && (
						<button
							type="button"
							onClick={onAbort}
							disabled={working}
							data-testid="task-rebase-abort"
							className={DANGER_BUTTON}
						>
							{busy === "abort" ? t("infoPanel.rebaseAborting") : t("infoPanel.rebaseAbort")}
						</button>
					)}
					<div className="flex-1" />
					<button type="button" onClick={onClose} className={SECONDARY_BUTTON}>
						{t("infoPanel.rebaseClose")}
					</button>
					{problem.kind === "paused" && (
						<button
							type="button"
							onClick={onContinue}
							disabled={working}
							data-testid="task-rebase-continue"
							className={PRIMARY_BUTTON}
						>
							{busy === "continue" ? t("infoPanel.rebaseContinuing") : t("infoPanel.rebaseContinue")}
						</button>
					)}
					{problem.kind === "agent-unavailable" && (
						<button
							type="button"
							onClick={onRetry}
							disabled={working}
							data-testid="task-rebase-start"
							className={PRIMARY_BUTTON}
						>
							{busy === "rebase" ? t("infoPanel.rebasing") : t("infoPanel.rebaseStart")}
						</button>
					)}
					{(problem.kind === "refused" || problem.kind === "error") && (
						<button
							type="button"
							onClick={onRetry}
							disabled={working}
							data-testid="task-rebase-retry"
							className={`${PRIMARY_BUTTON}${busy === "rebase" ? " hdr-rescan-busy" : ""}`}
						>
							<RescanIcon className="w-4 h-4 flex-shrink-0" />
							{busy === "rebase" ? t("infoPanel.rebasing") : t("infoPanel.rebaseRetry")}
						</button>
					)}
				</div>
			</div>
		</div>,
		document.body,
	);
}

export default TaskRebaseProblemModal;
