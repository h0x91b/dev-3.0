/**
 * The user may write to the agent while its `ask_user` question waits: such a message goes now, beside the question,
 * never as its answer. `ask_user` tells the model the answer is the next message, so dev3 puts a note beside the
 * prompt saying which it is, as the response style does: a hidden custom message, after the prompt, that the
 * transcript also reads back to tell a message beside a question from its answer
 * (decisions/2026/12/21/harness-message-beside-waiting-question.md).
 */
import type { ExtensionFactory } from "./turn";

export const QUESTION_NOTE_EXTENSION = "dev3-question-note";
export const QUESTION_NOTE_TYPE = "dev3.question-note";

/** `aside`: the prompt is not the answer, the question stays open. `answer`: the prompt answers it, other messages having come between. */
export interface HarnessQuestionNote {
	kind: "aside" | "answer";
	toolCallId: string;
	question: string;
}

/** Enough of the question for the model to know which one; the whole of it is in its own `ask_user` call. */
const QUOTED_QUESTION_CHARS = 300;

function quoted(question: string): string {
	const flat = question.replace(/\s+/g, " ").trim();
	return flat.length > QUOTED_QUESTION_CHARS ? `${flat.slice(0, QUOTED_QUESTION_CHARS - 1)}…` : flat;
}

export function questionNoteText(note: HarnessQuestionNote): string {
	const question = `"${quoted(note.question)}"`;
	return note.kind === "aside"
		? `[dev3] The user's message above is not their answer to your question ${question}. That question stays open: they answer it on its card, and the answer will come marked as such. Reply to this message; do not ask that question again.`
		: `[dev3] The user's message above is their answer to your question ${question}.`;
}

export function questionNoteMessage(note: HarnessQuestionNote): { customType: string; content: string; display: false; details: { kind: HarnessQuestionNote["kind"]; toolCallId: string } } {
	return { customType: QUESTION_NOTE_TYPE, content: questionNoteText(note), display: false, details: { kind: note.kind, toolCallId: note.toolCallId } };
}

/** The note goes beside the run's starting message only: what the user steers in later needs none. */
export function questionNoteExtension(note: HarnessQuestionNote): ExtensionFactory {
	return (pi) => {
		let sent = false;
		pi.on("before_agent_start", () => {
			if (sent) return undefined;
			sent = true;
			return { message: questionNoteMessage(note) };
		});
	};
}

/** What a stored note says about the user message before it; null when the entry is not one. */
export function storedQuestionNote(details: unknown): { kind: HarnessQuestionNote["kind"]; toolCallId: string } | null {
	const record = details as { kind?: unknown; toolCallId?: unknown } | undefined;
	if ((record?.kind !== "aside" && record?.kind !== "answer") || typeof record.toolCallId !== "string") return null;
	return { kind: record.kind, toolCallId: record.toolCallId };
}
