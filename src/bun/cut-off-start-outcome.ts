/**
 * What follows a start that the end of dev3 cut off: the agent that asked hears how it ended, the launched agent gets
 * its note, and the rest of a bulk call is asked about. The command that asked died with dev3.
 * See decisions/2026/12/27/cut-off-start-goes-on.md.
 */
import { chatAgentHandle } from "../shared/agent-handle";
import { isExternalSenderRequester } from "../shared/external-senders";
import type { LaunchPreparationOutcome } from "../shared/launch-preparation";
import type { PendingHandoff, PendingStart, StartAsker, StartRest } from "../shared/pending-start";
import { formatTaskRefFor } from "../shared/task-refs";
import { ACTIVE_STATUSES, type Project, type Task } from "../shared/types";
import * as data from "./data";
import { createLogger } from "./logger";
import { peerEndpointForPid } from "./native-pane-owner";

const log = createLogger("cut-off-start");

/** Forgets the note of run `runId` once it was delivered or given up on. */
export async function settleHandoff(project: Project, taskId: string, runId: string | undefined): Promise<void> {
	if (!runId) return;
	try {
		await data.updateTaskWith(project, taskId, (task) => ({ updates: task.pendingHandoff?.runId === runId ? { pendingHandoff: null } : {}, result: null }));
	} catch (error) {
		log.debug("Could not settle a launch note", { taskId: taskId.slice(0, 8), error: String(error) });
	}
}

/** `launchRunId`: the preparation this process ran, whose brief the note follows; null: the start was over before. */
async function deliver(project: Project, taskId: string, handoff: PendingHandoff, launchRunId: string | null): Promise<void> {
	try {
		// Lazy, as the scheduler is below: both load most of the host, and boot loads this file.
		const { deliverLaunchHandoff } = await import("./agent-launch-handoff");
		await deliverLaunchHandoff({ projectId: project.id, childTaskId: taskId, source: handoff.source, launcherNote: handoff.note, launchRunId });
	} finally {
		await settleHandoff(project, taskId, handoff.runId);
	}
}

/** Boot: the start was over, but dev3 ended before the launched agent got its note. */
export function resumeHandoff(project: Project, task: Task): void {
	const kept = task.pendingHandoff;
	if (!kept || !ACTIVE_STATUSES.includes(task.status) || (kept.pid !== process.pid && peerEndpointForPid(kept.pid))) return;
	void (async () => {
		const { result: mine } = await data.updateTaskWith(project, task.id, (current) => {
			const free = current.pendingHandoff?.runId === kept.runId && current.pendingHandoff.pid === kept.pid;
			return { updates: free ? { pendingHandoff: { ...kept, pid: process.pid } } : {}, result: free };
		});
		if (mine) await deliver(project, task.id, kept, null);
	})().catch((error) => log.warn("Could not deliver a launch note after a restart", { taskId: task.id.slice(0, 8), error: String(error) }));
}

/** `settled`: the task as boot left it: going on, already running, or back in To Do. */
export function followCutOffStart(project: Project, settled: Task, pending: PendingStart): void {
	void (async () => {
		const outcome = await outcomeOf(project, settled.id);
		const { asker } = pending;
		if (asker) await tellAsker(asker, project, settled, outcome);
		const task = await data.getTask(project, settled.id).catch(() => null);
		if (task?.pendingHandoff && outcome.state === "started") {
			void deliver(project, task.id, task.pendingHandoff, settled.preparing ? task.pendingHandoff.runId : null)
				.catch((error) => log.warn("Could not deliver a launch note after a restart", { taskId: task.id.slice(0, 8), error: String(error) }));
		}
		if (asker?.rest) await askForRest(asker, asker.rest);
	})().catch((error) => log.error("Could not finish what a cut-off start began", { taskId: settled.id.slice(0, 8), error: String(error) }));
}

async function outcomeOf(project: Project, taskId: string): Promise<LaunchPreparationOutcome> {
	const { awaitLaunchPreparation } = await import("./cli-socket/launch-preparation");
	for (;;) {
		const outcome = await awaitLaunchPreparation(project, taskId);
		if (outcome.state !== "still-preparing") return outcome;
	}
}

async function tellAsker(asker: StartAsker, project: Project, target: Task, outcome: LaunchPreparationOutcome): Promise<void> {
	const { source } = asker;
	// An outside script has no conversation to write to.
	if (isExternalSenderRequester(source)) return;
	try {
		const found = await liveAsker(asker);
		if (!found) return;
		const ref = formatTaskRefFor(target.seq, project.id, found.project.id) + (target.variantIndex != null && target.variantIndex > 1 ? ` (variant ${target.variantIndex})` : "");
		const text = outcome.state === "started"
			? `dev3 closed while ${ref}, the start you asked for, was being prepared. dev3 went on with it by itself: ${ref} is running now. Do not ask for it again.`
			: `dev3 closed while ${ref}, the start you asked for, was being prepared, and the task did not start: ${outcome.state === "failed" ? outcome.error : "it is still being prepared"}`;
		const { sendMessageImmediately } = await import("./scheduled-message-scheduler");
		await sendMessageImmediately(found.task, `[dev3] ${text}`, source.chatId ? { kind: "pane", paneId: chatAgentHandle(source.chatId) } : null, null, {
			subject: outcome.state === "started" ? `${ref} started after all` : `${ref} did not start`, origin: "dev3", afterTurn: {},
		});
	} catch (error) {
		log.warn("Could not tell an agent how its start ended", { taskId: target.id.slice(0, 8), error: String(error) });
	}
}

async function liveAsker({ source }: StartAsker): Promise<{ project: Project; task: Task } | null> {
	if (isExternalSenderRequester(source)) return null;
	const { resolveTaskAcrossProjects } = await import("./cli-socket/task-resolution");
	const found = await resolveTaskAcrossProjects(source.taskId).catch(() => null);
	return found && ACTIVE_STATUSES.includes(found.task.status) ? found : null;
}

/** The tasks of the bulk call after this one: each still asks the user, one at a time, as the command would have. */
async function askForRest(asker: StartAsker, rest: StartRest): Promise<void> {
	if (isExternalSenderRequester(asker.source) || !await liveAsker(asker)) return;
	const [{ requestAgentLaunchApproval }, { findTaskByRef, resolveTaskAcrossProjects }] = await Promise.all([import("./cli-socket/approvals"), import("./cli-socket/task-resolution")]);
	for (const [index, ref] of rest.refs.entries()) {
		const refs = rest.refs.slice(index + 1);
		try {
			const scope = rest.projectId ? await data.getProject(rest.projectId) : null;
			const task = scope ? findTaskByRef(await data.loadTasks(scope), ref) : null;
			const found = scope ? task && { project: scope, task } : await resolveTaskAcrossProjects(ref);
			// Gone, or started meanwhile some other way.
			if (!found || ACTIVE_STATUSES.includes(found.task.status)) continue;
			const outcome = await requestAgentLaunchApproval({
				project: found.project, task: found.task, targetStatus: rest.targetStatus, requester: asker.source, launcherNote: asker.note,
				handoff: asker.handoff, suggested: rest.suggested, ...(rest.reason ? { reason: rest.reason } : {}),
				queuePosition: { index: rest.size - rest.refs.length + index, size: rest.size },
				...(refs.length ? { rest: { ...rest, refs } } : {}),
			});
			await tellRest(asker, found, outcome.approved ? outcome.launched[0]?.preparation ?? { state: "started" } : { state: "failed", error: "the user declined it, or the task ended first" });
		} catch (error) {
			log.warn("Could not ask for the rest of a bulk start", { ref, error: String(error) });
		}
	}
}

async function tellRest(asker: StartAsker, { project, task }: { project: Project; task: Task }, outcome: LaunchPreparationOutcome): Promise<void> {
	const found = await liveAsker(asker);
	if (!found || isExternalSenderRequester(asker.source)) return;
	const ref = formatTaskRefFor(task.seq, project.id, found.project.id);
	const text = outcome.state === "failed" ? `did not start: ${outcome.error}` : outcome.state === "started" ? "is running now." : "is starting.";
	const { sendMessageImmediately } = await import("./scheduled-message-scheduler");
	await sendMessageImmediately(found.task, `[dev3] ${ref}, which you asked to start in the same command before dev3 closed, ${text}`, asker.source.chatId ? { kind: "pane", paneId: chatAgentHandle(asker.source.chatId) } : null, null, {
		subject: `${ref} ${outcome.state === "failed" ? "did not start" : "started"}`, origin: "dev3", afterTurn: {},
	});
}
