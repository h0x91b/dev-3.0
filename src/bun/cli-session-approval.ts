import type { AgentLaunchRequest, Project, Task } from "../shared/types";
import type { ApprovalBatch, ApprovalQueuePosition } from "../shared/approval-batch";
import type { ApprovalReason } from "../shared/approval-reason";
import { agentLaunchTimes, buildTaskDialogSubject, DEFAULT_PRIORITY, getTaskTitle } from "../shared/types";
import { type ExternalSenderRequester, isExternalSenderRequester } from "../shared/external-senders";
import { type AgentRequestRequester, createAgentRequest, getAgentRequestState, setAgentLaunchDialog, addCaller, newLaunchCallers, runWithLaunchCallers, type LaunchCallers } from "./agent-requests";
import { getTask } from "./data";
import { loadSettings } from "./settings";
import { getPushMessage } from "./rpc-handlers/shared-pure";
import { noticeLaunchLimitPassed } from "./launch-limit-notice";

/** Who asked: another task's agent, or a registered external sender. */
export type LaunchRequester = Task | ExternalSenderRequester;

/** The dialog's "asked by" fields. A sender has no seq or board, so the dialog names it instead. */
export function launchRequesterFields(requester: LaunchRequester): Pick<AgentLaunchRequest, "requesterSeq" | "requesterTitle" | "requesterSender" | "requesterTaskId" | "requesterProjectId"> {
	if (isExternalSenderRequester(requester)) {
		return { requesterSeq: 0, requesterTitle: requester.label, requesterSender: requester };
	}
	return { requesterSeq: requester.seq, requesterTitle: getTaskTitle(requester), requesterTaskId: requester.id, requesterProjectId: requester.projectId };
}

/** Who asked, as `dev3 approvals list` reports it. */
export function launchRequesterSummary(requester: LaunchRequester): AgentRequestRequester {
	if (isExternalSenderRequester(requester)) return { taskId: null, seq: null, title: requester.label, senderId: requester.senderId };
	return { taskId: requester.id, seq: requester.seq, title: getTaskTitle(requester), senderId: null };
}

/** A stable key for joining retries of one request. */
export function launchRequesterKey(requester: LaunchRequester | null): string | null {
	if (!requester) return null;
	return isExternalSenderRequester(requester) ? `sender:${requester.senderId}` : requester.id;
}

/** What this request is about, beyond the task: the only field that differs per command. */
export type SessionApprovalSubject = Pick<AgentLaunchRequest, "resume"> | Pick<AgentLaunchRequest, "sessionAction">;

export interface SessionApprovalAnswer {
	approved: boolean;
	stale?: boolean;
	/** A resume dialog's account pick, when the user changed it. */
	resumeAccountId?: string | null;
}

/**
 * Ask the user about something an agent wants done to ANOTHER task's session,
 * and block until they answer.
 *
 * One `launch`-kind request per task, shared by `dev3 agent resume`,
 * `dev3 task hibernate` and `dev3 task wake --shell`: the queue, the
 * replay-on-reconnect, the auto-approve countdown and the hold-on-touch come
 * with it, and a resume can never be pending alongside a hibernate.
 *
 * Any agent pick a dialog reports back is ignored — none of these commands
 * offers an agent choice. A resume dialog's Claude account pick is the one
 * exception, handed back as `resumeAccountId`.
 */
export async function askSessionApproval(opts: {
	project: Project;
	task: Task;
	requester: LaunchRequester;
	subject: SessionApprovalSubject;
	/** Raised when a request of this kind is already waiting for this task. */
	alreadyPending: string;
	/** Why the requester asks (`--reason`). */
	reason?: ApprovalReason;
	/** Set when one CLI call asked to hibernate several tasks at once: the dialog groups them. */
	batch?: ApprovalBatch;
	/** Set when one CLI call asked to wake several tasks: they ask one at a time, the dialog says which. */
	queuePosition?: ApprovalQueuePosition;
}): Promise<SessionApprovalAnswer> {
	const { project, task, requester } = opts;
	const push = getPushMessage();
	if (!push) throw new Error("No app window is connected — cannot ask the user for approval");
	const launchTimes = agentLaunchTimes(await loadSettings());
	// Checked in the same tick as the create: across an await a second request would
	// pass too, then JOIN the first one's decision — one approval acting twice.
	if (getAgentRequestState("launch", task.id).state === "pending") throw new Error(opts.alreadyPending);
	const subject = buildTaskDialogSubject(task, project);
	const reasonField = opts.reason ? { reason: opts.reason } : {};
	const { requestId, decision, autoApproveAt } = createAgentRequest("launch", task.id, project.id, {
		...launchTimes, dialog: { taskTitle: getTaskTitle(task), subject, requester: launchRequesterSummary(requester), ...reasonField },
	});
	const request: AgentLaunchRequest = {
		requestId, taskId: task.id, projectId: project.id, taskTitle: getTaskTitle(task), targetStatus: task.status,
		scratch: false, ...launchRequesterFields(requester),
		subject, defaultPriority: task.priority ?? DEFAULT_PRIORITY,
		canAddVariants: false, autoApproveAt, ...opts.subject, ...reasonField,
		...(opts.batch ? { batch: opts.batch } : {}),
		...(opts.queuePosition ? { queuePosition: opts.queuePosition } : {}),
	};
	setAgentLaunchDialog(request);
	push("agentLaunchRequested", request);
	const answer = await decision;
	if (answer.limitPassed) noticeLaunchLimitPassed(project, task, "carriedOut");
	const resumeAccountId = answer.launch?.resumeAccountId;
	return {
		approved: answer.approved,
		...(answer.stale ? { stale: true } : {}),
		...(answer.approved && resumeAccountId !== undefined ? { resumeAccountId } : {}),
	};
}

/** The approved request must still be about the run the dialog showed. */
export async function sameRunAfterApproval(project: Project, task: Task, changed: string): Promise<Task> {
	const current = await getTask(project, task.id);
	if (current.worktreePath !== task.worktreePath || current.lifecycleStartedAt !== task.lifecycleStartedAt) {
		throw new Error(changed);
	}
	return current;
}

/**
 * One in-flight operation per task. An agent that re-asks after its own tool
 * timeout joins the whole operation, approval included, so one answer acts once;
 * a different request for the same task is refused rather than queued behind it.
 */
export function perTaskJoiner(conflict: string): <T>(taskId: string, signature: string, run: () => Promise<T>) => Promise<T> {
	const pending = new Map<string, { signature: string; result: Promise<unknown>; callers: LaunchCallers }>();
	return <T>(taskId: string, signature: string, run: () => Promise<T>): Promise<T> => {
		const existing = pending.get(taskId);
		if (existing) {
			if (existing.signature !== signature) return Promise.reject(new Error(conflict));
			addCaller(existing.callers);
			return existing.result as Promise<T>;
		}
		const callers = newLaunchCallers();
		const result = runWithLaunchCallers(callers, run);
		pending.set(taskId, { signature, result, callers });
		return result.finally(() => pending.delete(taskId));
	};
}
