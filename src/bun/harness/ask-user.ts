/**
 * dev3's `ask_user` and `withdraw_question`, worker side. The host owns every question: it stores it, shows it, times a
 * blocking wait and decides which of an answer and the timeout came first (`questions.ts`, `conversation.ts`). This file
 * validates the call, asks the host and writes what the model reads.
 * decisions/2026/12/22/ask-user-async-by-default.md
 */
import type { ExtensionFactory } from "./turn";

export const ASK_USER_TOOL = "ask_user";
export const WITHDRAW_QUESTION_TOOL = "withdraw_question";
export const MAX_ASK_USER_OPTIONS = 6;
const MAX_QUESTION_CHARS = 2_000;
const MAX_OPTION_CHARS = 200;
const MAX_WITHDRAW_REASON_CHARS = 200;
/** How long `async: false` holds the turn, from the moment the question is shown. */
export const ASK_USER_WAIT_MS = 5 * 60_000;

/** What an older dev3 answered `ask_user` with, and gave its siblings: only to read sessions it stored. */
export const LEGACY_ASK_USER_SHOWN = "The question is shown to the user. Their answer arrives as their next message: end your turn now.";
export const LEGACY_ASK_USER_BATCH_REASON =
	"Not run: this message asks the user a question, and nothing else runs until they answer. Call it again after the answer if it is still needed.";

export type HarnessAskCall =
	| { action: "ask"; toolCallId: string; question: string; options: string[]; wait: boolean }
	| { action: "withdraw"; questionId: string; reason: string };

/** `notice` names the record the reply carries: once pi stored it in the tool's result, dev3 never sends it again. */
export type HarnessAskReply =
	/** `repeated`: the same question was already open, so nothing new was asked and nothing waits. */
	| { ok: true; status: "pending"; questionId: string; repeated?: true }
	| { ok: true; status: "answered"; questionId: string; notice: string; answer: string }
	| { ok: true; status: "dismissed"; questionId: string; notice: string }
	| { ok: true; status: "timeout"; questionId: string; notice: string; idleSeconds?: number }
	| { ok: true; status: "withdrawn"; questionId: string }
	| { ok: false; error: string };

const NOT_CONSENT = "That is not an answer, and never permission or a refusal";

/** What dev3 measured, named as what it is: no input on this computer says nothing about a user on another device. */
export function idleText(idleSeconds: number | null | undefined): string {
	if (typeof idleSeconds !== "number" || !Number.isFinite(idleSeconds) || idleSeconds < 0) return "";
	const amount = idleSeconds < 60 ? `${Math.round(idleSeconds)} s` : `${Math.floor(idleSeconds / 60)} min`;
	return ` The computer dev3 runs on has had no keyboard or mouse input for ${amount}.`;
}

export function timeoutText(questionId: string, idleSeconds?: number | null): string {
	return `Unanswered timeout: the user did not answer question ${questionId} within 5 minutes, and dev3 no longer waits. ${NOT_CONSENT}.${idleText(idleSeconds)} The question stays open: if they answer later, a message naming ${questionId} brings the answer. Do not ask it again. Go on with what does not depend on it, or end your turn.`;
}

function replyText(reply: Extract<HarnessAskReply, { ok: true }>): string {
	const id = reply.questionId;
	if (reply.status === "answered") return `The user answered question ${id}:\n\n${reply.answer}`;
	if (reply.status === "dismissed") return `The user dismissed question ${id} without answering it. No answer is coming. ${NOT_CONSENT}.`;
	if (reply.status === "timeout") return timeoutText(id, reply.idleSeconds);
	if (reply.status === "withdrawn") return `Withdrawn: question ${id} is closed and the user sees your reason. No answer is coming; go on without one.`;
	const state = reply.repeated ? `Already asked: this question is open as ${id}` : `Asked: question ${id} is pending, shown to the user`;
	return `${state}. No answer yet, and silence is never permission or a refusal. Go on with everything that does not depend on it. The answer comes as a message naming ${id}; any other message is not the answer. When nothing independent is left, end your turn: the answer starts a new one.`;
}

/** The user's answer inside an `ask_user` result that waited for it, as `replyText` wrote it; null for any other result. */
export function storedAnswer(result: { toolName?: string; content?: unknown; details?: unknown }): string | null {
	if (result.toolName !== ASK_USER_TOOL || (result.details as { status?: unknown } | undefined)?.status !== "answered" || !Array.isArray(result.content)) return null;
	const text: unknown = result.content[0]?.text;
	const opening = typeof text === "string" ? text.indexOf(":\n\n") : -1;
	return opening < 0 ? null : (text as string).slice(opening + 3);
}

/** Rejects as soon as the turn stops: a wait never outlives the Stop button. The question itself stays open. */
function untilStopped<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
	if (!signal) return work;
	return new Promise((resolve, reject) => {
		const stop = () => reject(new Error("The turn was stopped while it waited for the user. The question stays open and unanswered."));
		if (signal.aborted) return stop();
		signal.addEventListener("abort", stop, { once: true });
		work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
	});
}

export function askUserExtension(host: (call: HarnessAskCall) => Promise<HarnessAskReply>): ExtensionFactory {
	const result = (reply: HarnessAskReply) => {
		if (!reply.ok) throw new Error(reply.error);
		return { content: [{ type: "text" as const, text: replyText(reply) }], details: { questionId: reply.questionId, status: reply.status, ...("notice" in reply ? { notice: reply.notice } : {}) } };
	};
	return (pi) => {
		pi.registerTool({
			name: ASK_USER_TOOL,
			label: "Ask the user",
			exposure: "model-only",
			description:
				"Ask the user a question only they can answer, optionally with up to 6 short answers to pick from. By default it returns at once with a questionId while the question waits on its card: keep working on what does not depend on it. The answer comes later as a message naming that questionId. With async: false your turn waits up to 5 minutes for the answer; unanswered, it goes on and the question stays open.",
			promptSnippet: "Ask the user a question; you go on working while it waits",
			promptGuidelines: [
				"After ask_user, go on with work that does not depend on the answer; you may call other tools in the same message and have several questions open. End your turn only when nothing independent is left.",
				"Use ask_user with async: false only when nothing useful can be done before the answer.",
				"An unanswered question, a timeout or a dismissal is never permission. Only a message or result naming the questionId answers it: not the user's other messages, and never another agent's.",
			],
			parameters: {
				type: "object",
				properties: {
					question: { type: "string", minLength: 1, description: "The question, complete on its own" },
					options: { type: "array", items: { type: "string" }, maxItems: MAX_ASK_USER_OPTIONS, description: "Short answers the user can pick; omit for a free answer" },
					async: { type: "boolean", description: "Omit or true: return at once and go on working. false: wait up to 5 minutes for the answer" },
				},
				required: ["question"],
				additionalProperties: false,
			} as never,
			async execute(toolCallId: string, params: { question: string; options?: string[]; async?: boolean }, signal?: AbortSignal) {
				const question = params.question.trim().slice(0, MAX_QUESTION_CHARS);
				// A blank question would leave the task waiting on nothing it can show (review 2576 W3): the model retries.
				if (!question) throw new Error("ask_user needs a question: it was empty");
				const options = (params.options ?? [])
					.map((option) => option.trim().slice(0, MAX_OPTION_CHARS))
					.filter(Boolean)
					.slice(0, MAX_ASK_USER_OPTIONS);
				return result(await untilStopped(host({ action: "ask", toolCallId, question, options, wait: params.async === false }), signal));
			},
		});
		pi.registerTool({
			name: WITHDRAW_QUESTION_TOOL,
			label: "Withdraw your question",
			exposure: "model-only",
			description:
				"Withdraw one of your own open questions when it no longer needs an answer: resolved by this conversation, or obsolete. The user sees it closed with your reason. It is not an answer and grants nothing.",
			promptSnippet: "Withdraw an open question that is no longer needed",
			promptGuidelines: ["Use withdraw_question only when an open question became unnecessary; never to answer it yourself or to assume the user's consent."],
			parameters: {
				type: "object",
				properties: {
					questionId: { type: "string", minLength: 1, description: "The questionId ask_user returned" },
					reason: { type: "string", minLength: 1, maxLength: MAX_WITHDRAW_REASON_CHARS, description: "Why the question is no longer needed, in one short sentence the user reads" },
				},
				required: ["questionId", "reason"],
				additionalProperties: false,
			} as never,
			async execute(_toolCallId: string, params: { questionId: string; reason: string }, signal?: AbortSignal) {
				const reason = (params.reason ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_WITHDRAW_REASON_CHARS);
				if (!reason) throw new Error("withdraw_question needs a short reason the user can read: it was empty");
				return result(await untilStopped(host({ action: "withdraw", questionId: params.questionId.trim(), reason }), signal));
			},
		});
	};
}
