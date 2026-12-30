/**
 * Approval requests a dev3 Agent conversation does not wait for: the command returns at once and the user's answer
 * reaches the conversation later, as one message. Terminal agents keep the blocking call, since nothing could wake
 * them. See `decisions/2026/12/26/dev3-chats-do-not-wait-for-approvals.md`.
 */
import type { ApprovalBatch } from "../../shared/approval-batch";
import { DESTRUCTIVE_APPROVAL_TARGET, type AwaitedApproval, type DestructiveApprovalKind } from "../../shared/agent-approval";
import { chatAgentHandle } from "../../shared/agent-handle";
import { formatTaskRefFor } from "../../shared/task-refs";
import type { Project, Task, TaskStatus } from "../../shared/types";
import { completionRequestsRestored, joinAgentRequest, listPendingAgentRequests } from "../agent-requests";
import * as data from "../data";
import { hasChat, provenDev3Agent, sendingChatId } from "../harness-sender";
import { peerEndpointForPid } from "../native-pane-owner";
import { resolveTaskAcrossProjects } from "./task-resolution";
import { log } from "./shared";

export interface ApprovalAsker {
	project: Project;
	task: Task;
	/** Set when an added conversation asked, not the task's own dev3 agent. */
	chatId?: string;
}

/** How a request ended, as the blocking call returns it; `error` when the approved move failed. */
export interface ApprovalAnswer {
	approved?: boolean;
	stale?: boolean;
	newWork?: boolean;
	taskStatus?: TaskStatus | null;
	error?: string;
}

const VERB: Record<DestructiveApprovalKind, string> = { complete: "complete", cancel: "cancel", reset: "reset" };
const DONE: Record<DestructiveApprovalKind, string> = { complete: "completed", cancel: "cancelled", reset: "reset to To Do" };

/** The dev3 conversation behind a `detach` call, or null: anything unproven keeps waiting on its socket. */
export async function detachedAsker(params: Record<string, unknown>): Promise<ApprovalAsker | null> {
	if (params.detach !== true || typeof params.sourceTaskId !== "string") return null;
	const found = await resolveTaskAcrossProjects(params.sourceTaskId).catch(() => null);
	if (!found) return null;
	const chatId = sendingChatId(found.task, params);
	if (chatId) return { ...found, chatId };
	return provenDev3Agent(found.task, params) ? found : null;
}

/** What the asker is told, or null when its own conversation ended with the approval. */
export function approvalAnswerLine(kind: DestructiveApprovalKind, ref: string, own: boolean, answer: ApprovalAnswer): string | null {
	const what = own ? "this task" : ref;
	if (answer.error) return `The user approved, but ${what} could not be ${DONE[kind]}: ${answer.error}`;
	if (answer.approved) return own ? null : `The user approved: ${ref} is ${DONE[kind]}.`;
	if (answer.newWork) return `New work arrived for ${what}, so your request to ${VERB[kind]} it was withdrawn. Do that work first, then request it again.`;
	if (answer.stale) {
		if (answer.taskStatus === DESTRUCTIVE_APPROVAL_TARGET[kind] && kind !== "reset") return own ? null : `${ref} is already ${DONE[kind]}: it got there another way.`;
		return `The run of ${what} ended before the user answered, so your request to ${VERB[kind]} it did nothing. Check the task before asking again.`;
	}
	return `The user declined to ${VERB[kind]} ${what}, and nothing changed. Go on, or ask what they want before you request it again.`;
}

const waiting = new Set<string>();
/** Rows of one bulk call are answered together, so they come back as one message. */
const batches = new Map<string, { open: number; lines: string[] }>();

export function _resetApprovalAnswersForTests(): void {
	waiting.clear();
	batches.clear();
}

async function changeAwaited(asker: ApprovalAsker, change: (current: AwaitedApproval[]) => AwaitedApproval[]): Promise<void> {
	await data.updateTaskWith<void>(asker.project, asker.task.id, (task) => {
		const next = change(task.awaitedApprovals ?? []);
		return { updates: { awaitedApprovals: next.length > 0 ? next : null }, result: undefined };
	});
}

async function tell(asker: ApprovalAsker, lines: string[], subject: string): Promise<void> {
	const task = await data.getTask(asker.project, asker.task.id);
	if (task.status === "completed" || task.status === "cancelled") return;
	if (asker.chatId && !hasChat(task, asker.chatId)) return;
	const { sendMessageImmediately } = await import("../scheduled-message-scheduler");
	await sendMessageImmediately(
		task, `[dev3] ${lines.join("\n")}`, asker.chatId ? { kind: "pane", paneId: chatAgentHandle(asker.chatId) } : null, null, { subject, origin: "dev3" },
	);
}

/**
 * Takes over a request already shown to the user. `settle` carries out the answer; its outcome goes to the asker.
 * A repeated call of the same conversation joins the wait instead of being answered twice.
 */
export async function answerLater(opts: {
	asker: ApprovalAsker;
	kind: DestructiveApprovalKind;
	target: { project: Project; task: Task };
	requestId: string;
	batch?: ApprovalBatch;
	settle: () => Promise<ApprovalAnswer>;
}): Promise<void> {
	const { asker, kind, target, requestId, batch } = opts;
	const key = [requestId, asker.task.id, asker.chatId ?? ""].join("|");
	if (waiting.has(key)) return;
	waiting.add(key);
	const own = asker.task.id === target.task.id;
	const ref = formatTaskRefFor(target.task.seq, target.project.id, asker.project.id);
	const group = batch ? batches.get(batch.id) ?? { open: 0, lines: [] } : { open: 0, lines: [] };
	group.open++;
	if (batch) batches.set(batch.id, group);
	// On disk, so the next start can wait for the request again, or say it was lost.
	await changeAwaited(asker, (current) => [
		...current.filter((each) => each.requestId !== requestId || each.chatId !== asker.chatId),
		{ requestId, kind, ref, own, pid: process.pid, ...(asker.chatId ? { chatId: asker.chatId } : {}) },
	]).catch((error) => log.warn("Could not record an awaited approval; a restart would lose it silently", { error: String(error) }));

	void (async () => {
		const answer = await opts.settle().catch((error): ApprovalAnswer => ({ approved: true, error: error instanceof Error ? error.message : String(error) }));
		const line = approvalAnswerLine(kind, ref, own, answer);
		if (line) group.lines.push(line);
		group.open--;
		try {
			if (group.open === 0) {
				if (batch) batches.delete(batch.id);
				if (group.lines.length > 0) await tell(asker, group.lines, `Answer to your ${VERB[kind]} request`);
			}
		} finally {
			waiting.delete(key);
			// A task its own approval just ended has dropped the record with it.
			if (!(own && answer.approved && !answer.error)) await changeAwaited(asker, (current) => current.filter((each) => each.requestId !== requestId || each.chatId !== asker.chatId));
		}
	})().catch((error) => log.error("The answer to an approval request did not reach the conversation that asked", { taskId: asker.task.id.slice(0, 8), kind, error: String(error) }));
}

/** A completion request that came back with this start is waited for again; false for any other. */
async function waitAgain(project: Project, task: Task, { requestId, kind, own, chatId }: AwaitedApproval): Promise<boolean> {
	if (kind !== "complete") return false;
	const restored = listPendingAgentRequests("complete").find((each) => each.requestId === requestId);
	const request = restored && joinAgentRequest("complete", restored.taskId);
	if (!restored || !request) return false;
	const targetProject = await data.getProject(restored.projectId);
	const target = { project: targetProject, task: await data.getTask(targetProject, restored.taskId) };
	const { settleRestoredCompletion } = await import("./approvals");
	await answerLater({
		asker: { project, task, ...(chatId ? { chatId } : {}) }, kind, target, requestId,
		settle: () => settleRestoredCompletion(target.project, target.task, request, own),
	});
	return true;
}

/** At boot: a request asked before the restart is waited for again if it came back, else it is gone for good. */
export async function announceLostApprovals(project: Project, task: Task): Promise<void> {
	await completionRequestsRestored();
	const lost: AwaitedApproval[] = [];
	for (const each of task.awaitedApprovals ?? []) {
		if (each.pid === process.pid || peerEndpointForPid(each.pid)) continue;
		if (!(await waitAgain(project, task, each))) lost.push(each);
	}
	for (const chatId of new Set(lost.map((each) => each.chatId))) {
		const mine = lost.filter((each) => each.chatId === chatId);
		const asker = { project, task, ...(chatId ? { chatId } : {}) };
		await tell(asker, mine.map(({ kind, ref, own }) =>
			`dev3 restarted before the user answered your request to ${VERB[kind]} ${own ? "this task" : ref}, and the request is gone. Request it again if it still holds.`,
		), "Your approval request was lost");
		const ids = new Set(mine.map((each) => each.requestId));
		await changeAwaited(asker, (current) => current.filter((each) => !ids.has(each.requestId) || each.chatId !== chatId));
	}
}
