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
