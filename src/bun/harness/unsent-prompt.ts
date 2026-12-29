/**
 * What became of a prompt whose turn did not settle. pi stores a user message before it asks the model, so one its
 * session does not hold exists only here: it goes back to the queue, never away.
 */
import { enqueueInbox, type InboxMessage } from "./inbox";
import { appendLedger, harnessSessionId, readLedger, runStartOf } from "./ledger";
import { composePrompt } from "./prompt-pastes";
import { clearInput, recoveryFor, type RetryInput } from "./recovery";
import { readHarnessTranscript } from "./transcript";

/** Whether the session may hold anything said since `since`. Any doubt says it does: a message never goes twice. */
export async function promptStored(dir: string, sessionId: string, since: string): Promise<boolean> {
	try {
		const { messages, broken } = await readHarnessTranscript(dir, sessionId);
		return !!broken || messages.some((message) => (message.role === "user" || message.role === "assistant") && Date.parse(message.at) >= Date.parse(since));
	} catch {
		return true;
	}
}

/** Files a message at the head of the queue as the user's own, pasted text and images included. */
export function requeuePrompt(dir: string, { text, images, pastes, composed }: RetryInput): InboxMessage {
	const { prompt, pieces } = pastes.length ? composePrompt(text, pastes) : { prompt: text, pieces: undefined };
	return enqueueInbox(dir, prompt, { first: true, user: { images, pieces, composed, now: true } });
}

/** The words run `runId` took wait for the turn that takes them again. */
export function noteRequeued(dir: string, runId: string): void {
	const start = runStartOf(readLedger(dir), runId);
	if (start?.said || start?.topics) appendLedger(dir, { type: "input-requeued", at: new Date().toISOString(), runId });
}

/**
 * The failed direct message the newest run left in `retry-input.json` moves to the queue, before another turn
 * replaces that only copy. `next` is what the user sends now: the same message again is not a second one.
 */
export async function requeueUnsentInput(dir: string, taskId: string, next?: RetryInput): Promise<InboxMessage | null> {
	const records = readLedger(dir);
	const { messages, broken } = await readHarnessTranscript(dir, harnessSessionId(taskId, records));
	const target = broken ? null : recoveryFor(dir, records, messages);
	if (!target?.unsentInput) return null;
	// The same words again are not filed twice, and the new send records them.
	if (next && JSON.stringify(next) === JSON.stringify(target.unsentInput)) {
		noteRequeued(dir, target.plan.runId);
		return null;
	}
	const filed = requeuePrompt(dir, target.unsentInput);
	clearInput(dir);
	noteRequeued(dir, target.plan.runId);
	return filed;
}
