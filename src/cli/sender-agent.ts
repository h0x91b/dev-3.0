import type { CliContext } from "./context";
import { selfPaneId } from "./pane-env";

/**
 * Our pane and pid, so the app can tell WHICH agent in the worktree ran this
 * command: replies and self-reminders go back to that agent, not a sibling. Only
 * from inside a worktree; the app decides whether an agent can be proven.
 */
export function senderAgentParams(context: CliContext | null): { sourceDev3Proof?: string; sourceChatId?: string; sourceChatProof?: string; sourcePaneId?: string; sourcePid?: number; sourceTmux?: string; sourceEnvTaskId?: string } {
	if (!context?.taskId) return {};
	const sourceChatId = process.env.DEV3_CHAT_ID;
	const sourceChatProof = process.env.DEV3_CHAT_PROOF;
	if (sourceChatId && sourceChatProof && process.env.DEV3_TASK_ID === context.taskId) {
		return { sourceChatId, sourceChatProof };
	}
	const sourceDev3Proof = process.env.DEV3_AGENT_PROOF;
	if (sourceDev3Proof && process.env.DEV3_TASK_ID === context.taskId) return { sourceDev3Proof };
	const paneId = selfPaneId();
	if (!paneId) return {};
	// Evidence for an agent started through a wrapper, which hides it from this process's ancestry.
	const sourceTmux = process.env.TMUX?.trim();
	const sourceEnvTaskId = process.env.DEV3_TASK_ID?.trim();
	return {
		sourcePaneId: paneId,
		sourcePid: process.pid,
		...(sourceTmux ? { sourceTmux } : {}),
		...(sourceEnvTaskId ? { sourceEnvTaskId } : {}),
	};
}
