/**
 * What dev3's mod reports about a Claude Code session in shadow mode, as a closed list of words and numbers: no prompt,
 * answer, command, tool name or path has a field here. Both ends validate it. Compared with the hooks in
 * `src/bun/claude-lifecycle-shadow.ts`; see decisions/2026/12/22/claude-session-events-in-shadow-mode.md.
 */

/** The socket method. A hook CLI without it cannot carry the reports (`hookCliSupports`). */
export const CLAUDE_LIFECYCLE_REPORT = "claude.lifecycleShadow";

export const CLAUDE_LIFECYCLE_BATCH_LIMIT = 200;

export const CLAUDE_TURN_ENDS = ["answer", "aborted", "refusal", "error"] as const;
export type ClaudeTurnEnd = (typeof CLAUDE_TURN_ENDS)[number];

export const CLAUDE_WAITS = ["permission prompt", "input needed", "dialog open", "goal proposal", "sandbox request", "worker request", "other"] as const;
export type ClaudeWait = (typeof CLAUDE_WAITS)[number];

const STATUSES = ["busy", "waiting", "idle"] as const;

/** `n` counts up within one load of the mod. `at` is the session's own clock, the same machine's as dev3's. */
export type ClaudeLifecycleEvent = { n: number; at: number } & (
	/** The mod loaded, or `/clear` or `/resume` put this conversation in the pane. */
	| { kind: "open" }
	| { kind: "state"; status: (typeof STATUSES)[number]; waitingFor?: ClaudeWait }
	/** `turn` and `agent` are ordinals. No `agent`: the main conversation. */
	| { kind: "turn-start"; turn: number; agent?: number }
	| { kind: "turn-end"; turn: number; agent?: number; reason: ClaudeTurnEnd }
	/** The person, or an app for them, pressed Stop. */
	| { kind: "stop"; running: boolean }
	| { kind: "close" }
);

export interface ClaudeLifecycleBatch {
	sessionId: string;
	/** When this copy of the mod loaded: a resumed session has a later one. */
	loadedAt: number;
	/** Events dropped because dev3 could not be reached. */
	lost: number;
	events: ClaudeLifecycleEvent[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const count = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function parseEvent(raw: unknown): ClaudeLifecycleEvent | null {
	const e = (raw ?? {}) as Record<string, unknown>;
	if (!count(e.n) || !count(e.at)) return null;
	const base = { n: e.n, at: e.at };
	const agent = count(e.agent) ? { agent: e.agent } : {};
	switch (e.kind) {
		case "open":
		case "close":
			return { ...base, kind: e.kind };
		case "state": {
			const status = STATUSES.find((known) => known === e.status);
			if (!status) return null;
			if (status !== "waiting") return { ...base, kind: "state", status };
			return { ...base, kind: "state", status, waitingFor: CLAUDE_WAITS.find((known) => known === e.waitingFor) ?? "other" };
		}
		case "turn-start":
			return count(e.turn) ? { ...base, kind: "turn-start", turn: e.turn, ...agent } : null;
		case "turn-end": {
			const reason = CLAUDE_TURN_ENDS.find((known) => known === e.reason);
			return count(e.turn) && reason ? { ...base, kind: "turn-end", turn: e.turn, ...agent, reason } : null;
		}
		case "stop":
			return { ...base, kind: "stop", running: e.running === true };
		default:
			return null;
	}
}

/** Null when it names no session. An event it does not know is dropped and counted as lost, never passed on. */
export function parseClaudeLifecycleBatch(raw: unknown): ClaudeLifecycleBatch | null {
	const batch = (raw ?? {}) as Record<string, unknown>;
	if (typeof batch.sessionId !== "string" || !UUID.test(batch.sessionId) || !count(batch.loadedAt) || !Array.isArray(batch.events)) return null;
	const given = batch.events.slice(0, CLAUDE_LIFECYCLE_BATCH_LIMIT);
	const events = given.map(parseEvent).filter((event) => event !== null);
	return { sessionId: batch.sessionId, loadedAt: batch.loadedAt, lost: (count(batch.lost) ? batch.lost : 0) + batch.events.length - events.length, events };
}
