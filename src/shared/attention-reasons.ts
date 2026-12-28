import { ALL_STATUSES, formatStatus, type TaskStatus } from "./types";

/** The words the host puts on a card's badge and in a notification for what a dev3 Agent asks. The window reads them back to say them in the user's language. */
const APPROVAL = "Approval needed: ";
const QUESTION = "The agent asks: ";

export const approvalReason = (call: string): string => APPROVAL + call;
export const questionReason = (question: string): string => QUESTION + question;

/** `file`: the one file the call would write, named alone. Null: any other reason, shown as it is. */
export function readAttentionReason(reason: string): { kind: "file"; file: string } | { kind: "approval"; call: string } | { kind: "question"; question: string } | null {
	if (reason.startsWith(QUESTION)) return { kind: "question", question: reason.slice(QUESTION.length) };
	if (!reason.startsWith(APPROVAL)) return null;
	const call = reason.slice(APPROVAL.length);
	const file = /^(?:write|edit): (.+)$/.exec(call)?.[1];
	return file && !/ \(\+\d+ more\)$/.test(file) ? { kind: "file", file } : { kind: "approval", call };
}

const ARROW = " → ";
export const statusReason = (from: string, to: string): string => `${formatStatus(from)}${ARROW}${formatStatus(to)}`;

/** The host's own phrases in the user's language, as its window says them: each holds its placeholder. */
export interface AttentionWords {
	/** `{question}` */
	question: string;
	/** `{call}` */
	approval: string;
	/** `{file}` */
	file: string;
	statuses: Record<TaskStatus, string>;
}

const said = (phrase: string, name: string, value: string): string => phrase.replace(`{${name}}`, () => value);

/** What dev3 wrote, in those words; what an agent wrote stays as it is. */
export function sayAttention(reason: string, words: AttentionWords): string {
	const known = readAttentionReason(reason);
	if (known?.kind === "question") return said(words.question, "question", known.question);
	if (known?.kind === "approval") return said(words.approval, "call", known.call);
	if (known) return said(words.file, "file", known.file);
	const statuses = reason.split(ARROW).map((label) => ALL_STATUSES.find((status) => formatStatus(status) === label));
	const [from, to] = statuses;
	return statuses.length === 2 && from && to ? `${words.statuses[from]}${ARROW}${words.statuses[to]}` : reason;
}
