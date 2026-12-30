/**
 * Whether a terminal agent is in the middle of a turn, for what must not interrupt one. True only on evidence: when it
 * cannot be told the answer is false, so a lost hook or a dev3 restart never holds anything back for good.
 * See decisions/2026/12/29/notices-wait-for-the-turn-end.md.
 */
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { agentKey } from "../shared/agent-adapters/families";
import { mainPaneEntry } from "../shared/main-pane-entry";
import { NATIVE_FIRST_PANE_ID } from "../shared/split-tree";
import type { PaneSessionEntry, ScheduledMessageAuthor, ScheduledMessageTarget, Task } from "../shared/types";
import { resolveUserHome } from "../shared/user-home";
import { claudeConfigDirs } from "./agent-store-roots";
import { readLiveClaudeSession } from "./claude-session-watch";
import { codexRolloutFile } from "./codex-resume-home";
import { type CodexTurnState, codexTurnState, codexTurnWatches } from "./codex-turn-watch";
import { paneTurnReport, type TurnReport } from "./extra-agent-exit-state";
import { routesToHarness } from "./harness-sender";
import { createLogger } from "./logger";
import { taskTerminalBackendIdentity } from "./task-terminal-backend";

const log = createLogger("agent-turn-running");

/** An open turn with no other sign of life than its start, or its last rollout line, counts this long. */
export const TURN_SILENCE_MS = 30 * 60_000;
/** A prompt was reported, and the agent's own file does not show its turn yet. */
const TURN_START_LAG_MS = 60_000;

const openWithin = (report: TurnReport | null, now: number, ms: number) => report?.event === "UserPromptSubmit" && now - report.at < ms;

/** The rollout wins over the hooks: Codex sends no Stop for a turn that an API error ended. */
function codexRunning(seen: CodexTurnState, report: TurnReport | null, now: number): boolean {
	if (seen.state === "over") return openWithin(report, now, TURN_START_LAG_MS) && report!.at > seen.writtenAt;
	// A killed turn stays open in its file: the start of a resumed agent is reported as a Stop, later than that.
	if (report?.event === "Stop" && report.at >= seen.writtenAt) return false;
	return now - Math.max(seen.writtenAt, report?.at ?? 0) < TURN_SILENCE_MS;
}

function claudeSession(sessionId: string) {
	for (const dir of claudeConfigDirs(resolveUserHome())) {
		const sessions = join(dir, "sessions");
		let names: string[];
		try {
			names = readdirSync(sessions).filter((name) => /^\d+\.json$/.test(name));
		} catch {
			continue;
		}
		for (const name of names) {
			const state = readLiveClaudeSession(join(sessions, name));
			if (state?.sessionId === sessionId) return state;
		}
	}
	return null;
}

async function running(entry: PaneSessionEntry | undefined, report: TurnReport | null, now: number): Promise<boolean> {
	const kind = entry ? agentKey(entry.agentCmd, entry.agentFamily ?? undefined) : null;
	if (kind === "codex" && entry?.sessionId) {
		const file = codexTurnWatches.rolloutOf(entry.sessionId) ?? await codexRolloutFile(entry.sessionId);
		const seen = file ? codexTurnState(file) : null;
		if (seen) return codexRunning(seen, report, now);
	}
	// After a Stop Claude may still say "busy" for its background work, which is no turn.
	if (kind === "claude" && entry?.sessionId && report?.event !== "Stop") {
		const state = claudeSession(entry.sessionId);
		if (state?.status === "idle") return openWithin(report, now, TURN_START_LAG_MS) && report!.at > state.statusUpdatedAt;
		if (state) return !!report || now - state.statusUpdatedAt < TURN_SILENCE_MS;
	}
	return openWithin(report, now, TURN_SILENCE_MS);
}

/** Whether the agent in `paneId` runs a turn now, as far as dev3 can prove it. */
export async function paneTurnRunning(task: Task, paneId: string, now = Date.now()): Promise<boolean> {
	const panes = task.sessionState?.panes ?? [];
	// A main agent is recorded without a pane until its first hook; a parked entry runs nowhere.
	const main = mainPaneEntry(panes);
	const entry = panes.find((pane) => pane.paneId === paneId) ?? (main && !main.paneId && !main.parked ? main : undefined);
	try {
		return await running(entry, paneTurnReport(task.id, paneId), now);
	} catch (err) {
		log.warn("Could not tell whether an agent is mid-turn; treating it as idle", { taskId: task.id.slice(0, 8), error: String(err) });
		return false;
	}
}

/** The same for the terminal agent a message goes to. False for a dev3 conversation: its own queue waits for the turn. */
export async function recipientTurnRunning(task: Task, target: ScheduledMessageTarget, author?: ScheduledMessageAuthor | null): Promise<boolean> {
	if (!author && routesToHarness(task, target)) return false;
	const paneId = author?.paneId ?? (target.kind === "pane" ? target.paneId : mainPaneId(task));
	return !!paneId && paneTurnRunning(task, paneId);
}

function mainPaneId(task: Task): string | null {
	const recorded = mainPaneEntry(task.sessionState?.panes ?? [])?.paneId;
	if (recorded) return recorded;
	try {
		return taskTerminalBackendIdentity(task) === "native" ? NATIVE_FIRST_PANE_ID : null;
	} catch {
		return null;
	}
}
