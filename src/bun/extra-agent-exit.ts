/**
 * Ends one extra agent's session on request, after its turn is over. A handoff also uses it on the
 * former main agent once a chat holds the role: that one quits and its pane stays.
 *
 * `dev3 agent exit` runs INSIDE the agent's turn. Killing the pane at once would cut
 * the CLI call and the turn with it; typing `/exit` at once would land in a busy
 * agent. So the command only schedules the exit, and the Stop hook of that pane is
 * both the trigger and the proof that a prompt is there to type into. Nothing here
 * survives a restart: a forgotten schedule leaves a running agent, never a broken one.
 *
 * See `decisions/2026/11/27/extra-agent-exit-after-turn-end.md`.
 */

import { basename } from "node:path";
import { getAgentAdapter } from "../shared/agent-adapters";
import type { ExtraAgentExitWait } from "../shared/agent-exit";
import { findAgentConfig } from "../shared/agent-live-models";
import { mainPaneEntry } from "../shared/main-pane-entry";
import type { CodingAgent, PaneSessionEntry, Project, Task } from "../shared/types";
import { agentPidsUnder, readAgentProcessEvidence, resolveAgentExitTargets, waitForPanesToEmpty, type AgentExitTarget } from "./agent-graceful-exit";
import { agentMessageHoldKey, isPaneBeingTyped, onPaneTypingEnded, withPaneClaimed } from "./agent-message-hold";
import { addressedAgentRefusal } from "./agent-message-target";
import { agentPromptLedger } from "./agent-prompt-ledger";
import { buildResumeCommand, getAllAgents } from "./agents";
import { AGENT_ACTOR } from "./board-operations/types";
import { boardPorts } from "./board-operations/runtime";
import * as taskNotes from "./board-operations/task-notes";
import * as data from "./data";
import { primaryChat } from "./harness-sender";
import { reapplyMainHalfLayout } from "./main-half-layout";
import { DEFAULT_TMUX_SOCKET } from "./tmux";
import {
	type AgentTurnEvent,
	type ExitBinding,
	type PendingExit,
	exitKey,
	finishPendingExit,
	lastTurn,
	pending,
	rememberTurn,
	resetExtraAgentExitStateForTests,
	stateGeneration,
} from "./extra-agent-exit-state";
import { createLogger } from "./logger";
import { noteAgentTurnEnded } from "./turn-end-feed";
import { deliverPaneInput, newPaneInputDeliveryId, pinTaskPane } from "./pane-input";
import { readPaneAgentIdentity } from "./scheduled-message-author";
import { taskTerminalBackendIdentity } from "./task-terminal-backend";

export type { AgentTurnEvent } from "./extra-agent-exit-state";

const log = createLogger("extra-agent-exit");

/** No Stop within this long after scheduling: the pane is closed without typing anything. */
export const EXTRA_AGENT_EXIT_DEADLINE_MS = 300_000;
/** Lets the Stop hook process itself finish before its pane is typed into. */
export const EXTRA_AGENT_EXIT_SETTLE_MS = 1_000;

type ExitTrigger = "turn-ended" | "idle" | "deadline";

/**
 * A Stop counts when it is proved to come from the pane's interactive agent: its session is
 * the one recorded for the pane; or, with none recorded, a Codex session that is interactive
 * (not a nested `codex exec`); or any other harness. A prompt always counts: it can only
 * postpone an exit.
 */
async function stopIsPaneAgents(task: Task, paneId: string, sessionId: string | null, isInteractiveCodex?: () => Promise<boolean>): Promise<boolean> {
	const recorded = task.sessionState?.panes?.find((pane) => pane.paneId === paneId)?.sessionId;
	if (recorded) return !sessionId || recorded === sessionId;
	if (!isInteractiveCodex) return true;
	return sessionId ? isInteractiveCodex() : false;
}

/** What a pane's agent last reported; fed by the same hooks that move the card. */
export async function recordAgentTurnEvent(
	task: Task,
	paneId: string,
	event: AgentTurnEvent,
	sessionId: string | null,
	isInteractiveCodex?: () => Promise<boolean>,
): Promise<void> {
	const key = exitKey(task.id, paneId);
	const generation = stateGeneration(task.id, paneId);
	if (event === "Stop" && !(await stopIsPaneAgents(task, paneId, sessionId, isInteractiveCodex))) {
		log.debug("stop report not proved to be the pane agent's ignored", { taskId: task.id.slice(0, 8), paneId });
		return;
	}
	if (stateGeneration(task.id, paneId) !== generation) {
		log.debug("turn report dropped: its pane or task was torn down while it was judged", { taskId: task.id.slice(0, 8), paneId });
		return;
	}
	rememberTurn(key, event);
	if (event === "Stop") noteAgentTurnEnded();
	const exit = pending.get(key);
	if (!exit) return;
	if (event === "Stop") {
		if (exit.phase === "waiting") armSettle(exit, EXTRA_AGENT_EXIT_SETTLE_MS);
	} else if (exit.phase === "settling") {
		if (exit.settleTimer) clearTimeout(exit.settleTimer);
		exit.settleTimer = null;
		exit.phase = "waiting";
	}
}

/** The pane's agent reported a prompt and no Stop since: by the hooks, its turn is still open. */
export function paneTurnOpen(taskId: string, paneId: string): boolean {
	return lastTurn.get(exitKey(taskId, paneId))?.event === "UserPromptSubmit";
}

/** Who runs in the pane now, so a later exit can tell it is still the same agent. */
export async function captureExitBinding(task: Task, target: AgentExitTarget): Promise<ExitBinding> {
	const identity = await readPaneAgentIdentity(task, target.paneId, { generation: true }).catch(() => null);
	return { author: identity?.ok ? identity.author : null, sessionId: target.entry.sessionId, rootPid: target.rootPid };
}

const pidOf = (agentProcess: string) => agentProcess.split("@")[0];

/**
 * Why the exit no longer applies to the agent it was asked for, or null. Only a pane taken
 * over by another live agent or conversation is a refusal: an agent that has left is what
 * the exit wants, so its pane is still closed.
 */
export async function exitBindingRefusal(task: Task, paneId: string, binding: ExitBinding): Promise<string | null> {
	// The main pane closed while the exit waited, and this agent took the task over: it is no extra to close now.
	// With a chat primary no terminal pane is the main agent.
	if (!primaryChat(task) && mainPaneEntry(task.sessionState?.panes ?? [])?.paneId === paneId) return `pane ${paneId} is the task's main agent now`;
	if (binding.author) {
		const refusal = await addressedAgentRefusal(task, binding.author, paneId);
		if (!refusal) return null;
		const now = await readPaneAgentIdentity(task, paneId, { generation: true }).catch(() => null);
		return now?.ok && pidOf(now.author.agentProcess) !== pidOf(binding.author.agentProcess) ? refusal : null;
	}
	const target = (await resolveAgentExitTargets(task)).find((candidate) => candidate.paneId === paneId);
	if (!target) return null;
	if (binding.sessionId && target.entry.sessionId !== binding.sessionId) return `pane ${paneId} now holds another conversation`;
	if (binding.rootPid !== null && target.rootPid !== binding.rootPid) return `pane ${paneId} was restarted`;
	return null;
}

/**
 * Plan the exit. `self`: the caller is that agent, so its own turn is running and the
 * next Stop is its end — unless one already arrived after the request started (the turn
 * ended while a dialog was open). Another agent that is idle (its last report was a Stop)
 * is closed at once; a busy or unknown one waits for its next Stop, up to the deadline.
 * `now` skips the wait for another agent that reported no running turn: the quit command
 * is typed at once, and the pane is closed after the usual quit wait whether or not it was
 * heard. A turn it did report still runs to its end: the user approved a close after it.
 */
export function scheduleExtraAgentExit(
	task: Task,
	paneId: string,
	opts: { self: boolean; binding: ExitBinding; requestedAt?: number; now?: boolean },
): { scheduled: true; already: boolean; wait: ExtraAgentExitWait } {
	const key = exitKey(task.id, paneId);
	const hurry = !!opts.now && !opts.self;
	const already = scheduledExtraAgentExitWait(task.id, paneId, { now: hurry });
	if (already) return { scheduled: true, already: true, wait: already };
	const exit: PendingExit = {
		projectId: task.projectId,
		taskId: task.id,
		paneId,
		self: opts.self,
		binding: opts.binding,
		requestedAt: opts.requestedAt ?? Date.now(),
		phase: "waiting",
		deadlineAt: Date.now() + EXTRA_AGENT_EXIT_DEADLINE_MS,
		cancelled: false,
		typed: false,
		closing: false,
		deadlineTimer: setTimeout(() => onDeadline(exit), EXTRA_AGENT_EXIT_DEADLINE_MS),
		settleTimer: null,
	};
	pending.set(key, exit);
	log.info("extra agent exit scheduled", { taskId: task.id.slice(0, 8), paneId, self: opts.self, now: hurry });
	const report = lastTurn.get(key);
	if (opts.self) {
		if (report?.event === "Stop" && report.at > exit.requestedAt) armSettle(exit, 0);
	} else if (hurry) {
		hurryExit(exit);
	} else if (report?.event === "Stop" && !paneBusy(exit)) {
		begin(exit, "idle");
	}
	return { scheduled: true, already: false, wait: exit.phase === "running" ? "now" : pendingWait(exit) };
}

/** What the pane's already scheduled exit waits on (null: none is), hurrying it first when `now`. */
export function scheduledExtraAgentExitWait(taskId: string, paneId: string, opts: { now?: boolean } = {}): ExtraAgentExitWait | null {
	const exit = pending.get(exitKey(taskId, paneId));
	if (!exit) return null;
	if (opts.now && !exit.self) hurryExit(exit);
	return exit.phase === "running" ? "now" : pendingWait(exit);
}

function pendingWait(exit: PendingExit): ExtraAgentExitWait {
	if (exit.self) return "turn-end";
	return lastTurn.has(exitKey(exit.taskId, exit.paneId)) ? "turn-end" : "unknown";
}

/** The turn is open, or a prompt is up (a background subagent's outlives the Stop). */
const agentBusy = (exit: PendingExit) => lastTurn.get(exitKey(exit.taskId, exit.paneId))?.event === "UserPromptSubmit"
	|| agentPromptLedger.isPromptOpen(exit.taskId, exit.paneId);

/** Nothing may be typed: the agent is busy, or a message is going in, which Ctrl-C would clear before its Enter. */
const paneBusy = (exit: PendingExit) => agentBusy(exit) || isPaneBeingTyped(exit.taskId, exit.paneId);

/** Start a waiting exit whose turn has ended (for `self`, after the request) once nothing holds its pane. */
function resumeIfIdle(exit: PendingExit): void {
	const report = lastTurn.get(exitKey(exit.taskId, exit.paneId));
	const turnOver = report?.event === "Stop" && (!exit.self || report.at > exit.requestedAt);
	if (exit.phase === "waiting" && turnOver && !paneBusy(exit)) armSettle(exit, EXTRA_AGENT_EXIT_SETTLE_MS);
}

// A prompt that closes after the Stop brings no further turn event to start the exit.
agentPromptLedger.onPromptClosed((taskId, paneId) => {
	const exit = pending.get(exitKey(taskId, paneId));
	if (exit) resumeIfIdle(exit);
});

// Typing that ended may have started a turn: a full settle, also for an exit already in one, lets it be reported.
onPaneTypingEnded((taskId, paneId) => {
	const exit = pending.get(exitKey(taskId, paneId));
	if (exit?.phase === "settling") armSettle(exit, EXTRA_AGENT_EXIT_SETTLE_MS);
	else if (exit) resumeIfIdle(exit);
});

/** How long the pane's scheduled exit may still wait before its pane is closed hard; the full deadline when none is pending. */
export function extraAgentExitDeadlineMs(taskId: string, paneId: string): number {
	const exit = pending.get(exitKey(taskId, paneId));
	return exit ? Math.max(0, exit.deadlineAt - Date.now()) : EXTRA_AGENT_EXIT_DEADLINE_MS;
}

/** `--now`: ask an agent with no reported turn to quit at once; a reported turn is never cut. */
function hurryExit(exit: PendingExit): void {
	if (!paneBusy(exit)) begin(exit, "idle");
}

/** A turn ended: type after a short settle, unless a new prompt arrives first. */
function armSettle(exit: PendingExit, delayMs: number): void {
	exit.phase = "settling";
	if (exit.settleTimer) clearTimeout(exit.settleTimer);
	const fire = () => {
		exit.settleTimer = null;
		if (exit.phase !== "settling") return;
		if (paneBusy(exit)) exit.phase = "waiting";
		else begin(exit, "turn-ended");
	};
	if (delayMs > 0) exit.settleTimer = setTimeout(fire, delayMs);
	else fire();
}

function onDeadline(exit: PendingExit): void {
	if (exit.phase !== "running") begin(exit, "deadline");
}

function begin(exit: PendingExit, trigger: ExitTrigger): void {
	if (exit.phase === "running") return;
	exit.phase = "running";
	if (exit.settleTimer) clearTimeout(exit.settleTimer);
	exit.settleTimer = null;
	if (trigger === "deadline") clearTimeout(exit.deadlineTimer);
	void runExit(exit, trigger).then((outcome) => afterRun(exit, outcome));
}

function afterRun(exit: PendingExit, outcome: "finished" | "wait-again"): void {
	if (outcome === "finished") {
		finishPendingExit(exit);
		return;
	}
	// A teardown that cancelled the run has already dropped the exit: nothing is re-armed.
	if (exit.cancelled) return;
	// A new turn or an open prompt held it before anything was typed: wait, under the original deadline.
	exit.phase = "waiting";
	if (Date.now() >= exit.deadlineAt) begin(exit, "deadline");
	// The prompt may have closed while the run was on its way back: no event would follow.
	else resumeIfIdle(exit);
}

type LabelledEntry = Pick<PaneSessionEntry, "agentCmd" | "agentId" | "configId">;

/** The agent as the user knows it, from an already loaded registry. */
export function agentLabelFrom(agents: readonly CodingAgent[], entry: LabelledEntry): string {
	const agent = agents.find((candidate) => candidate.id === entry.agentId);
	if (!agent) return basename(entry.agentCmd);
	const config = findAgentConfig(agent, entry.configId);
	const geo = config?.bedrockGeo && (config.bedrockGeo === "global" ? "Global" : config.bedrockGeo.toUpperCase());
	return config ? `${agent.name} / ${config.name}${geo ? ` (${geo})` : ""}` : agent.name;
}

/** The agent as the user knows it: its name and preset, else the command it runs. */
export async function extraAgentLabel(entry: LabelledEntry): Promise<string> {
	try {
		return agentLabelFrom(await getAllAgents(), entry);
	} catch (error) {
		log.warn("could not read the agent registry for a label", { error: String(error) });
	}
	return basename(entry.agentCmd);
}

type TypeOutcome = "typed" | "not-typed" | "busy" | "cancelled";

/**
 * The pane is checked before the delivery and again by the executor before each stage: a prompt
 * that opens mid-program would take the later keys as its answer. A retry starts at Ctrl-C.
 */
async function typeExitCommand(task: Task, target: AgentExitTarget, exit: PendingExit): Promise<TypeOutcome> {
	const { entry, paneId } = target;
	const program = getAgentAdapter(entry.agentCmd, entry.agentFamily ?? undefined).exitProgram();
	if (!program) {
		log.info("no quit command for this agent", { taskId: task.id.slice(0, 8), paneId, agentCmd: entry.agentCmd });
		return "not-typed";
	}
	const evidence = await readAgentProcessEvidence();
	// A pane whose agent already left holds a shell; a slash command typed there is a stray command.
	if (evidence && agentPidsUnder(target, evidence).length === 0) {
		log.info("the agent already left its pane, nothing to type", { taskId: task.id.slice(0, 8), paneId });
		return "not-typed";
	}
	// Pinning awaits, so it comes first: nothing may await between the checks below and the keystrokes.
	const pin = await pinTaskPane(task, paneId).catch((error): { ok: false; detail: string } => ({ ok: false, detail: String(error) }));
	if (!pin.ok) {
		log.warn("quit command not delivered", { taskId: task.id.slice(0, 8), paneId, detail: pin.detail });
		return "not-typed";
	}
	if (exit.cancelled) return "cancelled";
	if (paneBusy(exit)) return "busy";
	exit.typed = true;
	try {
		const key = agentMessageHoldKey(taskTerminalBackendIdentity(task) === "native" ? "native" : "tmux", task.id, paneId);
		// Claimed, so a message waits instead of landing between the quit command and its Enter.
		const outcome = await withPaneClaimed(key, () => deliverPaneInput(task, {
			deliveryId: newPaneInputDeliveryId("extra-agent-exit"),
			incarnation: pin.incarnation,
			stages: program,
			attempt: 1,
		}, { mayType: () => !exit.cancelled && !agentBusy(exit) }));
		if (!outcome) {
			exit.typed = false;
			return "busy";
		}
		if (outcome.status !== "delivered" && outcome.reason === "held-by-caller") {
			exit.typed = false;
			return exit.cancelled ? "cancelled" : "busy";
		}
		if (outcome.status === "delivered" || outcome.status === "indeterminate") {
			clearTimeout(exit.deadlineTimer);
			return "typed";
		}
		log.warn("quit command not delivered", { taskId: task.id.slice(0, 8), paneId, status: outcome.status, reason: outcome.reason, detail: outcome.detail });
	} catch (error) {
		log.warn("quit command could not be sent", { taskId: task.id.slice(0, 8), paneId, error: String(error) });
	}
	exit.typed = false;
	return "not-typed";
}

async function waitForAgentToLeave(task: Task, target: AgentExitTarget): Promise<boolean> {
	const taskId = task.id.slice(0, 8);
	const waited = await waitForPanesToEmpty([target]);
	if (waited.kind === "timed-out") log.warn("the agent did not leave on request", { taskId, paneId: target.paneId, elapsedMs: waited.elapsedMs });
	return waited.kind === "exited";
}

async function paneIsLive(project: Project, taskId: string, paneId: string): Promise<boolean> {
	const task = await data.getTask(project, taskId);
	return (await resolveAgentExitTargets(task)).some((candidate) => candidate.paneId === paneId);
}

type CloseOutcome = "closed" | "open" | "cancelled" | "replaced";

const sameIncarnation = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Backend-neutral close. An agent that quit often takes its pane with it, so absence is
 * checked first and again after a failed close; every other failure still throws. Neither
 * backend's close takes an incarnation, so the pane is pinned before the preflight and
 * again right before the kill, and a teardown that cancelled the exit is checked at each
 * step: nothing awaits between the last check and the kill call.
 */
async function closePane(project: Project, exit: PendingExit): Promise<CloseOutcome> {
	const { taskId, paneId } = exit;
	const pinNow = async () => {
		const pin = await pinTaskPane(await data.getTask(project, taskId), paneId).catch(() => null);
		return pin?.ok ? pin.incarnation : null;
	};
	const before = await pinNow();
	if (exit.cancelled) return "cancelled";
	if (!(await paneIsLive(project, taskId, paneId))) {
		if (exit.cancelled) return "cancelled";
		await reconcileClosedPane(project, taskId, paneId);
		return "closed";
	}
	const { taskPanesHandlers } = await import("./rpc-handlers/task-panes");
	const after = await pinNow();
	if (exit.cancelled) return "cancelled";
	if (before && after && !sameIncarnation(before, after)) return "replaced";
	try {
		const state = await taskPanesHandlers.taskPaneAction({ taskId, action: { kind: "close", paneId } });
		return state.panes.some((pane) => pane.paneId === paneId) ? "open" : "closed";
	} catch (error) {
		if (await paneIsLive(project, taskId, paneId)) throw error;
		if (exit.cancelled) return "cancelled";
		log.info("the pane left while it was being closed", { taskId: taskId.slice(0, 8), paneId });
		await reconcileClosedPane(project, taskId, paneId);
		return "closed";
	}
}

/** The kill path cleans sessionState only when it kills; a pane that died on its own is reconciled here. Native panes keep no registry entry, so only the window is re-cut. */
async function reconcileClosedPane(project: Project, taskId: string, paneId: string): Promise<void> {
	const task = await data.getTask(project, taskId);
	if (taskTerminalBackendIdentity(task) === "native") return reapplyMainHalfLayout(task, task.tmuxSocket ?? DEFAULT_TMUX_SOCKET);
	const { handlePaneExited } = await import("./rpc-handlers/tmux-pty/task-launch");
	await handlePaneExited(taskId, paneId);
}

function describeClosure(label: string, paneId: string, self: boolean, sessionId: string | null, resume: string | null): string {
	const who = self ? "self-exit" : "closed by another agent";
	return `Closed extra agent ${label} (pane ${paneId}, ${who}). Conversation: ${sessionId ?? "id unknown"}.${resume ? ` Resume: ${resume}` : ""}`;
}

function stopped(exit: PendingExit, where: string): boolean {
	if (!exit.cancelled) return false;
	log.info("extra agent exit cancelled", { taskId: exit.taskId.slice(0, 8), paneId: exit.paneId, where });
	return true;
}

const addNote = (project: Project, taskId: string, text: string) => taskNotes.addNote(boardPorts, project, taskId, text, AGENT_ACTOR);

/** A chat holds the main role and this pane is the terminal agent that had it. */
const isFormerMain = (task: Task, paneId: string) => !!primaryChat(task) && mainPaneEntry(task.sessionState?.panes ?? [])?.paneId === paneId;

/** The former main agent's pane is never closed: the last pane ends the terminal session. */
async function stopKeepingPane(exit: PendingExit, target: AgentExitTarget, left: boolean): Promise<void> {
	if (left) return;
	const evidence = await readAgentProcessEvidence();
	if (evidence && agentPidsUnder(target, evidence).length === 0) return;
	const { stopFormerPrimary } = await import("./stop-former-primary");
	await stopFormerPrimary(exit.projectId, exit.taskId, exit.paneId);
	// The note that follows makes clients re-read the pane: the signalled agent must be gone by then.
	const waited = await waitForPanesToEmpty([target]);
	if (waited.kind !== "timed-out") return;
	// Something else left running in the pane is fine; only a surviving agent fails the stop.
	const after = await readAgentProcessEvidence(0);
	if (!after || agentPidsUnder(target, after).length > 0) throw new Error("It was asked to stop but may still be running.");
}

/** Never throws: the caller is a timer, and every outcome is in the log. */
async function runExit(exit: PendingExit, trigger: ExitTrigger): Promise<"finished" | "wait-again"> {
	const taskId = exit.taskId.slice(0, 8);
	try {
		const project = await data.getProject(exit.projectId);
		// Read under the write lock: a role change still being saved is seen, and a later one is refused while this pends.
		const task = await data.withTasksLock(project, () => data.getTask(project, exit.taskId));
		const target = (await resolveAgentExitTargets(task)).find((candidate) => candidate.paneId === exit.paneId);
		if (!target || stopped(exit, "at the start")) {
			if (!target) log.info("extra agent pane is already gone", { taskId, paneId: exit.paneId, trigger });
			return "finished";
		}
		// Read before anything is killed: the pane's entry leaves the task with it.
		const { entry } = target;
		const label = await extraAgentLabel(entry);
		const sessionId = entry.sessionId;
		const resume = sessionId ? buildResumeCommand(entry.agentCmd, sessionId, entry.agentFamily ?? undefined) : null;
		const dropped = async (reason: string) => {
			log.warn("extra agent exit dropped", { taskId, paneId: exit.paneId, trigger, reason });
			await addNote(project, exit.taskId, `Exit of extra agent ${label} in pane ${exit.paneId} was dropped: ${reason}`);
			return "finished" as const;
		};

		if (stopped(exit, "before the preflight")) return "finished";

		// Used only when the quit took the pane's entry with it: nothing is left to recognise it by.
		const wasFormerMain = isFormerMain(task, exit.paneId);
		let typed = false;
		let left = false;
		if (trigger === "deadline") {
			log.warn("no turn end within the deadline, ending the agent without typing", { taskId, paneId: exit.paneId });
		} else {
			const refusal = await exitBindingRefusal(task, exit.paneId, exit.binding);
			if (stopped(exit, "after the identity check")) return "finished";
			if (refusal) return await dropped(refusal);
			const outcome = await typeExitCommand(task, target, exit);
			if (outcome === "busy") return "wait-again";
			if (outcome === "cancelled" || stopped(exit, "before typing")) return "finished";
			typed = outcome === "typed";
			if (typed) left = await waitForAgentToLeave(task, target);
			if (stopped(exit, "after the quit wait")) return "finished";
		}

		const latest = await data.getTask(project, exit.taskId);
		const refusal = await exitBindingRefusal(latest, exit.paneId, exit.binding);
		if (stopped(exit, "before the close")) return "finished";
		if (refusal) return await dropped(refusal);
		if (trigger !== "deadline" && !typed && paneBusy(exit)) return "wait-again";
		const listed = latest.sessionState?.panes.some((pane) => pane.paneId === exit.paneId);
		if (listed ? isFormerMain(latest, exit.paneId) : wasFormerMain) {
			try {
				await stopKeepingPane(exit, target, left);
			} catch (error) {
				log.warn("the former main agent could not be stopped", { taskId, paneId: exit.paneId, error: String(error) });
				await addNote(project, exit.taskId, `Could not stop the former main agent ${label} in pane ${exit.paneId}: ${error instanceof Error ? error.message : String(error)} Stop it by hand.`);
				return "finished";
			}
			const { invalidateMainAgentChoices } = await import("./main-agent");
			invalidateMainAgentChoices(exit.taskId);
			await addNote(project, exit.taskId, `Stopped the former main agent ${label} in pane ${exit.paneId}. dev3 did not close the pane. Conversation: ${sessionId ?? "id unknown"}.${resume ? ` Resume: ${resume}` : ""}`);
			log.info("former main agent stopped", { taskId, paneId: exit.paneId, trigger });
			return "finished";
		}
		exit.closing = true;
		let closed: CloseOutcome = "closed";
		let failure: string | null = null;
		try {
			closed = await closePane(project, exit);
		} catch (error) {
			failure = error instanceof Error ? error.message : String(error);
		}
		if (stopped(exit, "during the close")) return "finished";
		if (closed === "replaced") return await dropped(`pane ${exit.paneId} was replaced before it could be closed`);
		if (closed === "open") failure = "the pane is still open after the close request";
		if (failure) {
			log.warn("the extra agent pane could not be closed", { taskId, paneId: exit.paneId, failure });
			await addNote(project, exit.taskId, `Could not close extra agent ${label} in pane ${exit.paneId}: ${failure}. Close it by hand.`);
			return "finished";
		}
		await addNote(project, exit.taskId, describeClosure(label, exit.paneId, exit.self, sessionId, resume));
		log.info("extra agent closed", { taskId, paneId: exit.paneId, trigger, self: exit.self });
	} catch (error) {
		log.warn("extra agent exit failed", { taskId, paneId: exit.paneId, trigger, error: String(error) });
	}
	return "finished";
}

/** @internal Tests only. */
export const _afterRunForTests = afterRun;

/** @internal Tests only. */
export function _resetExtraAgentExitForTests(): void {
	resetExtraAgentExitStateForTests();
}
