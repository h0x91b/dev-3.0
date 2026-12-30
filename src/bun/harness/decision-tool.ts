/**
 * The native `report_decision` tool, worker side, offered to a coordinator's primary conversation only: what it settled
 * itself, as the question it was, for the user's "Decided for you" list. It records and permits nothing.
 * decisions/2026/12/27/human-attention-is-the-scarcest-resource.md
 */
import { keepActive } from "./active-tools";
import { MAX_ASK_USER_OPTIONS, MAX_OPTION_CHARS } from "./ask-user";
import { DECISION_KINDS, type DecisionKind, parseDecisionKinds } from "../../shared/coordinator-autonomy";
import { MAX_DECISION_LINE_CHARS } from "../../shared/harness-away";
import type { HarnessTopicHost } from "./topic-tool";
import type { ExtensionFactory } from "./turn";

export const REPORT_DECISION_TOOL = "report_decision";
const MAX_QUESTION_CHARS = 500;
const MAX_WHY_CHARS = 300;

interface ReportParams {
	line: string;
	question: string;
	options: string[];
	chosen: string;
	recommended?: string;
	why: string;
	kinds: string[];
	task: number;
}

/** What the host stores. `chosen` and `recommended` are indexes into `options`; `task` is absent when it is about none. */
export interface ReportedDecision {
	line: string;
	question: string;
	options: string[];
	chosen: number;
	recommended?: number;
	why: string;
	kinds: DecisionKind[];
	task?: number;
}

const PARAMETERS = {
	type: "object",
	properties: {
		line: { type: "string", minLength: 1, maxLength: MAX_DECISION_LINE_CHARS, description: "All the user sees until they open it: what you decided and about what" },
		question: { type: "string", minLength: 1, maxLength: MAX_QUESTION_CHARS, description: "What had to be decided, as you would have asked the user" },
		options: { type: "array", items: { type: "string", minLength: 1, maxLength: MAX_OPTION_CHARS }, minItems: 2, maxItems: MAX_ASK_USER_OPTIONS, description: "Every option there was" },
		chosen: { type: "string", description: "The option you took, word for word" },
		recommended: { type: "string", description: "The option the asking task advised, word for word. Omit when it advised none" },
		why: { type: "string", minLength: 1, maxLength: MAX_WHY_CHARS, description: "One short sentence: why this one" },
		kinds: { type: "array", items: { type: "string", enum: DECISION_KINDS }, minItems: 1, description: "Every kind it touches, as your system text defines them" },
		task: { type: "integer", minimum: 0, description: "The number of the task that asked, on this board. 0 when it is about none" },
	},
	required: ["line", "question", "options", "chosen", "why", "kinds", "task"],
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
	const kinds = parseDecisionKinds(params.kinds) ?? [];
	if (!kinds.length || kinds.length !== new Set(params.kinds).size) throw new Error(`Not recorded: kinds are ${DECISION_KINDS.join(", ")}`);
	const [line, why] = [params.line, params.why].map((text) => text.replace(/\s+/g, " ").trim());
	if (!line || !question || !why) throw new Error("Not recorded: line, question and why are required");
	return { line, question, options, chosen: indexOf("chosen", params.chosen), ...(params.recommended?.trim() ? { recommended: indexOf("recommended", params.recommended) } : {}), why, kinds, ...(params.task ? { task: params.task } : {}) };
}

export function decisionExtension(host: HarnessTopicHost): ExtensionFactory {
	return (pi) => {
		pi.on("before_agent_start", async () => {
			keepActive(pi, REPORT_DECISION_TOOL);
			return undefined;
		});
		pi.registerTool({
			name: REPORT_DECISION_TOOL,
			label: "Report your own decision",
			exposure: "model-only",
			description: "Record a decision you made yourself instead of asking the user. It joins this chat's \"Decided for you\" list. It informs the user; it is not their approval.",
			promptSnippet: "Record a decision you made instead of asking the user",
			promptGuidelines: [
				"Settled yourself what a task asked you, or what you would otherwise have asked the user? Call report_decision at once, one call for each. Not for routine steps nobody would ask about.",
				"What is yours to settle is in your system text, WHAT YOU DECIDE YOURSELF. dev3 refuses a kind the user keeps. No such text? Then ask the user.",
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
