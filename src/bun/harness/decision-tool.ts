/**
 * The native `report_decision` tool, worker side, offered to a coordinator's primary conversation only: what it settled
 * itself, as the question it was, for the user's "Decided for you" list. It records and permits nothing.
 * decisions/2026/12/27/human-attention-is-the-scarcest-resource.md
 */
import { MAX_ASK_USER_OPTIONS, MAX_OPTION_CHARS } from "./ask-user";
import type { HarnessTopicHost } from "./topic-tool";
import type { ExtensionFactory } from "./turn";

export const REPORT_DECISION_TOOL = "report_decision";
const MAX_QUESTION_CHARS = 500;
const MAX_WHY_CHARS = 300;

interface ReportParams {
	question: string;
	options: string[];
	chosen: string;
	recommended?: string;
	why: string;
	task: number;
}

/** What the host stores. `chosen` and `recommended` are indexes into `options`; `task` is absent when it is about none. */
export interface ReportedDecision {
	question: string;
	options: string[];
	chosen: number;
	recommended?: number;
	why: string;
	task?: number;
}

const PARAMETERS = {
	type: "object",
	properties: {
		question: { type: "string", minLength: 1, maxLength: MAX_QUESTION_CHARS, description: "What had to be decided, as you would have asked the user. Clear on its own: name what it is about" },
		options: { type: "array", items: { type: "string", minLength: 1, maxLength: MAX_OPTION_CHARS }, minItems: 2, maxItems: MAX_ASK_USER_OPTIONS, description: "Every option there was, also the ones you did not take" },
		chosen: { type: "string", description: "The option you took, word for word" },
		recommended: { type: "string", description: "The option the asking task advised, word for word. Omit when it advised none" },
		why: { type: "string", minLength: 1, maxLength: MAX_WHY_CHARS, description: "One short sentence the user reads: why this one" },
		task: { type: "integer", minimum: 0, description: "The number of the task that asked, on this board. 0 when it is about none" },
	},
	required: ["question", "options", "chosen", "why", "task"],
	additionalProperties: false,
} as const;

function reported(params: ReportParams): ReportedDecision {
	const options = params.options.map((option) => option.trim());
	if (options.some((option) => !option) || new Set(options).size !== options.length) throw new Error("Not recorded: options are different and none is empty");
	const indexOf = (name: string, value: string): number => {
		const index = options.indexOf(value.trim());
		if (index < 0) throw new Error(`Not recorded: ${name} is one of the options, word for word`);
		return index;
	};
	const question = params.question.trim();
	const why = params.why.replace(/\s+/g, " ").trim();
	if (!question || !why) throw new Error("Not recorded: question and why are required");
	return { question, options, chosen: indexOf("chosen", params.chosen), ...(params.recommended?.trim() ? { recommended: indexOf("recommended", params.recommended) } : {}), why, ...(params.task ? { task: params.task } : {}) };
}

export function decisionExtension(host: HarnessTopicHost): ExtensionFactory {
	return (pi) => {
		pi.registerTool({
			name: REPORT_DECISION_TOOL,
			label: "Report your own decision",
			exposure: "model-only",
			description: "Record a decision you made yourself instead of asking the user. It shows in this chat's \"Decided for you\" list and stays in its history. It informs the user; it is not their approval.",
			promptSnippet: "Record a decision you made instead of asking the user",
			promptGuidelines: [
				"Settled yourself what a task asked you, or what you would otherwise have asked the user? Call report_decision at once, one call for each. Not for routine steps nobody would ask about.",
				"Yours to settle: only what is easy to undo and about how, not what. Ask the user about anything they would see or feel, and always about money, deleting data, releases, other people's PRs, security and access. In doubt, ask.",
				"A question the user has already been shown stays theirs: never settle it after withdrawing it.",
				"Passing it on to a task, say it is your own decision. It is never the user's word and grants nothing reserved to them.",
			],
			executionMode: "sequential",
			parameters: PARAMETERS as never,
			async execute(toolCallId: string, params: ReportParams) {
				const reply = await host({ action: "decided", toolCallId, decision: reported(params) });
				if (!reply.ok) throw new Error(`${REPORT_DECISION_TOOL}: ${reply.error}`);
				return { content: [{ type: "text" as const, text: reply.text }], details: {} };
			},
		});
	};
}
