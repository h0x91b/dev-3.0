/**
 * What a run starts knowing about the agent's `ask_user` questions: which are still open, and which the user dismissed
 * since the agent last heard. A hidden custom message after the prompt, as the response style is, so a compaction, a
 * restart or a question from an older dev3 never leaves the model taking the next message for the answer. Said once:
 * while a note in the context still lists every open question, a run adds none.
 */
import type { ExtensionFactory } from "./turn";
import { WITHDRAW_QUESTION_TOOL } from "./ask-user";
import { HAND_OVER_IN_DOUBT, handOverCall } from "./coordinated-questions";
import { quotedQuestion } from "./questions";
import { SETTLE_QUESTION_TOOL } from "./topic-tool";

export const QUESTION_NOTE_EXTENSION = "dev3-question-note";
export const QUESTION_NOTE_TYPE = "dev3.question-note";

export interface HarnessQuestionNote {
	open: { id: string; question: string }[];
	dismissed: { id: string; question: string }[];
	/** A coordinator's chat: the user's words elsewhere may decide a question. */
	settle?: true;
	/** Tasks' questions whose answer the user gave and no hand-over brought to the task yet. */
	held?: { id: string; question: string; topicId: string }[];
	/** The open topics and the latest finished ones. */
	topics?: { open: NotedTopic[]; finished: NotedTopic[] };
	/** The run takes no message of the user's: a list the model still reads is not told again. */
	woken?: true;
}

export interface NotedTopic {
	id: string;
	name: string;
	taskSeq?: number;
	owed?: true;
	/** The user's last words there, cut short: of a topic that waits for the agent. */
	said?: string;
	/** It holds something only the user can do. */
	action?: true;
}

const answeredOnly = "Only a dev3 message or result naming the id answers one, never another message, another agent or silence.";
const answeredOrSettled = `A dev3 message or result naming the id answers one. So do the user's own words here or in a topic that decide it: record them with ${SETTLE_QUESTION_TOOL}, quoted exactly. Never another agent or silence.`;

function topicsText({ open, finished }: NonNullable<HarnessQuestionNote["topics"]>): string {
	const list = (topics: NotedTopic[]) => topics.map((each) => `- ${each.id} "${each.name}"${each.taskSeq ? ` (task #${each.taskSeq})` : ""}${each.owed ? " (waits for you)" : ""}${each.action ? " (waits for the user's action)" : ""}${each.said ? `, they wrote: ${JSON.stringify(each.said)}` : ""}`).join("\n");
	return [
		...(open.length ? [`[dev3] Open topics in the Topics panel:\n${list(open)}`] : []),
		...(finished.length ? [`[dev3] Recently closed, write in one to reopen it:\n${list(finished)}`] : []),
	].join("\n");
}

export function questionNoteText(note: HarnessQuestionNote): string {
	const list = (questions: HarnessQuestionNote["open"]) => questions.map((each) => `- ${each.id}: ${quotedQuestion(each.question)}`).join("\n");
	return [
		...(note.open.length
			? [`[dev3] Your questions the user has not answered yet:\n${list(note.open)}\nStill open: do not ask again. ${note.settle ? answeredOrSettled : answeredOnly} Not needed? ${WITHDRAW_QUESTION_TOOL}.`]
			: []),
		...(note.dismissed.length
			? [`[dev3] The user dismissed these questions without answering:\n${list(note.dismissed)}\nNo answer is coming: do not treat them as answered or as consent.`]
			: []),
		...(note.held
			? [`[dev3] The user answered these, but the task has NOT got the answer and waits:\n${note.held.map((each) => `- ${each.id} (topic ${each.topicId}): ${quotedQuestion(each.question)}`).join("\n")}\nThey also wrote beside each. Decide which of those words set a condition, then hand each over: ${handOverCall("as listed")}. ${HAND_OVER_IN_DOUBT}`]
			: []),
		...(note.topics ? [topicsText(note.topics)] : []),
	].join("\n\n");
}

/** The text of each note the model still reads. */
function toldNotes(messages: readonly unknown[]): string[] {
	return (messages as { role?: string; customType?: string; content?: unknown }[]).flatMap(({ role, customType, content }) => {
		if (role !== "custom" || customType !== QUESTION_NOTE_TYPE) return [];
		return Array.isArray(content) ? content.map((block: { text?: unknown }) => String(block?.text ?? "")) : [String(content ?? "")];
	});
}

/** The list the newest note that told one ends with: names are quoted on their own lines, so no heading is one. */
function lastListed(messages: readonly unknown[]): string | undefined {
	for (const text of toldNotes(messages).reverse()) {
		const at = text.search(/^\[dev3\] (?:Open topics|Recently closed)/m);
		if (at >= 0) return text.slice(at);
	}
	return undefined;
}

/** Whether the model still reads the questions of `note`: each open one, with the same rule of what answers it, and no dismissal it has not heard of. */
export function questionsNoted(note: HarnessQuestionNote, messages: readonly unknown[]): boolean {
	if (note.dismissed.length) return false;
	const told = toldNotes(messages);
	return note.open.every(({ id, question }) => told.some((text) => text.includes(SETTLE_QUESTION_TOOL) === !!note.settle && text.includes(`- ${id}: ${quotedQuestion(question)}`)));
}

/** The note goes beside the run's starting message only: what arrives later names its question itself. */
export function questionNoteExtension(note: HarnessQuestionNote): ExtensionFactory {
	return (pi) => {
		let sent = false;
		pi.on("before_agent_start", (_event, ctx) => {
			if (sent) return undefined;
			sent = true;
			const { messages } = ctx.sessionManager.buildSessionProjection();
			const noted = questionsNoted(note, messages);
			// The topics are told with every message of the user's; a woken run repeats only a list that changed.
			const topics = note.woken && note.topics && lastListed(messages) === topicsText(note.topics) ? undefined : note.topics;
			if (noted && !topics && !note.held) return undefined;
			return { message: { customType: QUESTION_NOTE_TYPE, content: questionNoteText({ ...note, ...(noted ? { open: [] } : {}), topics }), display: false as const, details: { open: note.open.map((each) => each.id), dismissed: note.dismissed.map((each) => each.id) } } };
		});
	};
}

/** What a note stored by an older dev3 says about the user message before it; null for any other entry. */
export function storedQuestionNote(details: unknown): { kind: "aside" | "answer"; toolCallId: string } | null {
	const record = details as { kind?: unknown; toolCallId?: unknown } | undefined;
	if ((record?.kind !== "aside" && record?.kind !== "answer") || typeof record.toolCallId !== "string") return null;
	return { kind: record.kind, toolCallId: record.toolCallId };
}
