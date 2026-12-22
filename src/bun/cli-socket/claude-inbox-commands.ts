import { CLAUDE_INBOX_ACK, CLAUDE_INBOX_STATES, CLAUDE_INBOX_TAKE, type ClaudeInboxState } from "../../shared/claude-inbox";
import { ackFromClaude, takeForClaude } from "../claude-inbox";
// Registers who records an offer's outcome, also in a process that sent none itself.
import "../message-offers/service";
import type { Handler } from "./shared";

/**
 * What dev3's mod inside a Claude session asks for. There is deliberately no method here that puts a message in: the
 * user's own words get here only from their click in the app (`sendMessageOffer`), never from a CLI, an agent or a project.
 */
export const claudeInboxHandlers: Record<string, Handler> = {
	[CLAUDE_INBOX_TAKE]: async (params) => ({
		message: await takeForClaude({
			taskId: String(params.taskId ?? ""),
			sessionId: String(params.sessionId ?? ""),
			paneId: typeof params.paneId === "string" ? params.paneId : null,
		}),
	}),
	[CLAUDE_INBOX_ACK]: async (params) => {
		const state = params.state as ClaudeInboxState;
		if (!CLAUDE_INBOX_STATES.includes(state)) return { recorded: false };
		const from = { taskId: String(params.taskId ?? ""), sessionId: String(params.sessionId ?? "") };
		return { recorded: await ackFromClaude(from, String(params.id ?? ""), state, typeof params.detail === "string" ? params.detail : undefined) };
	},
};
