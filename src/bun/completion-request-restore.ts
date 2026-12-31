/**
 * Brings back the completion requests nobody answered before this start. Loading is synchronous and follows the CLI
 * socket opening in one step, so work that arrives early can withdraw or void them; the board check comes after.
 */
import { taskResetConsentMatches } from "../shared/types";
import {
	type AgentRequestDecision, confirmRestoredRequest, registerStoredCompletionRequest, resolveAgentRequest,
	setCompletionRequestsRestoring,
} from "./agent-requests";
import { settleRestoredCompletion } from "./cli-socket/approvals";
import { adoptCompletionRequests, isCompletionRequestStored, type StoredCompletionRequest } from "./completion-request-store";
import * as data from "./data";
import { createLogger } from "./logger";

const log = createLogger("completion-request-restore");

interface Loaded {
	record: StoredCompletionRequest;
	decision: Promise<AgentRequestDecision>;
}

export function restoreCompletionRequests(): void {
	try {
		const loaded = adoptCompletionRequests().flatMap((record) => {
			const decision = registerStoredCompletionRequest(record);
			return decision ? [{ record, decision }] : [];
		});
		setCompletionRequestsRestoring(checkAgainstBoard(loaded));
	} catch (error) {
		log.warn("Could not restore the completion requests", { error: String(error) });
	}
}

async function checkAgainstBoard(loaded: Loaded[]): Promise<void> {
	let restored = 0;
	let dropped = 0;
	let kept = 0;
	for (const { record, decision } of loaded) {
		const { requestId, taskId } = record;
		try {
			// Strict: a board that cannot be read must not read as a task that is gone.
			const found = await data.findTaskStrict(record.projectId, taskId);
			if (!found || found.task.status === "completed" || found.task.status === "cancelled" || !taskResetConsentMatches(found.task, record.run)) {
				resolveAgentRequest(requestId, { approved: false, stale: true });
				dropped++;
				continue;
			}
			const settled = settleRestoredCompletion(found.project, found.task, { requestId, decision }, record.sourceTaskId);
			// Handled here even when no chat waits for it; a chat that does gets the same failure.
			settled.catch((error) => log.warn("Could not carry out the answer to a restored completion request", { taskId: taskId.slice(0, 8), error: String(error) }));
			// Rewritten since the ask, or withdrawn by another dev3 during the board read: end it unlisted, and still settle it.
			if (found.task.description === record.description && isCompletionRequestStored(record)) restored++;
			else {
				resolveAgentRequest(requestId, { approved: false, stale: true, newWork: true });
				dropped++;
			}
			confirmRestoredRequest(requestId, settled);
		} catch (error) {
			// It stays registered, unconfirmed: new work can still withdraw it and remove its file.
			kept++;
			log.warn("Could not check a completion request; it stays on disk for the next start", { taskId: taskId.slice(0, 8), error: String(error) });
		}
	}
	if (loaded.length > 0) log.info("Completion requests restored", { restored, dropped, kept });
}
