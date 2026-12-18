import type { Task, TaskStatus } from "../../shared/types";
import { agentPromptLedger } from "../agent-prompt-ledger";
import { agyPendingSessionsOf } from "../agy-session-state";
import { log } from "./shared";

/** Tool hooks fire on every call of a working pane, so a hold there is logged at debug. */
const TOOL_EVENTS: ReadonlySet<string> = new Set(["PreToolUse", "PostToolUse", "PostToolUseFailure"]);

/**
 * A card in Has Questions stays there while another conversation of the task still waits
 * on the user, whatever its harness. `ownKeys` names the reporting conversation's own waits.
 */
export function heldForOtherPane(task: Task, target: TaskStatus, ownKeys: readonly (string | null)[], event: string): boolean {
	if (task.status !== "user-questions" || target === "user-questions") return false;
	const agyWaiting = [...agyPendingSessionsOf(task.id)].some((key) => !ownKeys.includes(key));
	if (!agyWaiting && !agentPromptLedger.waitingBeside(task.id, ownKeys)) return false;
	const trace = { taskId: task.id.slice(0, 8), event, heldTarget: target };
	if (TOOL_EVENTS.has(event)) log.debug("Kept the card in Has Questions: another pane still waits on the user", trace);
	else log.info("Kept the card in Has Questions: another pane still waits on the user", trace);
	return true;
}
