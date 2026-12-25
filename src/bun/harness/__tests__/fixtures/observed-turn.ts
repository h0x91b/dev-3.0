import type { HarnessTurnResult } from "../../protocol";

/** What a contract scenario reports of one turn. */
export interface Turn {
	result: HarnessTurnResult;
	hostElapsedMs: number;
	events: Record<string, number>;
	firstEventAtMs: Record<string, number>;
	toolResults: string[];
	requests: { model: string; messages: number; authorization: string; worktreeContext: boolean; meters: string[]; raw: string[]; settledAfterMs: number }[];
}
