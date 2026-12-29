/**
 * Card moves asked for by terminal agents' hooks that have not landed yet, and saves of unsent text. Nothing else holds
 * them, so a quit or a restart of dev3 waits for them, at most {@link CARD_MOVE_WAIT_MS}. Only a crash can lose one.
 */
import { CARD_MOVE_WAIT_MS } from "../shared/card-move-wait";

const pending = new Set<Promise<unknown>>();

export function trackCardMove<T>(move: Promise<T>): Promise<T> {
	pending.add(move);
	const forget = () => void pending.delete(move);
	move.then(forget, forget);
	return move;
}

export const cardMovesPending = (): boolean => pending.size > 0;

/** Waits for `work`, but not for a board that stays busy: past {@link CARD_MOVE_WAIT_MS} the work goes on by itself. */
export async function waitABit(work: Promise<unknown>): Promise<void> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const enough = new Promise<void>((resolve) => (timer = setTimeout(resolve, CARD_MOVE_WAIT_MS)));
	(timer as { unref?: () => void } | undefined)?.unref?.();
	try {
		await Promise.race([work, enough]);
	} finally {
		clearTimeout(timer);
	}
}

/** Resolves once no move is left, those that failed a first try included, or once the wait is over. */
export function cardMovesSettled(): Promise<void> {
	const drained = async () => {
		while (pending.size > 0) {
			await Promise.allSettled([...pending]);
			// A failed first try hands its card to the delivery in the ticks after it.
			await new Promise((resolve) => setTimeout(resolve, 0));
		}
	};
	return waitABit(drained());
}
