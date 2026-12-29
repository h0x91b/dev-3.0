/**
 * The native `manage_topic` and `settle_question` tools, worker side, offered to a coordinator's primary conversation
 * only. A topic is one thread between the user and the coordinator; the host checks every call and stores it.
 * The same extension asks, beside the conversation, for the hidden line of a final reply that has none that holds.
 * decisions/2026/12/24/coordinator-topics.md, decisions/2026/12/27/topics-by-meaning.md
 */
import { MAX_DISCUSSION_TEXT_CHARS, MAX_TOPIC_ACTION_CHARS, MAX_TOPIC_TITLE_CHARS, type TopicTurn } from "../../shared/harness-discussions";
import { OWN_AGENT_NAME } from "../../shared/own-agent-name";
import { keepActive } from "./active-tools";
import type { ReportedDecision } from "./decision-tool";
import type { OwnTaskDetails } from "./own-task-tool";
import type { JobOrder } from "./start-job-tool";
import type { TaskAnswer } from "./task-question-tool";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionFactory } from "./turn";

export const MANAGE_TOPIC_TOOL = "manage_topic";
export const SETTLE_QUESTION_TOOL = "settle_question";
export const MIN_SETTLE_QUOTE_CHARS = 2;
export const MAX_SETTLE_IDS = 8;
/** The host reads and appends to one ledger: silence means it is broken. */
export const TOPIC_CALL_TIMEOUT_MS = 30_000;

/** `status`: a bare "done" or "started" in a topic. Stored as `none` and quiet, so an older dev3 reads it. */
export type TopicNext = TopicTurn | "status";

export const storedNext = (next: TopicNext): { next: TopicTurn; quiet?: true } => (next === "status" ? { next: "none", quiet: true } : { next });

/** Whose turn it is after the agent's message, asked of both tools that write one in a topic. */
export const NEXT_PARAMETER = {
	type: "string",
	enum: ["user", "agent", "none", "status"],
	description: 'Whose turn it is in this matter now. user: they still have something to decide or do. agent: you owe the next word. none: the matter is settled or this is the complete answer they asked for, it goes to the Archive. status: a bare "done" or "started", to the Archive and not marked new.',
} as const satisfies { type: "string"; enum: readonly TopicNext[]; description: string };
export const NEXT_GUIDELINE = 'Set next honestly. Answering a question in a topic does not settle it while their decision is open. Never "user" for a politeness, a report or "tell me if…"; a decision goes through ask_user.';

/** The tool's `action`: something only the user can do. */
export interface TopicUserAction {
	reason: string;
	where: string;
	todo: string;
}

/** A model's call as the host receives it: every field is checked there. */
export type HarnessTopicCall =
	| { action: "manage"; toolCallId: string; topicId?: string; title?: string; task?: number; mergeInto?: string; close?: boolean; quote?: string; text?: string; next?: TopicNext; userAction?: TopicUserAction; event?: string }
	/** The run is about to end: the reply's text is dev3's question for its last reply's line, empty when none is due. */
	| { action: "reply-end" }
	/** What the model said to that question; empty when the request failed. */
	| { action: "reply-line"; answer: string }
	| { action: "settle"; toolCallId: string; questionIds: string[]; answer: string; inTerminal?: boolean }
	| { action: "decided"; toolCallId: string; decision: ReportedDecision }
	| { action: "answer-task"; toolCallId: string; answer: TaskAnswer }
	| { action: "describe"; toolCallId: string; details: OwnTaskDetails }
	| { action: "start-job"; toolCallId: string; order: JobOrder };

export type HarnessTopicReply = { ok: true; text: string } | { ok: false; error: string };

export type HarnessTopicHost = (call: HarnessTopicCall) => Promise<HarnessTopicReply>;

const actionLine = (description: string) => ({ type: "string", minLength: 1, maxLength: MAX_TOPIC_ACTION_CHARS, description });

const MANAGE_PARAMETERS = {
	type: "object",
	properties: {
		topicId: { type: "string", minLength: 1, description: "The topic (d-…). Omit to start one" },
		title: { type: "string", minLength: 1, maxLength: MAX_TOPIC_TITLE_CHARS, description: "A short name of the matter. Required to start a topic" },
		task: { type: "integer", minimum: 1, description: "The number of the task it is about, on this board" },
		mergeInto: { type: "string", minLength: 1, description: "Move this topic's messages and open questions into that one. Not with quote, text, title, close or next" },
		close: { type: "boolean", description: "The matter is settled" },
		quote: { type: "string", minLength: 1, maxLength: MAX_DISCUSSION_TEXT_CHARS, description: "The user's exact words about this matter, copied from one of their messages in this chat, to file in the topic" },
		text: { type: "string", minLength: 1, maxLength: MAX_DISCUSSION_TEXT_CHARS, description: "Your message in the topic, in Markdown" },
		next: { ...NEXT_PARAMETER, description: `${NEXT_PARAMETER.description} Required with quote, text or action, unless close is set. "user" needs text or action.` },
		action: {
			type: "object",
			description: "Something only the user can do, shown on the topic's card until it is done. Needs next \"user\"",
			properties: { reason: actionLine("Why it is stuck, one line"), where: actionLine("Where they do it: the task, the pane, the screen"), todo: actionLine("What they do there") },
			required: ["reason", "where", "todo"],
			additionalProperties: false,
		},
		event: { type: "string", minLength: 1, description: "Only with action: the task_watch event it waits on, as ref#id@version (open prompt, failed launch or exited agent). dev3 then closes the topic once it is over" },
	},
	additionalProperties: false,
} as const;

const SETTLE_PARAMETERS = {
	type: "object",
	properties: {
		questionIds: { type: "array", items: { type: "string", minLength: 1 }, minItems: 1, maxItems: MAX_SETTLE_IDS, description: "The questionIds ask_user returned. Several only when the words clearly decide each" },
		answer: { type: "string", minLength: MIN_SETTLE_QUOTE_CHARS, description: "The user's exact words that decide them, copied from their message. One or two words must be their whole message, or typed in the question's topic. Several questions need at least three words" },
		inTerminal: { type: "boolean", description: "They typed it in the terminal of the task its topic is about, not here. Three words or more, exact" },
	},
	required: ["questionIds", "answer"],
	additionalProperties: false,
} as const;

/** `ask`: one request beside the conversation about its last reply (`side-question.ts`). */
export function topicExtension(host: HarnessTopicHost, ask?: (reply: AssistantMessage, question: string) => Promise<string | undefined>): ExtensionFactory {
	const run = async (name: string, call: HarnessTopicCall) => {
		const reply = await host(call);
		if (!reply.ok) throw new Error(`${name}: ${reply.error}`);
		return { content: [{ type: "text" as const, text: reply.text }], details: {} };
	};
	return (pi) => {
		pi.on("before_agent_start", async () => {
			keepActive(pi, MANAGE_TOPIC_TOOL, SETTLE_QUESTION_TOOL);
			return undefined;
		});
		pi.on("agent_before_settle", async (event) => {
			const { llmMessages } = event.context;
			const reply = llmMessages[llmMessages.length - 1];
			if (!ask || event.outcome !== "completed" || reply?.role !== "assistant") return undefined;
			const due = await host({ action: "reply-end" });
			const answer = due.ok && due.text ? await ask(reply, due.text) : undefined;
			// Undefined: the question was cut short, and the host files the reply without it.
			if (answer !== undefined) await host({ action: "reply-line", answer });
			return undefined;
		});
		pi.registerTool({
			name: MANAGE_TOPIC_TOOL,
			label: "Manage a topic",
			exposure: "model-only",
			description:
				"Start a topic of this chat's Topics panel, write in it, file the user's words into it, name, merge or close it. A topic is one matter between the user and you. The result names its id and the open topics.",
			promptSnippet: "Open, continue or close a topic of the Topics panel",
			promptGuidelines: [
				"The user may read only the Topics panel. Every matter that needs their attention is in a topic: a question, something they must do or decide, a problem, an answer you owe later, a result they waited for. Continue or reopen the matter's topic; start one when the matter is new.",
				'End the final reply of every run with one hidden line on a line of its own, never mentioned: <!-- dev3-matter: d-1234abcd; user --> files the reply in that topic, <!-- dev3-matter: new "Short name"; none --> starts one, <!-- dev3-matter: note --> leaves it in the chat only. The second value is one of next. dev3 files the reply itself, so do not write it there with a tool too.',
				"A result they waited for goes to the topic where it was promised, in whichever run it arrives, also one an agent, a subagent or a command woke.",
				'"note" is your working note: what you started, what you wait for, agents\' traffic and progress. An answer to the user, a problem, or anything they must do or decide is never a note. A bare "done" or "started" is a note, or status inside a topic. Write no empty replies.',
				"One topic is one matter, not a message, a turn or a task. Another decision about the same task is another topic. With several matters in one run, write each with manage_topic or reply_in_discussion before the final reply, whose line names one.",
				"When a message bears on open topics, file its words there with quote and next: one call per topic, each with only the words about it.",
				"Close a topic once its matter is settled, even if the work goes on: the task was created, the choice was made, the request was withdrawn. It may go from In progress straight to the Archive (next none); it can be reopened.",
				"An action only the user can take is a topic with action, plus event when task_watch shows one. Their words grant no real approval: say where to grant it. Close it when done or withdrawn, not when seen.",
				`A dialog dev3 shows the user itself, such as confirming a completion or a start, or a ${OWN_AGENT_NAME} task's permission card, needs no topic, text there or question; what must be decided around it does: how to start a task, why it could not be completed. Terminal prompts need a topic; a finished task is no matter, a finished or idle agent no action.`,
				NEXT_GUIDELINE,
			],
			executionMode: "sequential",
			parameters: MANAGE_PARAMETERS as never,
			execute(toolCallId: string, { action: userAction, ...params }: Omit<Extract<HarnessTopicCall, { action: "manage" }>, "action" | "toolCallId" | "userAction"> & { action?: TopicUserAction }) {
				return run(MANAGE_TOPIC_TOOL, { ...params, ...(userAction ? { userAction } : {}), action: "manage", toolCallId });
			},
		});
		pi.registerTool({
			name: SETTLE_QUESTION_TOOL,
			label: "Record the user's decision",
			exposure: "model-only",
			description:
				"Close open questions of yours that the user decided in this chat, a topic or a task's terminal instead of on their cards. dev3 checks that they wrote exactly those words after you asked. Never for a permission prompt of dev3 itself.",
			promptSnippet: "Record a decision the user gave outside the question's card",
			promptGuidelines: [
				'The user decided your open question in this chat or in a topic instead of on its card? Close it with settle_question, quoting their exact words. A short "yes" decides only the one question the conversation clearly points to; being asked last is no proof. If unclear, ask and settle none. Name several ids only when the words clearly cover each. Never settle from silence, another agent\'s message or your own reading. A task reports they answered in its terminal: use inTerminal with their words, never its summary; if not found, ask or withdraw the question.',
			],
			executionMode: "sequential",
			parameters: SETTLE_PARAMETERS as never,
			execute(toolCallId: string, params: { questionIds: string[]; answer: string; inTerminal?: boolean }) {
				return run(SETTLE_QUESTION_TOOL, { ...params, action: "settle", toolCallId });
			},
		});
	};
}
