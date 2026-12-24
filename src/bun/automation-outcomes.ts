/**
 * How an automation's dev3 Agent runs went, read from the conversations themselves: a run that only "created a task" says
 * nothing about a turn that failed or a question nobody answered. Terminal agents tell dev3 no such thing.
 */
import { harnessTaskDataDir } from "../shared/project-storage";
import { isDev3Variant } from "../shared/dev3-agent";
import type { AutomationRunOutcome, Project, Task } from "../shared/types";
import { ACTIVE_STATUSES } from "../shared/types";
import { loadAutomations, recordRunOutcomes } from "./automations-data";
import * as data from "./data";
import { approvalSummary } from "./harness/approvals";
import { harnessTurnFailure, type HarnessTurnChange } from "./harness/board";
import { latestRun, openRetryWait, pendingApproval, readLedger } from "./harness/ledger";
import { runLockLive } from "./harness/lock";
import { questionState } from "./harness/questions";
import { liveSubagents } from "./harness/subagent-state";
import { createLogger } from "./logger";
import { DEV3_HOME } from "./paths";
import { getPushMessage } from "./rpc-handlers/shared-pure";

const log = createLogger("automation-outcomes");
const MAX_DETAIL_CHARS = 300;

const clip = (text: string) => {
	const flat = text.replace(/\s+/g, " ").trim();
	return flat.length > MAX_DETAIL_CHARS ? `${flat.slice(0, MAX_DETAIL_CHARS - 1)}…` : flat;
};

/**
 * What the ledger and the card say of a run now, null while it has had no turn. `asksWhoPays`: the chat holds its message
 * until the user agrees to an API key.
 */
export function runOutcomeOf(task: Task, dir: string, asksWhoPays: boolean): AutomationRunOutcome | null {
	const records = readLedger(dir);
	const run = latestRun(records);
	const end = run?.end;
	const failure = end ? harnessTurnFailure({ kind: "ended", outcome: end.outcome, stopCause: end.stopCause, error: end.error, failure: end.failure }) : null;
	const live = runLockLive(dir) || !!run?.planned || !!openRetryWait(records) || liveSubagents(records).length > 0;
	const done = !live && (run?.marked("completed") || (!!end && !failure && end.outcome !== "aborted"));

	const [question] = questionState(records).open;
	const parked = approvalSummary(pendingApproval(records)?.calls);
	const waits: AutomationRunOutcome | null = question ? { state: "waiting", waitsFor: "question", detail: clip(question.question) }
		: parked ? { state: "waiting", waitsFor: "approval", detail: clip(parked) }
		: asksWhoPays ? { state: "waiting", waitsFor: "payment" }
		: null;

	if (!ACTIVE_STATUSES.includes(task.status)) {
		if (task.status === "todo" && task.preparationError) return { state: "failed", detail: clip(task.preparationError) };
		if (failure) return { state: "failed", detail: failure };
		return { state: done && !waits ? "finished" : "stopped" };
	}
	if (waits) return waits;
	// A call that asks inside its running turn, or a subagent's, is not in the ledger: the card holds it.
	if (live) return task.status === "user-questions" ? { state: "waiting", waitsFor: "approval" } : { state: "working" };
	if (failure) return { state: "failed", detail: failure };
	if (done) return { state: "finished" };
	if (end?.outcome === "aborted" || run?.marked("cancelled")) return { state: "stopped" };
	return run ? { state: "failed", detail: "dev3 stopped during the turn" } : null;
}

async function asksWhoPays(task: Task): Promise<boolean> {
	if (!ACTIVE_STATUSES.includes(task.status)) return false;
	try {
		const { harnessPaymentAsked } = await import("./rpc-handlers/harness-conversation");
		return await harnessPaymentAsked({ projectId: task.projectId, taskId: task.id });
	} catch (error) {
		log.warn("Could not ask a run's chat who pays", { taskId: task.id.slice(0, 8), error: String(error) });
		return false;
	}
}

const outcomeNow = async (project: Project, task: Task) => runOutcomeOf(task, harnessTaskDataDir(DEV3_HOME, project, task.id), await asksWhoPays(task));

/** With no turn yet it is being prepared, unless its first message could not be sent: only that attempt knew why. */
const beforeAnyTurn = (task: Task, before: AutomationRunOutcome): AutomationRunOutcome =>
	before.state === "failed" ? before : { state: task.status === "user-questions" ? "failed" : "working" };

/** Brings the stored outcomes of a project's unfinished runs up to date. A run whose task is gone keeps its last one. */
export async function refreshAutomationOutcomes(project: Project): Promise<void> {
	try {
		const open = new Map((await loadAutomations(project)).flatMap((automation) => automation.runs)
			.flatMap((run) => (run.taskId && run.outcome && run.outcome.state !== "finished" ? [[run.taskId, run.outcome] as const] : [])));
		if (open.size === 0) return;
		const outcomes = new Map<string, AutomationRunOutcome>();
		for (const task of await data.loadTasks(project)) {
			const before = open.get(task.id);
			if (!before || !isDev3Variant(task)) continue;
			outcomes.set(task.id, await outcomeNow(project, task) ?? beforeAnyTurn(task, before));
		}
		if (await recordRunOutcomes(project, outcomes)) getPushMessage()?.("automationsUpdated", { projectId: project.id });
	} catch (error) {
		log.warn("Could not refresh automation outcomes", { projectId: project.id.slice(0, 8), error: String(error) });
	}
}

/** A run's chat moved: tell the history at once, with the reason of a message that never became a turn. */
export async function noteAutomationTurn(project: Project, task: Task, change: HarnessTurnChange): Promise<void> {
	const failure = change.kind === "ended" ? harnessTurnFailure(change) : null;
	if (failure && await recordRunOutcomes(project, new Map([[task.id, { state: "failed", detail: failure }]]))) {
		getPushMessage()?.("automationsUpdated", { projectId: project.id });
	}
	await refreshAutomationOutcomes(project);
}

/** The newest earlier run of the automation that waits for the user. Read from the board, so a trimmed history hides none. */
export async function waitingAutomationTask(project: Project, automationId: string): Promise<Task | null> {
	const tasks = (await data.loadTasks(project)).filter((task) => task.automationId === automationId && isDev3Variant(task) && ACTIVE_STATUSES.includes(task.status));
	const finished = new Set((await loadAutomations(project)).flatMap((each) => each.runs).flatMap((run) => (run.outcome?.state === "finished" && run.taskId ? [run.taskId] : [])));
	for (const task of tasks.sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
		// A finished run the user went on chatting with is their own conversation now.
		if (!finished.has(task.id) && (await outcomeNow(project, task))?.state === "waiting") return task;
	}
	return null;
}
