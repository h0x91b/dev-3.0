/**
 * What an inline task button is bound to in a dev3 chat (`decisions/2026/12/22/inline-task-message-button.md`): the
 * conversation, the newest message the agent was given, and what waits for the user. Read from the ledger alone, so
 * streaming, tool calls and turn figures never change it; a crash continuation or a retry gives the agent nothing new.
 */
import { harnessSessionId, type LedgerRecord, pendingApproval } from "./ledger";
import { questionState } from "./questions";

export interface ChatOfferContext {
	conversation: string;
	/** The newest input: the run it started, or the steer that joined one. */
	input: string | null;
	/** Ids of the questions waiting for the user. */
	questions: string[];
	/** When the batch waiting for the user's Run or Don't run was parked. */
	approval: string | null;
}

export function chatOfferContext(taskId: string, records: readonly LedgerRecord[]): ChatOfferContext {
	const unreached = new Set<string>();
	for (const record of records) {
		if (record.type === "run-end" && (record.promptSent === false || record.outcome === "refused")) unreached.add(record.runId);
	}
	let input: string | null = null;
	for (const record of records) {
		if (record.type === "new-conversation") input = null;
		else if (record.type === "steer") input = record.inbox;
		else if (record.type === "run-start" && !record.retries && !record.continuation && !unreached.has(record.runId)) input = record.runId;
	}
	return {
		conversation: harnessSessionId(taskId, records),
		input,
		questions: openQuestions(records).map((question) => question.id),
		approval: pendingApproval(records)?.parkedAt ?? null,
	};
}

/** The questions a message could answer, by the id its card answers with. */
export function openQuestions(records: readonly LedgerRecord[]): { id: string; text: string }[] {
	return questionState(records).open.map(({ id, question }) => ({ id, text: question }));
}

/** The first thing that moved between two contexts, or null. */
export function chatContextChange(was: ChatOfferContext, now: ChatOfferContext): "conversation" | "question" | "approval" | "input" | null {
	if (was.conversation !== now.conversation) return "conversation";
	if (was.questions.join("\n") !== now.questions.join("\n")) return "question";
	if (was.approval !== now.approval) return "approval";
	return was.input === now.input ? null : "input";
}

/** Thrown under the turn's lock: the chat moved on between the click and the turn, so nothing starts. */
export class OfferContextChangedError extends Error {
	constructor() {
		super("The task moved on before the message could be sent");
		this.name = "OfferContextChangedError";
	}
}
