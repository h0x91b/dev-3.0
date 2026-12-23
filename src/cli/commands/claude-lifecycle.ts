import { CLAUDE_LIFECYCLE_REPORT, parseClaudeLifecycleBatch } from "../../shared/claude-lifecycle";
import type { CliContext } from "../context";
import { sendRequest } from "../socket-client";

/**
 * The `lifecycle` operation of `dev3 hook claude-inbox`: passes one report of dev3's mod to the app, over the socket the
 * hooks of the same session use. The answer for the mod's stdin reader, or null when the app did not take it.
 */
export async function forwardClaudeLifecycle(request: unknown, socketPath: string | null, context: CliContext | null): Promise<{ ok: true; off?: true } | null> {
	const batch = parseClaudeLifecycleBatch(request);
	if (!batch || !socketPath || !context?.taskId) return null;
	const response = await sendRequest(socketPath, CLAUDE_LIFECYCLE_REPORT, { taskId: context.taskId, projectId: context.projectId, ...batch }, { timeoutMs: 3_000 });
	if (!response.ok) return null;
	return (response.data as { off?: unknown } | undefined)?.off === true ? { ok: true, off: true } : { ok: true };
}
