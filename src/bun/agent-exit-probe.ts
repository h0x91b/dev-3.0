import type { ObservedAgent } from "./agent-loss";
import { agentLoss } from "./agent-loss-live";
import { latestAgentLaunch } from "./agent-session-receipts";
import { terminalIsSecondary } from "./harness-sender";
import type { Project, Task } from "../shared/types";
import { ACTIVE_STATUSES, isCoordinatorTask, taskSeqLabel } from "../shared/types";
import * as data from "./data";
import { createLogger } from "./logger";
import { getPushMessage } from "./rpc-handlers";
import { nativeTaskPanesAlive } from "./native-task-panes";
import { taskTerminalBackendIdentity } from "./task-terminal-backend";
import { DEFAULT_TMUX_SOCKET, taskSessionName, tmux } from "./tmux";
import { type MainAgentLiveness, type ProcessTable, processTable, taskMainAgentLiveness } from "./scheduled-message-author";

const log = createLogger("agent-exit-probe");

const TICK_INTERVAL_MS = 60_000;
/** After an agent crashed: long enough for the others of a mass kill to go down too. */
const SOON_MS = 5_000;

let timer: ReturnType<typeof setInterval> | null = null;
let soon: ReturnType<typeof setTimeout> | null = null;
let tickInFlight = false;

/** What one probe pass does to a task's {@link Task.agentExitedAt}. */
export type AgentExitDecision = "mark" | "clear" | "keep";

/**
 * A task whose agent should be running in a live terminal: active, launched, not
 * parked, and not already known to have no terminal at all (`runtime: "idle"`).
 */
export function isAgentExitCandidate(task: Task): boolean {
	if (terminalIsSecondary(task) || task.hibernated || task.draft || task.preparing || task.shuttingDown) return false;
	if (!task.worktreePath || !ACTIVE_STATUSES.includes(task.status)) return false;
	if (task.runtimeState?.runtime === "idle") return false;
	return (task.sessionState?.panes?.length ?? 0) > 0;
}

/**
 * The per-task decision. `exited` marks, `alive` clears, and `unknown` leaves the
 * flag alone — a guess never marks. A task that is no longer a candidate loses a
 * stale flag whatever the probe said.
 */
export function agentExitDecision(task: Task, liveness: MainAgentLiveness | null): AgentExitDecision {
	const flagged = !!task.agentExitedAt;
	if (!isAgentExitCandidate(task)) return flagged ? "clear" : "keep";
	if (liveness === "exited") return flagged ? "keep" : "mark";
	if (liveness === "alive") return flagged ? "clear" : "keep";
	return "keep";
}

/**
 * Keeps {@link Task.agentExitedAt} true to the process table: set when the main
 * agent exited and its pane shows only a shell, cleared once an agent runs again
 * or the task stops being a candidate. Runs beside the keep-alive watchdog.
 */
export function startAgentExitProbe(): void {
	if (timer) return;
	log.info("Agent exit probe started", { tickMs: TICK_INTERVAL_MS });
	void tick();
	timer = setInterval(() => void tick(), TICK_INTERVAL_MS);
}

export function stopAgentExitProbe(): void {
	if (timer) {
		clearInterval(timer);
		timer = null;
	}
	if (soon) clearTimeout(soon);
	soon = null;
}

/** An agent just crashed: look at all of them now instead of up to a minute later. Does nothing where the probe is off. */
export function probeAgentExitsSoon(): void {
	if (!timer || soon) return;
	soon = setTimeout(() => {
		soon = null;
		if (tickInFlight) probeAgentExitsSoon();
		else void tick();
	}, SOON_MS);
}

/** Proof only: a tmux that does not answer says nothing about its sessions. */
async function terminalGone(task: Task): Promise<boolean> {
	try {
		if (taskTerminalBackendIdentity(task) === "native") return !await nativeTaskPanesAlive(task.id);
		return !await tmux.hasSession(taskSessionName(task.id), { socket: task.tmuxSocket ?? DEFAULT_TMUX_SOCKET });
	} catch {
		return false;
	}
}

async function observed(project: Project, task: Task, liveness: MainAgentLiveness | null): Promise<ObservedAgent> {
	const base = {
		agent: { taskId: task.id, projectId: project.id, seqLabel: taskSeqLabel(task) },
		coordinator: isCoordinatorTask(task),
		working: task.status === "in-progress",
	};
	if (liveness === "alive") return { ...base, health: "alive" };
	const gone = liveness !== "exited" && agentLoss.wasAlive(task.id) && await terminalGone(task);
	if (liveness !== "exited" && !gone) return { ...base, health: "unknown" };
	const launch = latestAgentLaunch(task.id)?.record;
	return { ...base, health: "dead", terminalGone: gone, exitCode: launch?.exitedAt != null ? launch.exitCode : null };
}

async function tick(): Promise<void> {
	if (tickInFlight) return; // never overlap ticks
	// Liveness is `unknown` on Windows, and `unknown` never changes anything.
	if (process.platform === "win32") return;
	tickInFlight = true;
	try {
		let table: ProcessTable | undefined;
		const sharedTable = async () => (table ??= await processTable());
		const projects = [...await data.loadProjects(), ...await data.loadVirtualProjects()];
		const pass: ObservedAgent[] = [];
		let complete = true;
		for (const project of projects) {
			try {
				complete = await tickProject(project, sharedTable, pass) && complete;
			} catch (err) {
				complete = false;
				log.error("Agent exit probe failed for project", { projectId: project.id, error: String(err) });
			}
		}
		// A task missing from a partial pass would read as finished and drop out of the notice.
		if (complete) agentLoss.observe(pass);
	} catch (err) {
		log.error("Agent exit probe failed", { error: String(err) });
	} finally {
		tickInFlight = false;
	}
}

/** Adds every candidate to `pass`; false when one of them could not be checked. */
async function tickProject(project: Project, sharedTable: () => Promise<ProcessTable>, pass: ObservedAgent[]): Promise<boolean> {
	let complete = true;
	const tasks = await data.loadTasks(project);
	for (const task of tasks) {
		try {
			let liveness = isAgentExitCandidate(task) ? await taskMainAgentLiveness(task, await sharedTable()) : null;
			let decision = agentExitDecision(task, liveness);
			// The shared table may predate an agent started by hand since: confirm on a fresh one before marking.
			if (decision === "mark") {
				liveness = await taskMainAgentLiveness(task);
				decision = agentExitDecision(task, liveness);
			}
			if (isAgentExitCandidate(task)) pass.push(await observed(project, task, liveness));
			if (decision === "keep") continue;
			await applyDecision(project, task, liveness);
		} catch (err) {
			complete = false;
			log.error("Agent exit check failed for task", { taskId: task.id.slice(0, 8), error: String(err) });
		}
	}
	return complete;
}

/** Exported for unit tests — the locked write; it re-decides on the fresh task and its main pane. */
export async function applyDecision(project: Project, task: Task, liveness: MainAgentLiveness | null): Promise<void> {
	let wrote: AgentExitDecision = "keep";
	const { task: updated } = await data.updateTaskWith(project, task.id, (current) => {
		wrote = agentExitDecision(current, liveness);
		// A restart gives the main pane a new id: the verdict was about the old one.
		if (wrote === "mark" && current.sessionState?.panes?.[0]?.paneId !== task.sessionState?.panes?.[0]?.paneId) wrote = "keep";
		if (wrote === "mark") return { updates: { agentExitedAt: new Date().toISOString() }, result: null };
		if (wrote === "clear") return { updates: { agentExitedAt: undefined }, result: null };
		return { updates: {}, result: null };
	});
	if (wrote === "keep") return;
	log.info(wrote === "mark" ? "Agent exited; task marked" : "Agent exit mark cleared", { taskId: task.id.slice(0, 8) });
	getPushMessage()?.("taskUpdated", { projectId: project.id, task: updated });
}
