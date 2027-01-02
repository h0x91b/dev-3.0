import type { PROpenReviewThread, Project, Task } from "../shared/types";
import { prReviewThreadsSubject, wrapPrReviewThreadsMessage } from "../shared/agent-message-envelope";
import { isDev3Variant } from "../shared/dev3-agent";
import * as data from "./data";
import { loadSettings } from "./settings";
import { getPushMessage, log } from "./rpc-handlers/shared-pure";
import { pickupRecordChanged, planReviewThreadPickup, taskTakesReviewPickup } from "./pr-review-threads";

/** After a failed wake or delivery the task is left alone this long, so a broken session is not retried every poll. */
export const PR_REVIEW_PICKUP_RETRY_MS = 10 * 60_000;
/** Time a resumed agent gets to draw its prompt before the message is queued for it. */
export const PR_REVIEW_WAKE_SETTLE_MS = 15_000;

export interface PrReviewPickupSample {
	number: number;
	url: string;
	state: string | null;
	authorLogin: string | null;
	openThreads: PROpenReviewThread[] | null | undefined;
}

const retryAfter = new Map<string, number>();
const inFlight = new Set<string>();
let settle = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function _resetPrReviewPickupState(opts: { settle?: (ms: number) => Promise<void> } = {}): void {
	retryAfter.clear();
	inFlight.clear();
	settle = opts.settle ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
}

async function saveSeen(project: Project, taskId: string, prNumber: number, seen: string[]): Promise<void> {
	const { task } = await data.updateTaskWith<void>(project, taskId, (current) => {
		if (!pickupRecordChanged(current.prReviewPickup, prNumber, seen)) return { updates: {}, result: undefined };
		return { updates: { prReviewPickup: { prNumber, seen } }, result: undefined };
	});
	getPushMessage()?.("taskUpdated", { projectId: project.id, task });
}

/** Bring a hibernated task back so it can take the message; false when it could not be woken. */
async function wake(project: Project, task: Task): Promise<boolean> {
	if (isDev3Variant(task)) {
		const { harnessConversationHandlers } = await import("./rpc-handlers/harness-conversation");
		await harnessConversationHandlers.wakeDev3Task({ projectId: project.id, taskId: task.id });
		return true;
	}
	// Loaded on demand: the resume path pulls in the whole terminal stack.
	const { resumeCliAgent } = await import("./cli-agent-resume");
	const outcome = await resumeCliAgent({ project, task, requester: null, allowAgentLatest: false });
	if (outcome.outcome === "resumed" || outcome.outcome === "already-running") return true;
	log.warn("PR review pickup could not wake the task", {
		taskId: task.id.slice(0, 8), outcome: outcome.outcome, ...(outcome.outcome === "unavailable" ? { reason: outcome.reason } : {}),
	});
	return false;
}

/**
 * When the task's own open PR has review threads its agent was not told about, wake
 * the task if it sleeps and message its main agent once per new comment. A busy agent
 * hears about them on a later poll; nothing is marked seen until the message is taken.
 */
export async function runPrReviewThreadPickup(project: Project, taskId: string, pr: PrReviewPickupSample): Promise<void> {
	if (pr.state !== "OPEN" || !pr.openThreads || inFlight.has(taskId)) return;
	inFlight.add(taskId);
	try {
		await pickupOnce(project, taskId, pr, pr.openThreads);
	} finally {
		inFlight.delete(taskId);
	}
}

async function pickupOnce(project: Project, taskId: string, pr: PrReviewPickupSample, threads: PROpenReviewThread[]): Promise<void> {
	let task = await data.getTask(project, taskId);
	if (task.status === "completed" || task.status === "cancelled") return;
	const plan = planReviewThreadPickup({ prNumber: pr.number, prAuthor: pr.authorLogin, threads, record: task.prReviewPickup, now: Date.now() });
	const enabled = (await loadSettings()).resumeAgentsOnPrReviewThreads !== false;
	const told = [...plan.seen, ...plan.fresh.map((thread) => thread.lastComment.id)];
	// Switched off, threads still count as seen: switching it on later must not replay them all.
	if (plan.fresh.length === 0 || !enabled) {
		if (pickupRecordChanged(task.prReviewPickup, pr.number, enabled ? plan.seen : told)) await saveSeen(project, taskId, pr.number, enabled ? plan.seen : told);
		return;
	}
	const ready = taskTakesReviewPickup(task) && (retryAfter.get(taskId) ?? 0) <= Date.now();
	if (!ready) {
		if (pickupRecordChanged(task.prReviewPickup, pr.number, plan.seen)) await saveSeen(project, taskId, pr.number, plan.seen);
		return;
	}

	const fields = { taskId: taskId.slice(0, 8), pr: pr.number, threads: plan.fresh.length };
	const text = wrapPrReviewThreadsMessage({
		prNumber: pr.number,
		url: pr.url,
		threads: plan.fresh.map((thread) => ({
			path: thread.path, line: thread.line, isOutdated: thread.isOutdated, author: thread.lastComment.author, url: thread.lastComment.url,
		})),
	});
	const subject = prReviewThreadsSubject(pr.number, plan.fresh.length);
	try {
		const { sendMessageImmediately } = await import("./scheduled-message-scheduler");
		if (task.hibernated) {
			log.info("PR review pickup wakes the task", fields);
			if (isDev3Variant(task)) {
				// A dev3 task's inbox takes the message while it sleeps, and its wake hands the inbox over.
				await sendMessageImmediately(task, text, null, null, { subject, origin: "dev3" });
				await saveSeen(project, taskId, pr.number, told);
				await wake(project, task);
				return;
			}
			if (!(await wake(project, task))) {
				retryAfter.set(taskId, Date.now() + PR_REVIEW_PICKUP_RETRY_MS);
				return;
			}
			await settle(PR_REVIEW_WAKE_SETTLE_MS);
			task = await data.getTask(project, taskId);
			if (!taskTakesReviewPickup(task) || task.hibernated) return;
		}
		const delivery = await sendMessageImmediately(task, text, null, null, { subject, origin: "dev3" });
		if (delivery.status === "not-delivered") {
			retryAfter.set(taskId, Date.now() + PR_REVIEW_PICKUP_RETRY_MS);
			log.warn("PR review pickup message not delivered; it is retried later", { ...fields, reason: delivery.reason });
			return;
		}
		retryAfter.delete(taskId);
		log.info("PR review pickup delivered", { ...fields, status: delivery.status });
		await saveSeen(project, taskId, pr.number, told);
	} catch (err) {
		retryAfter.set(taskId, Date.now() + PR_REVIEW_PICKUP_RETRY_MS);
		log.warn("PR review pickup failed; it is retried later", { ...fields, error: String(err) });
	}
}
