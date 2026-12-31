/**
 * Moves a harness task's card as its turns start and end (H4a, design D3), and puts right a card
 * left in Agent is Working by a turn that no longer runs. The mapping is `harness/board.ts`, the write `card-delivery.ts`.
 */
import { harnessChatId, harnessOwnerTaskId } from "../shared/harness-chats";
import { harnessTaskDataDir } from "../shared/project-storage";
import { isCoordinatorTask, type Project, type Task } from "../shared/types";
import { agentPromptLedger } from "./agent-prompt-ledger";
import { deliverStatus, readCard, readWhenPossible, waitingStatus } from "./card-delivery";
import { waitABit } from "./pending-card-moves";
import { getAgentRequestState } from "./agent-requests";
import { resultsDue } from "./harness/beside";
import { readLedger } from "./harness/ledger";
import { closedReasons, harnessBoardMove, harnessIdleState, turnNewerThanCard, type HarnessTurnChange } from "./harness/board";
import { isOwnHarnessEnabled } from "./harness-visibility";
import { isDev3Variant } from "../shared/dev3-agent";
import { hookMoveKeepsCustomColumn } from "../shared/agent-hooks";
import { createLogger } from "./logger";
import { DEV3_HOME } from "./paths";
import { noteAgentTurnEnded } from "./turn-end-feed";
import { recordTaskActivity } from "./task-activity";
import { raiseTurnAttention, withdrawTurnAttention } from "./turn-attention";

const log = createLogger("harness-turn-status");

function ownsCard(task: Task, key: string): boolean {
	const id = harnessChatId(key);
	if (!id) return isDev3Variant(task);
	return isOwnHarnessEnabled() && task.primaryChatId === id && !!task.harnessChats?.some((chat) => chat.id === id && chat.handoff?.state !== "preparing");
}

/** Changes of one conversation are taken in as they come, without waiting for a board write. */
const intake = new Map<string, Promise<unknown>>();

function inOrder<T>(key: string, take: () => Promise<T>): Promise<T> {
	const next = (intake.get(key) ?? Promise.resolve()).catch(() => {}).then(take);
	intake.set(key, next);
	const forget = () => void (intake.get(key) === next && intake.delete(key));
	next.then(forget, forget);
	return next;
}

/** The card of a conversation, or null when it is gone or another conversation speaks for it. */
function ownedCard(ids: { projectId: string; taskId: string }): Promise<{ project: Project; task: Task } | null> {
	const owner = harnessOwnerTaskId(ids.taskId);
	return readWhenPossible(owner, async () => {
		const card = await readCard(ids.projectId, owner);
		if (!card || ownsCard(card.task, ids.taskId)) return card;
		// It may be becoming the primary right now: that runs in the ledger's queue.
		const later = await agentPromptLedger.run(owner, () => readCard(ids.projectId, owner));
		return later && ownsCard(later.task, ids.taskId) ? later : null;
	});
}

/** An automation's history says how its run went; read once the card has moved, as the card is part of the answer. */
function noteAutomationRun(project: Project, task: Task, change: HarnessTurnChange, moved: Promise<void>): void {
	if (!task.automationId) return;
	void moved.catch(() => {})
		.then(() => import("./automation-outcomes"))
		.then(({ noteAutomationTurn }) => noteAutomationTurn(project, task, change))
		.catch((error) => log.warn("Could not note an automation run's outcome", { taskId: task.id.slice(0, 8), error: String(error) }));
}

/** The agent asked the user to close the task: that is the user's to answer, whatever still runs beside it. */
const asksToClose = (task: Task) => (["complete", "cancel"] as const).some((kind) => getAgentRequestState(kind, task.id).state === "pending");

/** Tells the user at once and asks for the card's move; the inner promise is that move's first try. */
async function applyChange(key: string, project: Project, task: Task, told: HarnessTurnChange): Promise<{ tried: Promise<void> }> {
	const change = told.kind === "ended" && told.beside && asksToClose(task) ? { ...told, beside: undefined } : told;
	if (change.kind !== "idle" && !("reminder" in change && change.reminder)) recordTaskActivity(task.id);
	// The badge a closed question raised goes down with it, whatever the card does next.
	for (const reason of closedReasons(change)) withdrawTurnAttention(task, reason);
	// A status still on its way counts as reached: this change comes after it.
	const waiting = waitingStatus(task);
	const move = harnessBoardMove(change, waiting?.status ?? task.status);
	if (!move) {
		noteAutomationRun(project, task, change, Promise.resolve());
		return { tried: Promise.resolve() };
	}
	const keepColumn = hookMoveKeepsCustomColumn(change.kind === "started", move.status) && (waiting?.keepColumn ?? true);
	const { tried } = deliverStatus(task.id, {
		projectId: project.id,
		status: move.status,
		keepColumn,
		from: task,
		owns: (current) => ownsCard(current, key),
		...(move.turnFailure ? { turnFailure: move.turnFailure } : {}),
	});
	if (move.attention) {
		await raiseTurnAttention(project, task, move.attention).catch((error) => log.warn("Could not raise a harness turn's attention", { taskId: task.id.slice(0, 8), error: String(error) }));
	}
	noteAutomationRun(project, task, change, tried);
	return { tried };
}

/** Applies one turn change to the task's card. Resolves once its move landed, gave way, failed a first try or took too long. */
export async function applyHarnessTurnChange(ids: { projectId: string; taskId: string }, change: HarnessTurnChange): Promise<void> {
	let jobs = false;
	try {
		await waitABit(inOrder(ids.taskId, async () => {
			const card = await ownedCard(ids);
			jobs = !!card && (!!card.task.coordinatorJob || isCoordinatorTask(card.task));
			return card && applyChange(ids.taskId, card.project, card.task, change);
		}).then((taken) => taken?.tried));
	} catch (error) {
		log.warn("Could not move a harness task's card", { taskId: ids.taskId.slice(0, 8), change: change.kind, error: String(error) });
	} finally {
		if (change.kind === "ended" || change.kind === "question-closed") noteAgentTurnEnded();
		// A sleeping coordinator's card follows its jobs, and a job that waited may begin.
		if (jobs) void import("./coordinator-card").then(({ jobsMoved }) => jobsMoved({ projectId: ids.projectId, taskId: harnessOwnerTaskId(ids.taskId) }));
	}
}

/**
 * What the ledger says of a card with no turn running, or null to leave it. At boot (`missed`) a card outside Agent is
 * Working counts too, when it has not moved since a turn began or a question closed: dev3 died before that move landed.
 */
function idleChange(dir: string, task: Task, boot: boolean): Extract<HarnessTurnChange, { kind: "idle" }> | null {
	const missed = boot && task.status !== "in-progress" && turnNewerThanCard(dir, task.movedAt);
	if ((waitingStatus(task)?.status ?? task.status) !== "in-progress" && !missed) return null;
	const idle = harnessIdleState(dir);
	// What its work brought starts the next turn in a moment: `recoverHarnessTask` looks again after that.
	if (boot && !missed && idle?.everRan && !idle.failed && !idle.interrupted && !idle.open && !idle.approval && resultsDue(readLedger(dir), dir)) return null;
	// A turn dev3's end cut off goes on in a moment; the second look moves the card when it did not.
	if (boot && !missed && idle?.interrupted) return null;
	return idle && missed ? { ...idle, missed } : idle;
}

async function takeIdle(ids: { projectId: string; taskId: string }, dev3Home: string, boot: boolean): Promise<{ tried: Promise<void> } | null> {
	if (!isOwnHarnessEnabled()) return null;
	try {
		return await inOrder(ids.taskId, async () => {
			const card = await ownedCard(ids);
			if (!card) return null;
			// Read in the queue: a turn that took the lock meanwhile has its own moves behind this one.
			const idle = idleChange(harnessTaskDataDir(dev3Home, card.project, ids.taskId), card.task, boot);
			if (idle && !idle.failed && !idle.interrupted && !idle.open && !idle.approval && isCoordinatorTask(card.task)) {
				const { followsJobs, jobsMoved } = await import("./coordinator-card");
				if (await followsJobs(card.project, card.task)) {
					void jobsMoved({ projectId: ids.projectId, taskId: card.task.id });
					return null;
				}
			}
			return idle && applyChange(ids.taskId, card.project, card.task, idle);
		});
	} catch (error) {
		log.warn("Could not put a harness task's card right", { taskId: ids.taskId.slice(0, 8), error: String(error) });
		return null;
	}
}

/** A card in Agent is Working whose turn no longer runs anywhere: dev3 died during it, or none ever ran. */
export async function reconcileHarnessTask(ids: { projectId: string; taskId: string }, dev3Home = DEV3_HOME): Promise<void> {
	await waitABit(takeIdle(ids, dev3Home, false).then((taken) => taken?.tried));
}

/**
 * At boot: ask for the card's right place, then send what dev3 left queued in the task's inbox (H4a-2). Neither the
 * board write nor the send is awaited: boot must not wait on a busy board, account listing or a worker for every task.
 */
export async function recoverHarnessTask(ids: { projectId: string; taskId: string }, dev3Home = DEV3_HOME): Promise<void> {
	await waitABit(takeIdle(ids, dev3Home, true));
	const sent = import("./rpc-handlers/harness-conversation")
		.then(({ drainHarnessInbox }) => drainHarnessInbox(ids, true))
		.catch((error) => log.warn("Could not send a harness task's queued messages", { taskId: ids.taskId.slice(0, 8), error: String(error) }));
	void Promise.race([sent, new Promise<void>((resolve) => void setTimeout(resolve, BOOT_RESULTS_MS).unref())]).then(() => reconcileHarnessTask(ids, dev3Home));
}

/** A card kept in Agent is Working at boot for results on their way waits no longer than this for their turn. */
const BOOT_RESULTS_MS = 60_000;
