import { AsyncResource } from "node:async_hooks";
import { FileLockTimeoutError, withFileLock } from "./file-lock";
import { LOCK_PATIENCE_MS } from "./file-lock-limits";
import type { Task } from "../shared/types";

/**
 * Changes of one board that wait for its lock at the same moment share one hold of it and one write of the file
 * (decisions/2026/12/24/waiting-board-changes-share-one-write.md). They run one after another in the order they were
 * asked for, each on what the one before left, and none is reported done before the file holds it.
 */

/** Other processes see a held lock: no further change joins a write after this long, however many still come in. */
const JOIN_MS = 50;
/**
 * Holds that follow each other this closely leave other processes no gap to take the lock in: they look every 5-75 ms.
 * After {@link JOIN_MS} of such holds this process stays away for a moment, whether its changes waited together or came
 * one by one.
 */
const GAP_MS = 5;
const BREATHER_MS = 20;
const streaks = new Map<string, { since: number; until: number }>();

async function leaveATurn(file: string): Promise<void> {
	const streak = streaks.get(file);
	const now = performance.now();
	if (!streak || now - streak.until > GAP_MS) streaks.set(file, { since: now, until: now });
	else if (now - streak.since >= JOIN_MS) {
		await new Promise((resolve) => setTimeout(resolve, BREATHER_MS));
		streaks.delete(file);
	}
}

/** The board as the changes of the current hold left it, not in the file yet. */
export class UnsavedBoard {
	tasks: readonly Task[] | null = null;
	#write: (() => Promise<void>) | null = null;

	put(tasks: readonly Task[], write: () => Promise<void>): void {
		this.tasks = tasks;
		this.#write = write;
	}

	async flush(): Promise<void> {
		const write = this.#write;
		if (!write) return;
		await write();
		this.tasks = null;
		this.#write = null;
	}
}

interface Waiting {
	run: (board: UnsavedBoard) => Promise<unknown>;
	resolve: (value: unknown) => void;
	reject: (error: unknown) => void;
	timer: ReturnType<typeof setTimeout>;
}

const queues = new Map<string, Waiting[]>();

/**
 * Runs `change` under the lock of the board at `file` and resolves once the file holds what it did. The board of the
 * hold is handed to its own changes only: whoever breaks a stale lock meanwhile must not leave work in it.
 */
export function shareBoardWrite<T>(file: string, change: (board: UnsavedBoard) => Promise<T>): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const running = queues.get(file);
		const queue = running ?? [];
		const waiting: Waiting = {
			// The change belongs to its caller, whosever turn it runs in.
			run: AsyncResource.bind(change),
			resolve: resolve as (value: unknown) => void,
			reject,
			timer: setTimeout(() => {
				queue.splice(queue.indexOf(waiting), 1);
				reject(new FileLockTimeoutError(`${file}.lock`, LOCK_PATIENCE_MS));
			}, LOCK_PATIENCE_MS),
		};
		queue.push(waiting);
		if (running) return;
		queues.set(file, queue);
		void drain(file, queue);
	});
}

async function drain(file: string, queue: Waiting[]): Promise<void> {
	while (queue.length > 0) {
		await leaveATurn(file);
		try {
			await withFileLock(file, () => runTogether(queue), { offThread: true });
		} catch (error) {
			// Nobody has run yet: each waiting change keeps its own time limit, but what is not a busy lock will not pass.
			if (!(error instanceof FileLockTimeoutError)) for (const each of take(queue, queue.length)) each.reject(error);
		}
		const streak = streaks.get(file);
		if (streak) streak.until = performance.now();
	}
	queues.delete(file);
}

function take(queue: Waiting[], count: number): Waiting[] {
	const taken = queue.splice(0, count);
	for (const { timer } of taken) clearTimeout(timer);
	return taken;
}

/** Never throws: every change it took is settled here, once the file is as it will stay. */
async function runTogether(queue: Waiting[]): Promise<void> {
	const board = new UnsavedBoard();
	const settle: ((failed: { error: unknown } | null) => void)[] = [];
	let failed: { error: unknown } | null = null;
	try {
		const until = performance.now() + JOIN_MS;
		do {
			const [waiting] = take(queue, 1);
			if (!waiting) break;
			try {
				const value = await waiting.run(board);
				settle.push((write) => (write ? waiting.reject(write.error) : waiting.resolve(value)));
			} catch (error) {
				settle.push(() => waiting.reject(error));
			}
		} while (performance.now() < until);
		await board.flush();
	} catch (error) {
		failed = { error };
	}
	for (const each of settle) each(failed);
}
