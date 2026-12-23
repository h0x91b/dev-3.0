import { CLAUDE_INBOX_ACK, CLAUDE_INBOX_PROTOCOL, CLAUDE_INBOX_TAKE, claudeInboxEndpoint, type ClaudeInboxMessage, isClaudeInboxId, writeClaudeInboxLink } from "../../shared/claude-inbox";
import type { CliContext } from "../context";
import { sendRequest } from "../socket-client";
import { forwardClaudeLifecycle } from "./claude-lifecycle";
import { claudeHookPaneId } from "./claude-prompt";

interface InboxRequest {
	op?: unknown;
	sessionId?: unknown;
	protocol?: unknown;
	id?: unknown;
	state?: unknown;
	detail?: unknown;
}

/**
 * `dev3 hook claude-inbox`: what dev3's mod inside a Claude session runs (`shared/claude-mod.ts`). `hello` notes where
 * the session runs, `take` prints the next message waiting for it, `ack` reports what became of it, `lifecycle` passes on
 * session events for comparison. The request comes on
 * stdin and the text goes back on stdout, so neither shows in a process list. Always quiet and exit 0.
 */
export async function handleClaudeInbox(rawInput: string, socketPath: string | null, context: CliContext | null, env: NodeJS.ProcessEnv = process.env): Promise<void> {
	if (!context?.taskId) return;
	try {
		const request = JSON.parse(rawInput) as InboxRequest;
		const { sessionId } = request;
		if (!isClaudeInboxId(sessionId)) return;
		const paneId = claudeHookPaneId(env) ?? null;
		if (request.op === "hello") return writeClaudeInboxLink(sessionId, { protocol: typeof request.protocol === "number" ? request.protocol : CLAUDE_INBOX_PROTOCOL, taskId: context.taskId, paneId });
		if (request.op === "lifecycle") {
			const answer = await forwardClaudeLifecycle(request, socketPath, context);
			if (answer) process.stdout.write(JSON.stringify(answer));
			return;
		}
		// The dev3 that rang is the one that holds the message; with several running, another knows nothing of it.
		const rang = claudeInboxEndpoint(sessionId);
		const common = { taskId: context.taskId, projectId: context.projectId, sessionId };
		if (request.op === "take" && rang) {
			const response = await sendRequest(rang, CLAUDE_INBOX_TAKE, { ...common, ...(paneId ? { paneId } : {}) });
			const message = response.ok ? (response.data as { message?: ClaudeInboxMessage | null })?.message : null;
			if (message) await new Promise<void>((resolve, reject) => process.stdout.write(JSON.stringify(message), (error) => (error ? reject(error) : resolve())));
		} else if (request.op === "ack") {
			const report = { ...common, id: request.id, state: request.state, ...(typeof request.detail === "string" ? { detail: request.detail } : {}) };
			// It may have restarted since: any dev3 can record the outcome from the receipt.
			for (const endpoint of new Set([rang, socketPath])) {
				if (!endpoint) continue;
				const response = await sendRequest(endpoint, CLAUDE_INBOX_ACK, report).catch(() => null);
				if (response?.ok) return;
			}
		}
	} catch (error) {
		process.stderr.write(`dev3 Claude inbox: ${error instanceof Error ? error.message : String(error)}\n`);
	}
}
