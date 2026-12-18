import type { CliContext } from "../context";
import { sendRequest } from "../socket-client";
import { claudeHookPaneId } from "./claude-prompt";

/** Apply Stop atomically with approval ownership and record normal turn/exit observation. */
export async function handleClaudeTurnEnded(
	raw: string,
	socketPath: string | null,
	context: CliContext | null,
	env: NodeJS.ProcessEnv = process.env,
	stopTarget?: string,
): Promise<void> {
	try {
		const paneId = claudeHookPaneId(env);
		// A `claude daemon` background session is top-level (`cli`) but runs outside any pane.
		const paneless = !paneId && env.CLAUDE_CODE_ENTRYPOINT?.trim() === "cli";
		if (!socketPath || !context?.taskId) return;
		const payload = JSON.parse(raw);
		if (!["Stop", "SessionEnd"].includes(payload?.hook_event_name) || typeof payload.session_id !== "string") return;
		const sessionEnded = payload.hook_event_name === "SessionEnd";
		if (!paneId && !paneless && !sessionEnded) {
			if (env.DEV3_DEBUG === "1" || env.DEV3_DEBUG === "true") {
				process.stderr.write(`dev3 Claude Stop hook: skipped, no pane and entrypoint ${env.CLAUDE_CODE_ENTRYPOINT || "unset"}\n`);
			}
			return;
		}
		await sendRequest(socketPath, "task.claudeTurnEnded", {
			projectId: context.projectId, taskId: context.taskId,
			...(paneId ? { paneId } : {}), sessionId: payload.session_id,
			...(sessionEnded ? { sessionEnded: true } : paneless ? { paneless: true } : {}),
			...(stopTarget ? { stopTarget } : {}),
		}, { timeoutMs: 3_000, connectAttempts: 2, retryDelayMs: 50 });
	} catch { /* Observation must never block Claude's Stop or exit. */ }
}
