/**
 * The last board each coordinator recipient was given, so the next delivery can
 * carry only what changed (`coordinatorBoardEpilogue`).
 *
 * Kept in memory on purpose: a restarted app has no baseline, and the first
 * board after it is whole again. Anything that may have taken the earlier board
 * out of the agent's context — a new or compacted session, a context edit, a
 * queued message dropped before the agent saw it, a delivery that failed —
 * forgets the baseline, which costs exactly one full board.
 *
 * The obligations a terminal coordinator was shown live here too: the same events take them out of its context.
 */
import type { WatchSighting } from "../shared/task-watch-attention";

export interface BoardBaseline {
	/** `boardRowSignature` per task id, over the whole board, not the capped one. */
	rows: Map<string, { signature: string; finished: boolean }>;
	/** ISO time of the board this baseline describes. */
	at: string;
	/** When the recipient last got a WHOLE board (ms). */
	fullAt: number;
}

const baselines = new Map<string, BoardBaseline>();
const obligations = new Map<string, Map<string, number>>();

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

/** What the main agent was last shown of its obligations; one entry per key, so a long-lived coordinator stays bounded. */
export function obligationsShown(key: string): WatchSighting[] {
	return [...(obligations.get(key) ?? [])].map(([shown, at]) => ({ keys: [shown], at }));
}

export function noteObligationsShown(key: string, sighting: WatchSighting): void {
	const shown = obligations.get(key) ?? new Map<string, number>();
	const taskOf = (each: string) => each.slice(0, each.lastIndexOf("@"));
	for (const each of sighting.keys) {
		for (const before of shown.keys()) if (taskOf(before) === taskOf(each)) shown.delete(before);
		shown.set(each, sighting.at);
	}
	obligations.set(key, shown);
}

export function forgetObligationsShown(key: string): void {
	obligations.delete(key);
}

/** Every terminal recipient on this task: a session started, cleared or compacted in one of its panes. */
export function forgetTerminalBoardBaselines(taskId: string): void {
	obligations.delete(boardRecipientKey(taskId));
	for (const key of [...baselines.keys()]) {
		if (key === `task:${taskId}` || key.startsWith(`task:${taskId}:`)) baselines.delete(key);
	}
}

/** Tests only. */
export function clearBoardBaselines(): void {
	baselines.clear();
	obligations.clear();
}
