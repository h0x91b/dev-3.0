import type { AgentFamily } from "./types";

/**
 * How the conversation id handed to the harness was arrived at.
 * - `exact`: the stored id, with its transcript found on disk (or chosen from disk, for Codex).
 * - `substituted`: the stored id had no transcript, so the newest surviving one replaces it.
 * - `unverified`: the stored id, passed through because this harness's store cannot be read.
 * - `agent-latest`: no id at all. The main pane's harness picks its own latest, and may start a
 *   new conversation; an extra pane in this mode is not started (tmux).
 * - `fresh-session`: nothing of this pane's conversation survives and every transcript belongs to
 *   another pane, so it reopens on a new id of its own rather than duplicating one (#1950).
 *   Also the main pane whose first launch never created a conversation: it starts on a new id
 *   with the original task prompt, since there is nothing to resume.
 *   An extra with no saved conversation id is reported so but not started (tmux).
 * - `fresh`: the harness cannot resume at all, so the pane starts over from the task
 *   description; an extra with no saved conversation id is not started (tmux).
 */
export type ResumePaneMode = "exact" | "substituted" | "unverified" | "agent-latest" | "fresh-session" | "fresh";

export interface ResumePaneReport {
	/** Position in the task's saved panes; 0 is the main pane. */
	index: number;
	agentId: string | null;
	configId: string | null;
	accountId: string | null;
	agentFamily: AgentFamily | null;
	/** The id the task had saved for this pane before the resume. */
	storedSessionId: string | null;
	/** The conversation the harness reopens; null for `agent-latest` and `fresh`, and for
	 *  `fresh-session` until the pane is launched on its new id. */
	sessionId: string | null;
	mode: ResumePaneMode;
	/** `skipped`/`failed` panes stay saved and can be resumed later, except an extra with no
	 *  saved conversation id: it is dropped (tmux). */
	status: "resumed" | "skipped" | "failed";
	paneId: string | null;
	detail?: string;
}

export interface TaskResumeResult {
	taskId: string;
	seq: number;
	projectId: string;
	backend: "tmux" | "native";
	/** Present on the tmux backend only. */
	tmux?: { socket: string; session: string };
	/** The task was hibernated and this resume woke it. */
	woke: boolean;
	panes: ResumePaneReport[];
}

/** Why a resume was refused before anything was launched. */
export type ResumeUnavailableReason =
	| "not-active" | "draft" | "no-worktree" | "no-saved-session" | "session-id-unknown" | "harness-cannot-resume"
	/** A requested account cannot apply: unknown, "auto", or no saved pane runs Claude. */
	| "account-invalid"
	/** The requested account's config dir has no transcript for a saved Claude conversation. */
	| "account-cannot-see-conversation"
	/** A conversation store exists but cannot be read now, so no pane may be moved off its saved conversation. */
	| "history-unreadable";

export type CliResumeOutcome =
	| { outcome: "resumed"; resume: TaskResumeResult }
	| { outcome: "already-running"; taskId: string; seq: number; backend: "tmux" | "native" }
	| { outcome: "unavailable"; taskId: string; seq: number; reason: ResumeUnavailableReason; message: string; panes?: ResumePaneReport[] }
	| { outcome: "declined"; taskId: string; seq: number; stale?: boolean };

/** The saved panes an approval dialog shows for a resume request: what will be restored, with only the Claude account changeable. */
export interface ResumeDialogPane {
	agentId: string | null;
	configId: string | null;
	/** The saved id; the resume itself may heal it to the newest surviving transcript. */
	sessionId: string | null;
	/** The saved account: undefined follows the default, null is the system login. */
	accountId?: string | null;
	/** The main agent never created its conversation: the resume starts it again on the task prompt. */
	neverStarted?: boolean;
	/** The saved command, so the dialog knows which panes an account choice reaches. */
	agentCmd: string;
	agentFamily?: AgentFamily | null;
}
