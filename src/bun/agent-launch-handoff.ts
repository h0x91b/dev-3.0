import { getAgentAdapter } from "../shared/agent-adapters";
import { DEV3_SETUP_TIMEOUT_MS, isDev3Variant } from "../shared/dev3-agent";
import { formatTaskRefFor } from "../shared/task-refs";
import { ACTIVE_STATUSES, type AgentMessageSource, getTaskTitle, type Project, type ScheduledMessageTarget, type Task, taskCompletesManually } from "../shared/types";
import { type AgentSessionRecord, latestAgentLaunch } from "./agent-session-receipts";
import * as data from "./data";
import { taskDir } from "./git";
import { takeLaunchPrompt } from "./harness-launch-prompt";
import { routesToHarness } from "./harness-sender";
import { createLogger } from "./logger";
import { isRecoveredLaunch } from "./recovered-launch";
import { sendMessageImmediately } from "./scheduled-message-scheduler";
// Push via the barrel, not ./rpc-handlers/shared — see the note in
// scheduled-message-scheduler.ts: it keeps mocked-barrel test suites from
// loading the real Electrobun-backed module.
import { pushCliAttention, pushCliToast } from "./rpc-handlers";

const log = createLogger("agent-launch-handoff");

const POLL_INTERVAL_MS = 1_000;
/** How long a pane may take to appear, and how long an ordinary boot may take. */
const MAX_WAIT_MS = 120_000;
/** A human may sit at a trust dialog for a while; the note is never typed before the receipt. */
const STARTUP_CEILING_MS = 30 * 60_000;
/** A launch that sends no start receipt must stay alive this long before a note is typed into its pane. */
const LAUNCH_SETTLE_MS = 5_000;
const STARTUP_WAIT_REASON = "A handoff note is waiting: the agent has not finished starting. Check its terminal for a prompt.";

/** Where a launched agent is told to write its reports, inside its own task dir. */
export function handoffReportsDir(project: Parameters<typeof taskDir>[0], task: Parameters<typeof taskDir>[1]): string {
	return `${taskDir(project, task)}/reports`;
}

/**
 * The note an agent-launched task receives as its first message. The cross-task
 * envelope already carries the sender's `seq` and, when the sending agent was
 * proven, the reply command, so the body only says who started this task and how
 * to answer.
 *
 * File-based reporting is the DEFAULT, not a coordinator's private convention:
 * a report is long, and a long body typed into a pane can lose its head
 * (issue #1608), while a path is a handful of bytes that always arrives whole.
 * A launcher in a dev3 conversation takes any message whole, so it gets the other
 * reason the file is worth it: the report outlives the session. Before this, every
 * coordinator sent the same instruction by hand after every single launch.
 *
 * `launcherNote` is the launcher's own standing text (`--handoff-file`), appended
 * verbatim — it never replaces the default above it.
 */
export function buildHandoffMessage(
	task: Pick<Task, "selfCompletion" | "manualCompletion" | "taskType">,
	reportsDir: string,
	launcherNote?: string | null,
	launcherReadsWhole = false,
): string {
	const why = launcherReadsWhole
		? "the file outlives this session and can be read again."
		: "a short message always arrives whole, a long one can lose its head.";
	const parts = [
		"You were started by the agent working on the task above, not by a human. " +
		"Your task description is the brief; you own how to carry it out.",
		`Report progress and your final result as a FILE under ${reportsDir}/ , then message back ` +
		`only its absolute path plus one line saying what it is — ${why} Questions and one-line status ` +
		"still go straight in a message, with the envelope's reply command when it carries one.",
	];
	if (taskCompletesManually(task)) {
		parts.push("Leave completion to the user.");
	} else if (task.selfCompletion === true) {
		parts.push(
			"Once all work is verified, reported back and preserved at the required destination, recheck `dev3 task show --json`. " +
			"If selfCompletion is still true and manualCompletion false, finish only your own task with `dev3 task move --status completed --force` instead of asking for approval. " +
			"Never do this on a hold, with pending follow-ups or unsaved work, or if unsure.",
		);
	} else {
		parts.push("Once it is reported and preserved, request completion yourself per your dev3 protocol, unless the user holds it.");
	}
	const note = launcherNote?.trim();
	if (note) parts.push(`Standing instructions from your launcher:\n${note}`);
	return parts.join("\n\n");
}

/**
 * The subject of that note. Fixed, and not a guess about anyone's content: dev3
 * wrote this body itself, so it can say what it is. Every other subject in the
 * log is the sender's own words.
 */
export const HANDOFF_SUBJECT = "Started by a peer agent";

/**
 * Deliver the handoff note into a freshly launched task once its agent can take
 * it. The launch is asynchronous (worktree + tmux + agent boot), so the task is
 * reloaded every attempt until its agent pane exists.
 *
 * A Claude session this app launched is held to evidence instead of the pane:
 * nothing is typed until that session's `SessionStart` receipt arrives, and then
 * only into the pane that sent it. Typing earlier lands in the trust dialog, whose
 * default `No, exit` the Enter confirms (#1785, #2034). There is no fallback timer
 * for it: past the boot window the card is badged, and past the ceiling the note is
 * dropped with a toast — never typed blind. An agent whose adapter names `session-capture`
 * as its ready evidence (agy) is held the same way until its hook has written a session id
 * onto the pane, then typed into that pane. A launch with no record at all (an older CLI, an app
 * restart) keeps the pane-exists rule.
 *
 * A launch that sends no SessionStart (Codex, Gemini, a Claude resume) is typed into only after it
 * has stayed alive for a settle window; an exit before that abandons the note instead of typing it
 * into the bare shell. A restart while waiting abandons it too, and so does a launch that has no
 * agent running (none started, or its pane parked after it died). Every abandoned note also
 * messages the launching task.
 *
 * A dev3 variant (Own Harness) has no pane: its note joins the conversation inbox after the start has queued its
 * description; a variant put back in To Do abandons as no agent, one whose description failed as no brief.
 *
 * Best-effort and never throws — the child still runs if the note never lands.
 */
export async function deliverLaunchHandoff(opts: {
	projectId: string;
	childTaskId: string;
	source: AgentMessageSource;
	/** The launcher's standing text, read from its `--handoff-file`. */
	launcherNote?: string | null;
	/** The preparation run the launch started: a dev3 variant's note waits for that run's description. */
	launchRunId: string | null;
	sleep?: (ms: number) => Promise<void>;
	now?: () => number;
}): Promise<boolean> {
	const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
	const now = opts.now ?? (() => Date.now());
	const startedAt = now();
	const shortId = opts.childTaskId.slice(0, 8);
	let badged = false;
	let failingSince: number | null = null;
	let boundLaunchId: string | null = null;
	let boundPaneId: string | null = null;
	let deadline = startedAt + STARTUP_CEILING_MS;
	// Without a run id (the launch did not start preparing) there is no launch prompt outcome to wait for.
	let briefSettled = !opts.launchRunId;
	let preparedAt: number | null = null;

	while (now() < deadline) {
		try {
			const project = await data.getProject(opts.projectId);
			const task = await data.getTask(project, opts.childTaskId);
			// Terminal or stopping task: the user killed, completed or is closing it mid-boot. Nothing to say.
			if (task.status === "completed" || task.status === "cancelled" || task.runtimeState?.runtime === "tearing-down") {
				log.info("Handoff abandoned — task is terminal", { taskId: shortId, status: task.status, runtime: task.runtimeState?.runtime });
				return false;
			}
			// A start that took back a kept folder was told to wait for the user: the note would hand it the brief again.
			if (!task.preparing && isRecoveredLaunch(task.id)) {
				return await abandon(project, task, opts, { kind: ACTIVE_STATUSES.includes(task.status) ? "recovered" : "no-agent" });
			}
			const panes = task.sessionState?.panes ?? [];
			// Its preparation runs the setup script, so the deadline allows for that script's own timeout.
			if (isDev3Variant(task)) deadline = startedAt + DEV3_SETUP_TIMEOUT_MS + MAX_WAIT_MS;
			if (task.preparing) {
				const runId = task.runtimeState?.runId;
				// A different run than the one launched is a cancel and retry: the note was meant for the gone run.
				if (isDev3Variant(task) && opts.launchRunId && runId && runId !== opts.launchRunId) {
					return await abandon(project, task, opts, { kind: "restarted" });
				}
				if (!isDev3Variant(task) && now() >= startedAt + MAX_WAIT_MS) break;
			} else if (isDev3Variant(task)) {
				// Failed or cancelled preparation puts it back in To Do: no agent will run.
				if (!ACTIVE_STATUSES.includes(task.status)) return await abandon(project, task, opts, { kind: "no-agent" });
				// A dev3 variant has no pane: its note follows its description, which the start queues right after preparing.
				if (!briefSettled) {
					const outcome = takeLaunchPrompt(opts.launchRunId!);
					if (outcome === "failed") return await abandon(project, task, opts, { kind: "no-brief" });
					briefSettled = outcome !== null;
				}
				if (briefSettled) return await sendHandoff(project, task, opts, null);
				// That step runs right after the persist: a gap of minutes means it never ran.
				preparedAt ??= now();
				if (now() >= preparedAt + MAX_WAIT_MS) break;
			} else if (panes.length === 0 || panes[0]!.parked) {
				// No pane, or a parked one (refused or notice-only launch, or its agent died), has no agent to take a note.
				return await abandon(project, task, opts, { kind: "no-agent" });
			} else if (waitsForSessionCapture(panes[0]!)) {
				const main = panes[0]!;
				// A relaunch brings a new pane (and its own handoff): the pane seen first is the one meant.
				if (main.paneId) {
					if (boundPaneId && main.paneId !== boundPaneId) {
						return await abandon(project, task, opts, { kind: "restarted" });
					}
					boundPaneId = main.paneId;
				}
				// Exit wins over the captured session: the pane outlives agy as a bare shell, and a hook that
				// fired just before the exit still leaves its conversation id there.
				const launch = latestAgentLaunch(task.id)?.record;
				if (launch?.exitedAt != null) return await abandon(project, task, opts, { kind: "exited", exitCode: launch.exitCode });
				if (main.sessionId) {
					return await sendHandoff(project, task, opts, main.paneId ? { kind: "pane", paneId: main.paneId } : null);
				}
				if (!badged && now() >= startedAt + MAX_WAIT_MS) {
					badged = true;
					log.warn("Handoff still waiting — the agent has not reported its session", { taskId: shortId });
					pushCliAttention({ taskId: task.id, projectId: project.id, reason: STARTUP_WAIT_REASON });
				}
			} else {
				const latest = latestAgentLaunch(task.id);
				if (!latest) {
					// No record at all: an older CLI or an app restart. Nothing says the agent is dead, so keep the pane rule.
					if (now() >= startedAt + MAX_WAIT_MS) break;
					return await sendHandoff(project, task, opts, null);
				}
				const verdict = judgeLaunch(latest, boundLaunchId, now());
				boundLaunchId = latest.id;
				if (verdict.kind === "send") return await sendHandoff(project, task, opts, verdict.target);
				if (verdict.kind === "abandon") return await abandon(project, task, opts, verdict.reason);
				if (!badged && now() >= startedAt + MAX_WAIT_MS) {
					badged = true;
					log.warn("Handoff still waiting — the agent has not finished starting", { taskId: shortId });
					pushCliAttention({ taskId: task.id, projectId: project.id, reason: STARTUP_WAIT_REASON });
				}
			}
		} catch (err) {
			log.debug("Handoff attempt failed; retrying", { taskId: shortId, error: String(err) });
			// A send that keeps throwing gets the ordinary budget, not the boot ceiling.
			failingSince ??= now();
			if (now() >= failingSince + MAX_WAIT_MS) break;
		}
		await sleep(POLL_INTERVAL_MS);
	}

	log.warn("Handoff never delivered — the agent never became ready", { taskId: shortId });
	try {
		const project = await data.getProject(opts.projectId);
		const task = await data.getTask(project, opts.childTaskId);
		await abandon(project, task, opts, { kind: "never-ready" });
	} catch {
		// The task or project vanished while we waited — nothing left to notify about.
	}
	return false;
}

type LaunchVerdict =
	| { kind: "send"; target: ScheduledMessageTarget | null }
	| { kind: "wait" }
	| { kind: "abandon"; reason: AbandonReason };

/**
 * What the task's latest launch says about typing the note. `boundLaunchId` is the launch the
 * handoff first saw: a different one now means a restart, and the note is meant for the agent that is gone.
 * A launch with start receipts is typed into only after its SessionStart, into the pane that sent it;
 * one without them (Codex, Gemini, a Claude resume) only after it has stayed alive for a settle window.
 */
export function judgeLaunch({ id, record }: { id: string; record: AgentSessionRecord }, boundLaunchId: string | null, nowMs: number): LaunchVerdict {
	if (boundLaunchId !== null && id !== boundLaunchId) return { kind: "abandon", reason: { kind: "restarted" } };
	// Exit wins over start: whatever the agent reported, its pane is a bare shell now.
	if (record.exitedAt !== null) return { kind: "abandon", reason: { kind: "exited", exitCode: record.exitCode } };
	if (record.startReceipts) {
		const target: ScheduledMessageTarget | null = record.paneId ? { kind: "pane", paneId: record.paneId } : null;
		return record.startedAt !== null ? { kind: "send", target } : { kind: "wait" };
	}
	// A random launch id never learns its pane, so the note goes to the task's main agent.
	return nowMs >= (record.launchedAt ?? 0) + LAUNCH_SETTLE_MS ? { kind: "send", target: null } : { kind: "wait" };
}

function waitsForSessionCapture(pane: { agentCmd?: string; agentFamily?: Parameters<typeof getAgentAdapter>[1] | null }): boolean {
	return !!pane.agentCmd && getAgentAdapter(pane.agentCmd, pane.agentFamily ?? undefined).readyEvidence === "session-capture";
}

/**
 * Whether the child's replies land in a dev3 conversation: the launching chat itself, or
 * the task's primary when no agent of it was proven. A terminal agent, or an unreadable
 * board, keeps the terminal wording.
 */
async function launcherReadsWhole(source: AgentMessageSource): Promise<boolean> {
	if (source.chatId) return true;
	if (source.agent) return false;
	try {
		const { resolveTaskAcrossProjects } = await import("./cli-socket/task-resolution");
		const launcher = (await resolveTaskAcrossProjects(source.taskId))?.task;
		return !!launcher && routesToHarness(launcher, { kind: "agent" });
	} catch {
		return false;
	}
}

async function sendHandoff(
	project: Project,
	task: Task,
	opts: { source: AgentMessageSource; launcherNote?: string | null },
	target: ScheduledMessageTarget | null,
): Promise<boolean> {
	// Not held: this is the first thing a just-booted agent hears, into a pane
	// nobody has typed into yet. Waiting for it to "go quiet" would leave the
	// child sitting idle for the whole window with the launcher watching.
	const body = buildHandoffMessage(task, handoffReportsDir(project, task), opts.launcherNote, await launcherReadsWhole(opts.source));
	await sendMessageImmediately(task, body, target, opts.source, {
		hold: false,
		subject: HANDOFF_SUBJECT,
	});
	log.info("Handoff delivered", { taskId: task.id.slice(0, 8), fromSeq: opts.source.seq, paneId: target?.kind === "pane" ? target.paneId : null });
	return true;
}

type AbandonReason =
	| { kind: "exited"; exitCode: number | null }
	| { kind: "restarted" }
	| { kind: "never-ready" }
	| { kind: "no-agent" }
	| { kind: "no-brief" }
	| { kind: "recovered" };

const TOAST_TEXT: Record<AbandonReason["kind"], string> = {
	exited: "This task was launched by an agent, but its agent exited before the handoff note could be delivered.",
	restarted: "This task was launched by an agent, but its agent was restarted before the handoff note could be delivered.",
	"never-ready": "This task was launched by an agent, but the handoff note could not be delivered.",
	"no-agent": "This task was launched by an agent, but no agent is running in it, so the handoff note could not be delivered.",
	"no-brief": "This task was launched by an agent, but its description could not be sent, so the handoff note was not delivered.",
	recovered: "This task picked up its folder from an interrupted run, so its agent waits for you and the handoff note was not delivered.",
};

async function abandon(project: Project, task: Task, opts: { source: AgentMessageSource }, reason: AbandonReason): Promise<false> {
	log.warn("Handoff abandoned", { taskId: task.id.slice(0, 8), reason: reason.kind, exitCode: reason.kind === "exited" ? reason.exitCode : undefined });
	notifyUndelivered(project, task, TOAST_TEXT[reason.kind]);
	await notifyLauncher(project, task, opts.source, reason);
	return false;
}

function launcherText(ref: string, reason: AbandonReason): string {
	switch (reason.kind) {
		case "exited": {
			const code = reason.exitCode !== null ? ` with code ${reason.exitCode}` : "";
			return `Task ${ref} was launched by you, but its agent exited${code} before it took the handoff note, so nothing was typed. The reason is in that task's terminal.`;
		}
		case "restarted":
			return `Task ${ref} was launched by you, but its agent was restarted before it took the handoff note, so the note was not delivered. Check that task's terminal or conversation.`;
		case "never-ready":
			return `Task ${ref} was launched by you, but its agent never became ready for the handoff note, so it was not delivered. Check that task's terminal or conversation.`;
		case "no-agent":
			return `Task ${ref} was launched by you, but no agent is running in it, so the handoff note was not delivered. Check that task's terminal or conversation.`;
		case "no-brief":
			return `Task ${ref} was launched by you, but its description could not be sent to its agent, so the handoff note was not delivered either. Check that task's conversation.`;
		case "recovered":
			return `Task ${ref} was launched by you and picked up its folder from an interrupted run. Its agent was told to wait for the user, so the handoff note was not delivered and its assignment was not sent again.`;
	}
}

/** Tell the launching task its launch did not take. Best-effort: a launcher that is gone or finished is skipped. */
async function notifyLauncher(project: Project, task: Task, source: AgentMessageSource, reason: AbandonReason): Promise<void> {
	try {
		const { resolveTaskAcrossProjects, isSeqSharedOnBoard } = await import("./cli-socket/task-resolution");
		const launcher = await resolveTaskAcrossProjects(source.taskId);
		if (!launcher) return;
		const ref = formatTaskRefFor(task.seq, project.id, launcher.project.id);
		// A variant shares its seq with its siblings, so the seq alone would not say which task failed.
		const named = task.variantIndex != null && (await isSeqSharedOnBoard(project, task)) ? `${ref} (variant ${task.variantIndex})` : ref;
		await sendMessageImmediately(launcher.task, launcherText(named, reason), null, null, {
			subject: `Launch of ${named} failed`,
			origin: "dev3",
			afterTurn: {},
		});
	} catch (err) {
		log.warn("Could not tell the launcher its launch failed", { taskId: task.id.slice(0, 8), error: String(err) });
	}
}

function notifyUndelivered(project: Project, task: Task, message: string): void {
	pushCliToast({
		taskId: task.id,
		projectId: project.id,
		message,
		level: "error",
		taskSeq: task.seq,
		taskTitle: getTaskTitle(task),
		projectName: project.name,
	});
}
