/**
 * The last board each coordinator recipient was given, so the next delivery can
 * carry only what changed (`coordinatorBoardEpilogue`).
 *
 * Kept in memory on purpose: a restarted app has no baseline, and the first
 * board after it is whole again. Anything that may have taken the earlier board
 * out of the agent's context — a new or compacted session, a context edit, a
 * queued message dropped before the agent saw it, a delivery that failed —
 * forgets the baseline, which costs exactly one full board.
 */

export interface BoardBaseline {
	/** `boardRowSignature` per task id, over the whole board, not the capped one. */
	rows: Map<string, { signature: string; finished: boolean }>;
	/** ISO time of the board this baseline describes. */
	at: string;
	/** When the recipient last got a WHOLE board (ms). */
	fullAt: number;
}

const baselines = new Map<string, BoardBaseline>();

/**
 * A terminal agent is one recipient per task (or per addressed pane); a dev3
 * conversation is one per conversation key, which already names its chat.
 */
export function boardRecipientKey(taskId: string, recipient: { pane?: string; conversation?: string } = {}): string {
	if (recipient.conversation) return `conversation:${recipient.conversation}`;
	return recipient.pane ? `task:${taskId}:pane:${recipient.pane}` : `task:${taskId}`;
}

export function boardBaseline(key: string): BoardBaseline | undefined {
	return baselines.get(key);
}

export function setBoardBaseline(key: string, baseline: BoardBaseline): void {
	baselines.set(key, baseline);
}

export function forgetBoardBaseline(key: string): void {
	baselines.delete(key);
}

/** Every terminal recipient on this task: a session started, cleared or compacted in one of its panes. */
export function forgetTerminalBoardBaselines(taskId: string): void {
	for (const key of [...baselines.keys()]) {
		if (key === `task:${taskId}` || key.startsWith(`task:${taskId}:`)) baselines.delete(key);
	}
}

/** Tests only. */
export function clearBoardBaselines(): void {
	baselines.clear();
}
