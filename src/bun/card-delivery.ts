/**
 * Brings a card to the status its dev3 Agent turn wants, however long the board file stays busy: one waiting status per
 * card, always the newest, tried again until it lands (decisions/2026/12/24/turn-status-outlives-a-busy-board.md).
 * It gives way to any move somebody else made since. Nothing is stored: after a restart the run ledger says it again.
 */
import { ACTIVE_STATUSES, type Project, type Task, type TaskStatus } from "../shared/types";
import { agentPromptLedger } from "./agent-prompt-ledger";
import { Semaphore } from "./concurrency";
import * as data from "./data";
import { isHiddenHarnessTask } from "./harness-visibility";
import { createLogger } from "./logger";
import { moveTaskIf } from "./rpc-handlers";

const log = createLogger("card-delivery");

/** A write that failed has already waited its turn at the file lock (3 times 5 s), so these only add to that. */
const RETRY_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000];
/** Cards of one board written at once: hundreds queueing for one file lock would only starve each other and everyone else. */
const LANES = 4;
/** How long a caller waits at most: an app restart must not wait for a queue behind a locked board. */
const TRY_WAIT_MS = 15_000;

/** Where a card stood when a status was asked for; a difference later means somebody moved it. */
interface Place {
	status: TaskStatus;
	customColumnId: string | null;
	movedAt: string | null;
}

export interface WantedStatus {
	projectId: string;
	status: TaskStatus;
	/** Change only the status: the card stays in its custom column. */
	keepColumn: boolean;
	/** The card as the caller read it. */
	from: Task;
	/** Whether the conversation that wants this still speaks for the card. */
	owns: (task: Task) => boolean;
}

interface Delivery {
	wanted: WantedStatus;
	/** The first try is over: the rest runs by itself. */
	tried: Promise<void>;
}

/** The first failure, then every tenth: a board stuck for hours must not fill the log. */
const worthLogging = (failures: number) => failures === 1 || failures % 10 === 0;

const deliveries = new Map<string, Delivery>();
const lanes = new Map<string, Semaphore>();

function laneOf(projectId: string): Semaphore {
	let lane = lanes.get(projectId);
	if (!lane) lanes.set(projectId, (lane = new Semaphore(LANES)));
	return lane;
}

const pause = (ms: number) =>
	new Promise<void>((resolve) => {
		const timer = setTimeout(resolve, ms);
		(timer as { unref?: () => void }).unref?.();
	});

const placeOf = (task: Task): Place => ({ status: task.status, customColumnId: task.customColumnId ?? null, movedAt: task.movedAt ?? null });

function samePlace(a: Task, b: Task): boolean {
	const [one, two] = [placeOf(a), placeOf(b)];
	return one.status === two.status && one.customColumnId === two.customColumnId && one.movedAt === two.movedAt;
}

/**
 * The task as stored, or null once a successful read of its board lacks it. Throws while the store cannot be read, which
 * a plain read reports as "not found" too; a project missing from its list is always that, as projects are never erased.
 */
export async function readCard(projectId: string, taskId: string): Promise<{ project: Project; task: Task } | null> {
	const project = await data.getProject(projectId);
	try {
		return { project, task: await data.getTask(project, taskId) };
	} catch {
		// An empty patch writes nothing, but its read under the lock tells an unreadable board from a missing task.
		try {
			const { task } = await data.updateTaskWith(project, taskId, () => ({ updates: {}, result: null }));
			return isHiddenHarnessTask(task) ? null : { project, task };
		} catch (error) {
			if (error instanceof Error && error.message === `Task not found: ${taskId}`) return null;
			throw error;
		}
	}
}

/** Runs `attempt` until it succeeds, waiting longer after each failure. `failed` hears of every one. */
async function untilDone<T>(attempt: () => Promise<T>, failed: (failures: number, waitMs: number, error: unknown) => void): Promise<T> {
	for (let failures = 1; ; failures++) {
		try {
			return await attempt();
		} catch (error) {
			const waitMs = RETRY_MS[Math.min(failures, RETRY_MS.length) - 1];
			failed(failures, waitMs, error);
			await pause(waitMs);
		}
	}
}

/** Reads for as long as the store cannot be read. */
export function readWhenPossible<T>(taskId: string, read: () => Promise<T>): Promise<T> {
	return untilDone(read, (failures, waitMs, error) => {
		if (worthLogging(failures)) log.warn("A card cannot be read: trying again", { taskId: taskId.slice(0, 8), failures, waitMs, error: String(error) });
	});
}

/** Waits for `work`, but not for a board that stays busy: past {@link TRY_WAIT_MS} the work goes on by itself. */
export async function waitABit(work: Promise<unknown>): Promise<void> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const enough = new Promise<void>((resolve) => (timer = setTimeout(resolve, TRY_WAIT_MS)));
	(timer as { unref?: () => void } | undefined)?.unref?.();
	try {
		await Promise.race([work, enough]);
	} finally {
		clearTimeout(timer);
	}
}

/** What `task` is on its way to, unless somebody moved it after that was asked for. */
export function waitingStatus(task: Task): Pick<WantedStatus, "status" | "keepColumn"> | null {
	const wanted = deliveries.get(task.id)?.wanted;
	return wanted && samePlace(wanted.from, task) ? wanted : null;
}

/** How `wanted` may still be applied to the card as it is now, or null when it must be left alone. */
function allowed(wanted: WantedStatus, task: Task): { keepColumn: boolean } | null {
	if (!ACTIVE_STATUSES.includes(task.status) || !wanted.owns(task) || task.status !== wanted.from.status) return null;
	if (samePlace(wanted.from, task)) return { keepColumn: wanted.keepColumn };
	// Put into a custom column meanwhile: it stays there, and only the status under it changes.
	const movedIntoColumn = task.customColumnId != null && task.customColumnId !== (wanted.from.customColumnId ?? null);
	return movedIntoColumn ? { keepColumn: true } : null;
}

async function place(taskId: string, delivery: Delivery): Promise<WantedStatus> {
	const card = await readCard(delivery.wanted.projectId, taskId);
	const { wanted } = delivery;
	if (!card) return wanted;
	const { task } = card;
	const how = allowed(wanted, task);
	if (!how || (task.status === wanted.status && (task.customColumnId == null || how.keepColumn))) return wanted;
	const updated = await moveTaskIf(
		{ taskId, projectId: wanted.projectId, newStatus: wanted.status, keepCustomColumn: how.keepColumn, ifStatus: task.status, skipQuestionsBadge: true },
		(fresh) => delivery.wanted === wanted && allowed(wanted, fresh)?.keepColumn === how.keepColumn,
	);
	// A newer status asked for during the write was worked out from the place the card has just left.
	const newer = delivery.wanted;
	if (newer !== wanted && updated.status === wanted.status && samePlace(newer.from, wanted.from)) delivery.wanted = { ...newer, from: updated };
	return wanted;
}

async function run(taskId: string, delivery: Delivery, firstTryOver: () => void): Promise<void> {
	let late = 0;
	await untilDone(async () => {
		for (;;) {
			const placed = await laneOf(delivery.wanted.projectId).run(() => agentPromptLedger.run(taskId, () => place(taskId, delivery)));
			// Otherwise a newer status came meanwhile, and it is next.
			if (delivery.wanted === placed) break;
		}
		// In the same tick as the check: a later wish starts a delivery of its own.
		deliveries.delete(taskId);
	}, (failures, waitMs, error) => {
		late = failures;
		if (worthLogging(failures)) log.warn("A card's status is late: trying again", { taskId: taskId.slice(0, 8), status: delivery.wanted.status, failures, waitMs, error: String(error) });
		firstTryOver();
	});
	if (late) log.info("A late card status is settled", { taskId: taskId.slice(0, 8), status: delivery.wanted.status, failures: late });
	firstTryOver();
}

/**
 * Replaces what the card waits for. Resolves once it landed or gave way, or once a first try failed: the rest goes on
 * in the background.
 */
export function deliverStatus(taskId: string, wanted: WantedStatus): Promise<void> {
	const running = deliveries.get(taskId);
	if (running) {
		running.wanted = wanted;
		return running.tried;
	}
	let firstTryOver!: () => void;
	const tried = new Promise<void>((resolve) => (firstTryOver = resolve));
	const delivery: Delivery = { wanted, tried };
	deliveries.set(taskId, delivery);
	void run(taskId, delivery, firstTryOver);
	return tried;
}
