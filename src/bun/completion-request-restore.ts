/**
 * Brings back the completion requests nobody answered before this start. Loading is synchronous and runs before the
 * CLI socket opens, so work that arrives early can withdraw or void them; the board check follows.
 */
import { taskResetConsentMatches } from "../shared/types";
import {
	type AgentRequestDecision, confirmRestoredRequest, dropRestoredRequest, registerStoredCompletionRequest, resolveAgentRequest,
	setCompletionRequestsRestoring,
} from "./agent-requests";
import { settleRestoredCompletion } from "./cli-socket/approvals";
import { adoptCompletionRequests, type StoredCompletionRequest } from "./completion-request-store";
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
			void settleRestoredCompletion(found.project, found.task, { requestId, decision }, record.ownAgentAsks)
				.catch((error) => log.warn("Could not carry out the answer to a restored completion request", { taskId: taskId.slice(0, 8), error: String(error) }));
			confirmRestoredRequest(requestId);
			restored++;
		} catch (error) {
			dropRestoredRequest(requestId);
			kept++;
			log.warn("Could not check a completion request; it stays on disk for the next start", { taskId: taskId.slice(0, 8), error: String(error) });
		}
	}
	if (loaded.length > 0) log.info("Completion requests restored", { restored, dropped, kept });
}
