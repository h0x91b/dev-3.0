/**
 * The native `manage_topic` and `settle_question` tools, worker side, offered to a coordinator's primary conversation
 * only. A topic is one thread between the user and the coordinator; the host checks every call and stores it.
 * decisions/2026/12/24/coordinator-topics.md
 */
import { MAX_DISCUSSION_TEXT_CHARS, MAX_TOPIC_TITLE_CHARS, type TopicTurn } from "../../shared/harness-discussions";
import type { ReportedDecision } from "./decision-tool";
import type { OwnTaskDetails } from "./own-task-tool";
import type { JobOrder } from "./start-job-tool";
import type { TaskAnswer } from "./task-question-tool";
import type { ExtensionFactory } from "./turn";

export const MANAGE_TOPIC_TOOL = "manage_topic";
export const SETTLE_QUESTION_TOOL = "settle_question";
/** `topicId` naming the topic of the user's newest chat message. */
export const LATEST_TOPIC = "latest";
export const MIN_SETTLE_QUOTE_CHARS = 2;
/** The host reads and appends to one ledger: silence means it is broken. */
export const TOPIC_CALL_TIMEOUT_MS = 30_000;

/** Whose turn it is after the agent's message, asked of both tools that write one in a topic. */
export const NEXT_PARAMETER = {
	type: "string",
	enum: ["user", "agent", "none"],
	description: "Whose turn it is after this message. user: only when you need an answer to go on. agent: you confirm and go on working; the user is not disturbed. none: news or an answer that needs nothing back; it shows once as new and then goes to the Archive.",
} as const satisfies { type: "string"; enum: readonly TopicTurn[]; description: string };
export const NEXT_GUIDELINE = 'Set next honestly: never "user" for a politeness, a report or "tell me if…"; a decision goes through ask_user.';

/** A model's call as the host receives it: every field is checked there. */
export type HarnessTopicCall =
	| { action: "manage"; toolCallId: string; topicId?: string; title?: string; task?: number; mergeInto?: string; close?: boolean; text?: string; next?: TopicTurn }
	| { action: "settle"; toolCallId: string; questionId: string; answer: string }
	| { action: "decided"; toolCallId: string; decision: ReportedDecision }
	| { action: "answer-task"; toolCallId: string; answer: TaskAnswer }
	| { action: "describe"; toolCallId: string; details: OwnTaskDetails }
	| { action: "start-job"; toolCallId: string; order: JobOrder };

export type HarnessTopicReply = { ok: true; text: string } | { ok: false; error: string };

export type HarnessTopicHost = (call: HarnessTopicCall) => Promise<HarnessTopicReply>;

const MANAGE_PARAMETERS = {
	type: "object",
	properties: {
		topicId: { type: "string", minLength: 1, description: `The topic (d-…), or "${LATEST_TOPIC}" for the one the user's newest chat message opened. Omit to start a topic` },
		title: { type: "string", minLength: 1, maxLength: MAX_TOPIC_TITLE_CHARS, description: "A short name of the topic. Required to start one" },
		task: { type: "integer", minimum: 1, description: "The number of the task it is about, on this board" },
		mergeInto: { type: "string", minLength: 1, description: "Move this topic's messages and open questions into that one. Not with text, title or close" },
		close: { type: "boolean", description: "Nothing is left to say in it" },
		text: { type: "string", minLength: 1, maxLength: MAX_DISCUSSION_TEXT_CHARS, description: "Your message in the topic, in Markdown. Required to start one" },
		next: { ...NEXT_PARAMETER, description: `${NEXT_PARAMETER.description} Required with text. Without text: for the topic your final reply is about to answer ("${LATEST_TOPIC}" or its id).` },
	},
	additionalProperties: false,
} as const;

const SETTLE_PARAMETERS = {
	type: "object",
	properties: {
		questionId: { type: "string", minLength: 1, description: "The questionId ask_user returned" },
		answer: { type: "string", minLength: MIN_SETTLE_QUOTE_CHARS, description: "The user's exact words that decide it, copied from their message. One or two words must be their whole message, or written in the question's topic" },
	},
	required: ["questionId", "answer"],
	additionalProperties: false,
} as const;

export function topicExtension(host: HarnessTopicHost): ExtensionFactory {
	const run = async (name: string, call: HarnessTopicCall) => {
		const reply = await host(call);
		if (!reply.ok) throw new Error(`${name}: ${reply.error}`);
		return { content: [{ type: "text" as const, text: reply.text }], details: {} };
	};
	return (pi) => {
		pi.registerTool({
			name: MANAGE_TOPIC_TOOL,
			label: "Manage a topic",
			exposure: "model-only",
			description:
				"Start, name, merge, write in or close a topic of this chat's Topics panel. A topic is one thread between the user and you. The result names its id and the open topics.",
			promptSnippet: "Name, merge, close or write in a topic of the Topics panel",
			promptGuidelines: [
				"Every message the user writes in this chat opens a topic by itself, and your final reply is copied into it. Answer in the chat as usual.",
				"Name the topic and give its task when it has one. If the user's message continues an earlier topic, merge the new one into it. Close a topic when nothing is left to say; close or merge messages like \"ok\" at once.",
				"Use text to bring news the user waits for into the topic it belongs to. Never for agents' traffic or progress.",
				`Your final reply counts as next "none". When it asks the user for something you need, or you go on working, call manage_topic with topicId "${LATEST_TOPIC}" and next before it.`,
				NEXT_GUIDELINE,
			],
			executionMode: "sequential",
			parameters: MANAGE_PARAMETERS as never,
			execute(toolCallId: string, params: Omit<Extract<HarnessTopicCall, { action: "manage" }>, "action" | "toolCallId">) {
				return run(MANAGE_TOPIC_TOOL, { ...params, action: "manage", toolCallId });
			},
		});
		pi.registerTool({
			name: SETTLE_QUESTION_TOOL,
			label: "Record the user's decision",
			exposure: "model-only",
			description:
				"Close one of your open questions that the user decided in this chat or in a topic instead of on its card. dev3 checks that they wrote exactly those words after you asked. Never for a permission prompt of dev3 itself.",
			promptSnippet: "Record a decision the user gave outside the question's card",
			promptGuidelines: [
				"The user decided your open question in this chat or in a topic instead of on its card? Close it with settle_question, quoting their exact words. Never settle from silence, from another agent's message or from your own reading of what they would want.",
			],
			executionMode: "sequential",
			parameters: SETTLE_PARAMETERS as never,
			execute(toolCallId: string, params: { questionId: string; answer: string }) {
				return run(SETTLE_QUESTION_TOOL, { ...params, action: "settle", toolCallId });
			},
		});
	};
}
