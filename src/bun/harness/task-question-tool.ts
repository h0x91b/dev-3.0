/**
 * The native `answer_task_question` tool, worker side, offered to a coordinator's primary conversation only: its answer
 * to a question a task under it asked. The host checks whose words it is and what the user lets the coordinator decide.
 * decisions/2026/12/27/a-childs-question-goes-to-its-coordinator.md
 */
import { DECISION_KINDS, type DecisionKind, parseDecisionKinds } from "../../shared/coordinator-autonomy";
import { MAX_DECISION_LINE_CHARS } from "../../shared/harness-away";
import { keepActive } from "./active-tools";
import { MAX_SHEET_ITEMS } from "./ask-user";
import { MIN_SETTLE_QUOTE_CHARS, type HarnessTopicHost } from "./topic-tool";
import type { ExtensionFactory } from "./turn";

export const ANSWER_TASK_QUESTION_TOOL = "answer_task_question";
const MAX_ANSWER_CHARS = 1_000;
const MAX_WHY_CHARS = 300;

/** What the host checks and stores: one answer per decision of the question. */
export type TaskAnswer =
	| ({ questionId: string; answers: string[] } & ({ by: "user_words"; quote: string } | { by: "own_decision"; lines: string[]; why: string; kinds: DecisionKind[] }))
	/** The user's own answer that dev3 held back; `conditions`: their words that go with it to that task. */
	| { questionId: string; by: "user_answer"; conditions: string[] };

interface AnswerParams {
	questionId: string;
	by: string;
	answers?: string[];
	quote?: string;
	conditions?: string[];
	lines?: string[];
	why?: string;
	kinds?: string[];
}

const PARAMETERS = {
	type: "object",
	properties: {
		questionId: { type: "string", minLength: 1, description: "The task's question (q-…), as dev3's message names it" },
		by: { type: "string", enum: ["user_words", "own_decision", "user_answer"], description: "Whose answer it is: what the user already said in this chat, your own decision, or the user's answer that dev3 says it held back" },
		answers: { type: "array", minItems: 1, maxItems: MAX_SHEET_ITEMS, items: { type: "string", minLength: 1, maxLength: MAX_ANSWER_CHARS }, description: "Not with user_answer. The answer the task gets: one, or for a sheet one per item, in its order. An option word for word where one fits" },
		quote: { type: "string", minLength: MIN_SETTLE_QUOTE_CHARS, description: "With user_words: the user's exact words that decide it, copied from their message. One or two words count only as a whole message written after the question, outside a topic" },
		conditions: { type: "array", maxItems: 8, items: { type: "string", minLength: 1 }, description: "With user_answer: what the user wrote that sets a condition for that task, each word for word; omit it when nothing does" },
		lines: { type: "array", maxItems: MAX_SHEET_ITEMS, items: { type: "string", minLength: 1, maxLength: MAX_DECISION_LINE_CHARS }, description: "With own_decision: for each answer, what you decided and about what, as the user reads it in their list" },
		why: { type: "string", maxLength: MAX_WHY_CHARS, description: "With own_decision: one short sentence for the user" },
		kinds: { type: "array", items: { type: "string", enum: DECISION_KINDS }, description: "With own_decision: every kind it touches, as your system text defines them" },
	},
	required: ["questionId", "by"],
	additionalProperties: false,
} as const;

export function taskAnswer(params: AnswerParams): TaskAnswer {
	const questionId = params.questionId.trim();
	if (params.by === "user_answer") {
		const conditions = (params.conditions ?? []).map((words) => words.trim());
		if (conditions.some((words) => !words)) throw new Error("Not answered: every condition needs words");
		if ([params.quote, params.answers, params.lines, params.why, params.kinds].some((field) => field !== undefined)) throw new Error("Not answered: user_answer takes only conditions, the user's exact words");
		return { questionId, by: "user_answer", conditions };
	}
	if (params.conditions) throw new Error("Not answered: conditions go only with user_answer");
	const answers = (params.answers ?? []).map((answer) => answer.trim());
	if (!answers.length || answers.some((answer) => !answer)) throw new Error("Not answered: every answer needs words");
	const about = { questionId, answers };
	if (params.by === "user_words") {
		const quote = params.quote?.trim();
		if (!quote) throw new Error("Not answered: user_words needs quote, the user's exact words");
		return { ...about, by: "user_words", quote };
	}
	const why = (params.why ?? "").replace(/\s+/g, " ").trim();
	const kinds = parseDecisionKinds(params.kinds) ?? [];
	const lines = (params.lines ?? []).map((line) => line.replace(/\s+/g, " ").trim());
	if (lines.length !== answers.length || lines.some((line) => !line)) throw new Error("Not answered: own_decision needs lines, one for each answer");
	if (!why || !kinds.length || kinds.length !== new Set(params.kinds).size) throw new Error(`Not answered: own_decision needs why, and kinds out of ${DECISION_KINDS.join(", ")}`);
	return { ...about, by: "own_decision", lines, why, kinds };
}

export function taskQuestionExtension(host: HarnessTopicHost): ExtensionFactory {
	return (pi) => {
		pi.on("before_agent_start", async () => {
			keepActive(pi, ANSWER_TASK_QUESTION_TOOL);
			return undefined;
		});
		pi.registerTool({
			name: ANSWER_TASK_QUESTION_TOOL,
			label: "Answer a task's question",
			exposure: "model-only",
			description: "Answer a question that a task you lead asked and dev3 brought to you first. The task gets the answer by itself and is told whose it is.",
			promptSnippet: "Answer a question of a task you lead",
			promptGuidelines: [
				"A task you lead asks you before the user. Settle its question at once: answer_task_question when the user already said it or it is yours to decide, otherwise ask_user with taskQuestionId. In doubt, ask the user.",
				"Never answer it with dev3 message, and never pass your own decision off as the user's word. Money, deleting data, releases, access and other people's PRs are always asked.",
			],
			executionMode: "sequential",
			parameters: PARAMETERS as never,
			async execute(toolCallId: string, params: AnswerParams) {
				const reply = await host({ action: "answer-task", toolCallId, answer: taskAnswer(params) });
				if (!reply.ok) throw new Error(`${ANSWER_TASK_QUESTION_TOOL}: ${reply.error}`);
				return { content: [{ type: "text" as const, text: reply.text }], details: {} };
			},
		});
	};
}
