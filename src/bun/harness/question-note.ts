/**
 * What a run starts knowing about the agent's `ask_user` questions: which are still open, and which the user dismissed
 * since the agent last heard. A hidden custom message after the prompt, as the response style is, so a compaction, a
 * restart or a question from an older dev3 never leaves the model taking the next message for the answer. Said once:
 * while a note in the context still lists every open question, a run adds none.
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

/** Whether the model still reads all of `note`: each open question in a note that is in the context, and no dismissal it has not heard of. */
export function questionsNoted(note: HarnessQuestionNote, messages: readonly unknown[]): boolean {
	if (note.dismissed.length) return false;
	const told = (messages as { role?: string; customType?: string; content?: unknown }[]).flatMap(({ role, customType, content }) => {
		if (role !== "custom" || customType !== QUESTION_NOTE_TYPE) return [];
		return Array.isArray(content) ? content.map((block: { text?: unknown }) => String(block?.text ?? "")) : [String(content ?? "")];
	});
	return note.open.every(({ id, question }) => told.some((text) => text.includes(`- ${id}: ${quotedQuestion(question)}`)));
}

/** The note goes beside the run's starting message only: what arrives later names its question itself. */
export function questionNoteExtension(note: HarnessQuestionNote): ExtensionFactory {
	return (pi) => {
		let sent = false;
		pi.on("before_agent_start", (_event, ctx) => {
			if (sent) return undefined;
			sent = true;
			if (questionsNoted(note, ctx.sessionManager.buildSessionProjection().messages)) return undefined;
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
