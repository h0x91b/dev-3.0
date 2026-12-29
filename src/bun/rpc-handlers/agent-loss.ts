import type { AgentLossNotice } from "../../shared/agent-loss";
import type { LostAgentRecord } from "../agent-loss";
import { agentLoss } from "../agent-loss-live";
import { latestAgentLaunch } from "../agent-session-receipts";
import * as data from "../data";
import { createLogger } from "../logger";
import { type RestoreOutcome, type RestoreTarget, restoreTaskSessions } from "../tmux-restart-restore";
import { pushRestoreSummary } from "./restore-summary";

const log = createLogger("agent-loss-resume");

/** A resume that never settles must not hold the notice, and its button, for good. */
const RESUME_LIMIT_MS = 10 * 60_000;
const NOTE_POLL_MS = 1_000;
const NOTE_WAIT_MS = 120_000;

export const CONTINUE_NOTE_SUBJECT = "Your session was cut off";
export const CONTINUE_NOTE = "Your process was ended from outside together with other agents, and dev3 has just resumed this conversation. "
	+ "Your last turn was cut off: a command, an edit or a subagent may have stopped halfway. "
	+ "Check the state of your work first (git status, the last files you touched, anything you had running), then continue from where you stopped. "
	+ "Do not repeat a step that already took effect outside this machine, such as a push, a message or a comment. "
	+ "If you were waiting for the user, keep waiting: this note answers nothing.";

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Tells a resumed agent its turn was cut off, once its new process is up. Never throws. */
export async function deliverContinueNote(target: Pick<RestoreTarget, "taskId" | "projectId">, opts: { sleep?: (ms: number) => Promise<void>; now?: () => number } = {}): Promise<boolean> {
	const sleep = opts.sleep ?? defaultSleep;
	const now = opts.now ?? Date.now;
	const deadline = now() + NOTE_WAIT_MS;
	const launchId = latestAgentLaunch(target.taskId)?.id ?? null;
	try {
		const { judgeLaunch } = await import("../agent-launch-handoff");
		while (now() < deadline) {
			const latest = latestAgentLaunch(target.taskId);
			const verdict = latest ? judgeLaunch(latest, launchId, now()) : ({ kind: "wait" } as const);
			if (verdict.kind === "abandon") {
				log.warn("Continue note dropped: the resumed agent is gone", { taskId: target.taskId.slice(0, 8), reason: verdict.reason.kind });
				return false;
			}
			if (verdict.kind === "send") {
				const { sendMessageImmediately } = await import("../scheduled-message-scheduler");
				const task = await data.getTask(await data.getProject(target.projectId), target.taskId);
				await sendMessageImmediately(task, CONTINUE_NOTE, verdict.target, null, { subject: CONTINUE_NOTE_SUBJECT, origin: "dev3", afterTurn: {} });
				return true;
			}
			await sleep(NOTE_POLL_MS);
		}
		log.warn("Continue note dropped: the resumed agent never became ready", { taskId: target.taskId.slice(0, 8) });
	} catch (err) {
		log.warn("Continue note was not delivered", { taskId: target.taskId.slice(0, 8), error: String(err) });
	}
	return false;
}

// Loaded on use: these modules import the handler barrel this file is part of.
const loadResume = async () => ({ ...await import("../agent-exit-probe"), ...await import("./tmux-pty/resume") });

async function resumeLostAgent({ isAgentExitCandidate, resumeTaskSession }: Awaited<ReturnType<typeof loadResume>>, target: RestoreTarget, midTurn: boolean): Promise<RestoreOutcome> {
	const task = await data.getTask(await data.getProject(target.projectId), target.taskId);
	if (!isAgentExitCandidate(task)) throw new Error("the task is no longer active");
	const outcome = await resumeTaskSession(target.taskId, { refuseLive: true, refuseFresh: true });
	if (outcome.kind === "already-running") return { kind: "already-running" };
	const { panes } = outcome.result;
	if (midTurn && panes[0]?.status === "resumed" && !panes[0].mode.startsWith("fresh")) void deliverContinueNote(target);
	const restored = panes.filter((pane) => pane.status === "resumed").length;
	return restored === panes.length ? { kind: "resumed" } : { kind: "partial", detail: `${restored} of ${panes.length} agent panes came back` };
}

async function resumeAll(lost: readonly LostAgentRecord[]): Promise<void> {
	const midTurn = new Set(lost.filter((agent) => agent.midTurn).map((agent) => agent.taskId));
	const targets = lost.map(({ taskId, projectId, seqLabel }): RestoreTarget => ({ taskId, projectId, seqLabel, returnTo: null }));
	const modules = await loadResume();
	const summary = await restoreTaskSessions(targets, { resume: (target) => resumeLostAgent(modules, target, midTurn.has(target.taskId)) });
	log.info("Lost agents resumed", { total: summary.total, resumed: summary.resumed, midTurn: midTurn.size, failed: summary.failed.map((f) => ({ taskId: f.taskId.slice(0, 8), reason: f.reason })) });
	pushRestoreSummary(summary);
}

export const agentLossHandlers = {
	getAgentLossNotice: async (): Promise<AgentLossNotice | null> => agentLoss.notice(),
	/** The click is the consent: no dialog per task. Runs in the background; one toast reports the result. */
	resumeLostAgents: async (params: { id: string }): Promise<{ resuming: number }> => {
		const lost = agentLoss.beginResume(params.id);
		if (!lost) return { resuming: 0 };
		let limit: ReturnType<typeof setTimeout> | undefined;
		const expired = new Promise<void>((resolve) => { limit = setTimeout(resolve, RESUME_LIMIT_MS); });
		void Promise.race([resumeAll(lost), expired])
			.catch((err) => log.error("Resuming the lost agents failed", { error: String(err) }))
			.finally(() => {
				clearTimeout(limit);
				agentLoss.finishResume();
			});
		return { resuming: lost.length };
	},
	dismissAgentLossNotice: async (params: { id: string }): Promise<void> => agentLoss.dismiss(params.id),
};
