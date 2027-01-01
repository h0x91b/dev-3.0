import type { Project, Task } from "../shared/types";
import type { ApprovalBatch, ApprovalQueuePosition } from "../shared/approval-batch";
import type { ApprovalReason } from "../shared/approval-reason";
import { ACTIVE_STATUSES } from "../shared/types";
import type { AgentSessionAction, CliHibernateOutcome, CliWakeOutcome, HibernateRefusalReason } from "../shared/task-hibernate";
import { resumeCliAgent } from "./cli-agent-resume";
import { askSessionApproval, perTaskJoiner, sameRunAfterApproval } from "./cli-session-approval";
import { hibernateTask } from "./rpc-handlers/task-lifecycle";
import { taskTerminalAlive, wakeTaskShell } from "./rpc-handlers/tmux-pty";
import { taskTerminalBackendIdentity } from "./task-terminal-backend";
import { assertTaskWorkspacePresent } from "./task-workspace-guard";
import { isDev3Variant } from "../shared/dev3-agent";

interface SessionActionOptions {
	project: Project;
	task: Task;
	/** The task whose agent asked; null for a person at a terminal, who acts directly. */
	requester: Task | null;
	/** Why the agent asks (`--reason`), shown in the dialog. */
	reason?: ApprovalReason;
	/** One CLI call asked to hibernate several tasks: the dialog groups them. */
	batch?: ApprovalBatch;
	/** One CLI call asked to wake several tasks: they ask one at a time, the dialog says which. */
	queuePosition?: ApprovalQueuePosition;
}

function refused(task: Task, reason: HibernateRefusalReason, message: string): CliHibernateOutcome {
	return { outcome: "nothing-to-free", taskId: task.id, seq: task.seq, reason, message };
}

/** Describe what will stop, or refuse before asking for approval. */
async function hibernatePreflight(task: Task): Promise<CliHibernateOutcome | Extract<AgentSessionAction, { kind: "hibernate" }>> {
	if (task.hibernated) return refused(task, "already-hibernated", "The task is already hibernated.");
	if (task.draft) return refused(task, "draft", "The task is a draft; it has never run.");
	if (!ACTIVE_STATUSES.includes(task.status)) return refused(task, "not-active", `The task is ${task.status}; only an active task has a session to free.`);
	if (!task.worktreePath) return refused(task, "no-worktree", "The task has no worktree.");
	// Saved panes can outlive their terminal. Keep the terminal warning only while it is live.
	if (!isDev3Variant(task) && await taskTerminalAlive(task)) {
		return { kind: "hibernate", paneCount: task.sessionState?.panes?.length ?? 1 };
	}
	if (isDev3Variant(task) || task.harnessChats?.length) return { kind: "hibernate", paneCount: 0, dev3: true };
	return refused(task, "not-running", "The task has no live terminal, so there is nothing running to free.");
}

/** Same dialog, queue and countdown as an agent asking to launch or resume another task. */
function askUser(project: Project, task: Task, requester: Task, action: AgentSessionAction, { reason, batch, queuePosition }: Pick<SessionActionOptions, "reason" | "batch" | "queuePosition">) {
	return askSessionApproval({
		project, task, requester, reason, batch, queuePosition,
		subject: { sessionAction: action },
		alreadyPending: "Another approval is pending for this task — answer it first.",
	});
}

const RUN_CHANGED = "The target task's run changed while waiting — nothing was done.";

async function performHibernate(opts: SessionActionOptions): Promise<CliHibernateOutcome> {
	const { project, task, requester } = opts;
	const action = await hibernatePreflight(task);
	if ("outcome" in action) return action;
	let current = task;
	if (requester) {
		const answer = await askUser(project, task, requester, action, opts);
		if (!answer.approved) return { outcome: "declined", taskId: task.id, seq: task.seq, ...(answer.stale ? { stale: true } : {}) };
		current = await sameRunAfterApproval(project, task, RUN_CHANGED);
		const again = await hibernatePreflight(current);
		if ("outcome" in again) return again;
		if (again.dev3 !== action.dev3) throw new Error(RUN_CHANGED);
	}
	const { task: updated, freedRssBytes } = await hibernateTask({ taskId: current.id, projectId: project.id });
	return { outcome: "hibernated", taskId: updated.id, seq: updated.seq, freedRssBytes };
}

async function performWakeShell(opts: SessionActionOptions): Promise<CliWakeOutcome> {
	const { project, task, requester } = opts;
	if (!task.hibernated) return { outcome: "not-hibernated", taskId: task.id, seq: task.seq };
	// Refused before the dialog: an approval that ends in "worktree is missing" asked for nothing.
	assertTaskWorkspacePresent(project, task.worktreePath, task);
	let current = task;
	if (requester) {
		const answer = await askUser(project, task, requester, { kind: "wake-shell" }, opts);
		if (!answer.approved) return { outcome: "declined", taskId: task.id, seq: task.seq, ...(answer.stale ? { stale: true } : {}) };
		current = await sameRunAfterApproval(project, task, RUN_CHANGED);
		if (!current.hibernated) return { outcome: "not-hibernated", taskId: current.id, seq: current.seq };
	}
	await wakeTaskShell({ taskId: current.id });
	return { outcome: "woke-shell", taskId: current.id, seq: current.seq, backend: taskTerminalBackendIdentity(current) };
}

/** A dev3 task has no shell and no session to resume: waking it sends what waited in its inbox. */
async function performWakeDev3(opts: SessionActionOptions): Promise<CliWakeOutcome> {
	const { project, task, requester } = opts;
	if (!task.hibernated) return { outcome: "not-hibernated", taskId: task.id, seq: task.seq };
	assertTaskWorkspacePresent(project, task.worktreePath, task);
	let current = task;
	if (requester) {
		const answer = await askUser(project, task, requester, { kind: "wake-dev3" }, opts);
		if (!answer.approved) return { outcome: "declined", taskId: task.id, seq: task.seq, ...(answer.stale ? { stale: true } : {}) };
		current = await sameRunAfterApproval(project, task, RUN_CHANGED);
		if (!current.hibernated) return { outcome: "not-hibernated", taskId: current.id, seq: current.seq };
	}
	const { harnessConversationHandlers } = await import("./rpc-handlers/harness-conversation");
	await harnessConversationHandlers.wakeDev3Task({ projectId: project.id, taskId: current.id });
	return { outcome: "woke-dev3", taskId: current.id, seq: current.seq };
}

/** Retries join the whole operation, approval included: one answer acts once. */
const joinOrRun = perTaskJoiner("Another session request is pending for this task — wait for its answer first.");

/** `dev3 task hibernate`: what the session bar's Hibernate button does, asked first when an agent requests it. */
export function hibernateCliTask(opts: SessionActionOptions): Promise<CliHibernateOutcome> {
	return joinOrRun(opts.task.id, `hibernate:${opts.requester?.id ?? ""}`, () => performHibernate(opts));
}

/** `dev3 task wake --shell|--resume`: the wake screen's two buttons. */
export async function wakeCliTask(opts: SessionActionOptions & { mode: "shell" | "resume"; allowAgentLatest: boolean; accountId?: string | null }): Promise<CliWakeOutcome> {
	if (isDev3Variant(opts.task)) return joinOrRun(opts.task.id, `wake:${opts.requester?.id ?? ""}`, () => performWakeDev3(opts));
	if (opts.mode === "shell") return joinOrRun(opts.task.id, `wake-shell:${opts.requester?.id ?? ""}`, () => performWakeShell(opts));
	if (!opts.task.hibernated) return { outcome: "not-hibernated", taskId: opts.task.id, seq: opts.task.seq };
	return { outcome: "resume", resume: await resumeCliAgent({ project: opts.project, task: opts.task, requester: opts.requester, allowAgentLatest: opts.allowAgentLatest, accountId: opts.accountId, reason: opts.reason, queuePosition: opts.queuePosition }) };
}
