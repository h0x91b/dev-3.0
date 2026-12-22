/**
 * The Task Watch wake engine's real seams: who the parent is and whether it can be
 * spoken to, how a wake reaches it, and when to look. Kept apart from the engine so the
 * engine runs on a fake clock and fakes everywhere, and this file stays thin.
 *
 * Delivery is `dev3 message`'s own path with `origin: "dev3"` and `hold: true`:
 *  - a terminal coordinator gets it through the pane hold, which types nothing into a
 *    permission menu, question picker or the user's half-written line (#1495, #2342);
 *  - a dev3 conversation gets it in its on-disk inbox, which never drains past a parked
 *    approval batch (`HarnessConversations.drain`). An open `ask_user` question holds nothing.
 */

import { randomUUID } from "node:crypto";
import type { Project, Task } from "../shared/types";
import { harnessConversationKey } from "../shared/harness-chats";
import { harnessTaskDataDir } from "../shared/project-storage";
import { mainPaneEntry } from "../shared/main-pane-entry";
import { DEV3_HOME } from "./paths";
import { runLockLive } from "./harness/lock";
import { lastRunHeld, pendingApproval, readLedger } from "./harness/ledger";
import { paneTurnReport } from "./extra-agent-exit-state";
import { isCoordinatorTask } from "../shared/types";
import { isDev3Variant } from "../shared/dev3-agent";
import { AGENT_PROMPT_QUEUED_FOR_HARNESS } from "../shared/agent-prompt-delivery";
import type { WakeParentState } from "../shared/task-watch-wake";
import * as data from "./data";
import { primaryChat } from "./harness-sender";
import { createLogger } from "./logger";
import { listOptedInParents, readWakeFile } from "./task-watch-wake-store";
import { realClock, TaskWatchWakeEngine, type WakeClock, type WakeDeliveryResult, type WakeParentRef, type WakeParentView, type WakeTargetsSource } from "./task-watch-wake";

const log = createLogger("task-watch-wake");

/**
 * Whether a parent can take a wake now. Anything short of a provably live agent is not
 * receivable, and nothing here ever launches, resumes or wakes one.
 */
export function wakeParentStateOf(task: Task): WakeParentState {
	if (task.status === "completed" || task.status === "cancelled") return "closed";
	if (!isCoordinatorTask(task)) return "not-coordinator";
	if (task.hibernated) return "hibernated";
	if (task.draft || task.preparing || task.shuttingDown || task.status === "todo") return "no-live-agent";
	// Has Questions on a dev3 conversation may only be an open question: `harnessWakeState` tells what really holds it.
	if (isDev3Variant(task) || primaryChat(task)) return "receivable";
	if (task.status === "user-questions") return "waiting-on-user";
	if (task.agentExitedAt || task.launchFailure) return "no-live-agent";
	if (task.runtimeState?.runtime === "idle") return "no-live-agent";
	return (task.sessionState?.panes?.length ?? 0) > 0 ? "receivable" : "no-live-agent";
}

/** PR numbers the parent has its own `dev3 pr watch` on: those merges already reach it. */
export function parentWatchedPrs(task: Task): Set<number> {
	return new Set((task.prWatches ?? []).map((watch) => watch.prNumber).filter((n): n is number => typeof n === "number"));
}

async function loadParent(ref: WakeParentRef): Promise<{ project: Project; task: Task } | null> {
	try {
		const project = await data.getProject(ref.projectId);
		return { project, task: await data.getTask(project, ref.parentTaskId) };
	} catch {
		return null;
	}
}

/**
 * A dev3 conversation takes a wake only while it is idle and nothing waits: no run (a
 * live run lock in any dev3 process), no parked approval batch, no queue the user
 * stopped. The agent's open questions do not count: it goes on beside them. Everything here is on disk, so it holds across processes.
 * Enqueued into an idle conversation, the wake starts its turn at once and never sits
 * in the inbox where a later opt-out could not reach it.
 */
export function harnessWakeState(project: Project, task: Task): "idle" | "busy" | "waiting-on-user" | "unknown" {
	try {
		const dir = harnessTaskDataDir(DEV3_HOME, project, harnessConversationKey(task.id, primaryChat(task) ?? null));
		if (runLockLive(dir)) return "busy";
		const ledger = readLedger(dir);
		if (pendingApproval(ledger) || lastRunHeld(ledger, dir)) return "waiting-on-user";
		return "idle";
	} catch {
		return "unknown";
	}
}

/** The parent's state with its turn taken into account: a running turn is never interrupted. */
export function wakeParentLiveState(project: Project, task: Task): WakeParentState {
	const state = wakeParentStateOf(task);
	if (state !== "receivable") return state;
	if (isDev3Variant(task) || primaryChat(task)) {
		const harness = harnessWakeState(project, task);
		return harness === "idle" ? "receivable" : harness;
	}
	// A terminal agent's last turn hook, where this process saw one; without one the pane hold's quiet window decides.
	const main = mainPaneEntry(task.sessionState?.panes ?? [])?.paneId;
	return main && paneTurnReport(task.id, main)?.event === "UserPromptSubmit" ? "busy" : "receivable";
}

async function parentView(ref: WakeParentRef): Promise<WakeParentView> {
	const loaded = await loadParent(ref);
	if (!loaded) return { state: "unknown", watchedPrs: new Set() };
	return { state: wakeParentLiveState(loaded.project, loaded.task), watchedPrs: parentWatchedPrs(loaded.task) };
}

/**
 * Asked when a held terminal wake is released: still opted in, and the parent still
 * reachable (not closed, asleep, waiting on the user or without its agent). The bound
 * agent check runs before it, so a replaced agent drops the wake too.
 */
export async function wakeReleaseRefusal(ref: WakeParentRef): Promise<string | null> {
	const read = await readWakeFile(ref.parentTaskId);
	if (read.kind !== "ok" || !read.file.optIn?.enabled) return "Task Watch notices were turned off";
	const loaded = await loadParent(ref);
	const state = loaded ? wakeParentLiveState(loaded.project, loaded.task) : "unknown";
	return state === "receivable" ? null : `the coordinator can no longer take it (${state})`;
}

export async function deliverWake(
	ref: WakeParentRef,
	text: string,
	subject: string,
	attempt: { wakeId: string; onDropped: (why: string) => void },
): Promise<WakeDeliveryResult> {
	// Last look before handing over, from disk: still opted in, still idle and reachable.
	const refusal = await wakeReleaseRefusal(ref);
	if (refusal) throw new Error(refusal);
	const loaded = await loadParent(ref);
	if (!loaded) throw new Error("the coordinator is gone");
	const task = loaded.task;
	// Loaded on demand: the scheduler pulls in the whole prompt-delivery stack.
	const { sendMessageImmediately } = await import("./scheduled-message-scheduler");
	const delivery = await sendMessageImmediately(task, text, null, null, {
		subject, origin: "dev3", hold: true,
		releaseCheck: { verify: () => wakeReleaseRefusal(ref), onRefused: attempt.onDropped },
	});
	const status = delivery.status === "not-delivered" ? "unconfirmed" : delivery.status;
	// A conversation's inbox is on disk; a held terminal message lives in memory until the pane goes quiet.
	const durable = delivery.status !== "held" || delivery.reason === AGENT_PROMPT_QUEUED_FOR_HARNESS;
	return { status, messageId: delivery.messageId, durable };
}

let engine: TaskWatchWakeEngine | null = null;
let unsubscribe: Array<() => void> = [];

export interface StartTaskWatchWakeOptions {
	/** Snapshot + memory overlay; wired once <seq:3102> and <seq:3103> land. */
	targets: WakeTargetsSource["targets"];
	/** Extra change feeds, e.g. <seq:3103>'s `onWatchMemoryChanged`. Each returns its unsubscribe. */
	changeFeeds?: Array<(listener: () => void) => () => void>;
	clock?: WakeClock;
}

/**
 * Start following changes. Runs with the clock-driven schedulers, so only the one app
 * process that owns them speaks (two processes would deliver every wake twice).
 */
export function startTaskWatchWake(options: StartTaskWatchWakeOptions): TaskWatchWakeEngine {
	if (engine) return engine;
	const started = new TaskWatchWakeEngine({
		clock: options.clock ?? realClock,
		bootId: randomUUID(),
		listOptedIn: listOptedInParents,
		parent: parentView,
		targets: options.targets,
		deliver: deliverWake,
	});
	engine = started;
	const note = () => started.noteChange();
	unsubscribe = [data.onBoardChanged(note), ...(options.changeFeeds ?? []).map((feed) => feed(note))];
	void started.start().catch((err) => log.warn("Task Watch wake startup pass failed", { error: String(err) }));
	log.info("Task Watch wake started");
	return started;
}

export function stopTaskWatchWake(): void {
	for (const off of unsubscribe) off();
	unsubscribe = [];
	engine?.stop();
	engine = null;
}

export function taskWatchWakeEngine(): TaskWatchWakeEngine | null {
	return engine;
}
