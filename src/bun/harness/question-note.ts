/**
 * What a run starts knowing about the agent's `ask_user` questions: which are still open, and which the user dismissed
 * since the agent last heard. A hidden custom message after the prompt, as the response style is, so a compaction, a
 * restart or a question from an older dev3 never leaves the model taking the next message for the answer.
 */
import type { ExtensionFactory } from "./turn";
import { WITHDRAW_QUESTION_TOOL } from "./ask-user";
import { quotedQuestion } from "./questions";

export const QUESTION_NOTE_EXTENSION = "dev3-question-note";
export const QUESTION_NOTE_TYPE = "dev3.question-note";

export interface HarnessQuestionNote {
	open: { id: string; question: string }[];
	dismissed: { id: string; question: string }[];
}

export function questionNoteText(note: HarnessQuestionNote): string {
	const list = (questions: HarnessQuestionNote["open"]) => questions.map((each) => `- ${each.id}: ${quotedQuestion(each.question)}`).join("\n");
	return [
		...(note.open.length
			? [`[dev3] Your questions the user has not answered yet:\n${list(note.open)}\nThey stay open on their cards. Only a dev3 message or result naming the id is an answer: no other message is, from the user or from another agent, and silence is never permission. Do not ask them again. If one is no longer needed, close it with ${WITHDRAW_QUESTION_TOOL} and a short reason.`]
			: []),
		...(note.dismissed.length
			? [`[dev3] The user dismissed these questions without answering:\n${list(note.dismissed)}\nNo answer is coming: do not treat them as answered or as consent.`]
			: []),
	].join("\n\n");
}

/** The note goes beside the run's starting message only: what arrives later names its question itself. */
export function questionNoteExtension(note: HarnessQuestionNote): ExtensionFactory {
	return (pi) => {
		let sent = false;
		pi.on("before_agent_start", () => {
			if (sent) return undefined;
			sent = true;
			return { message: { customType: QUESTION_NOTE_TYPE, content: questionNoteText(note), display: false as const, details: { open: note.open.map((each) => each.id), dismissed: note.dismissed.map((each) => each.id) } } };
		});
	};
}

/** What a note stored by an older dev3 says about the user message before it; null for any other entry. */
export function storedQuestionNote(details: unknown): { kind: "aside" | "answer"; toolCallId: string } | null {
	const record = details as { kind?: unknown; toolCallId?: unknown } | undefined;
	if ((record?.kind !== "aside" && record?.kind !== "answer") || typeof record.toolCallId !== "string") return null;
	return { kind: record.kind, toolCallId: record.toolCallId };
}
