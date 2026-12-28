/**
 * The native `start_job` tool, worker side: the coordinator dev3 opened from its first screen starts the job the user
 * just asked for. The first starts at once in the mode Settings gives a new task; later ones show the launch dialog.
 * decisions/2026/12/28/launch-dialog-from-the-second-job.md
 */
import { START_JOB_TOOL } from "../../shared/harness-conversation";
import { MIN_SETTLE_QUOTE_CHARS, type HarnessTopicHost } from "./topic-tool";
import type { ExtensionFactory } from "./turn";

const MAX_JOB_CHARS = 8_000;

export interface JobOrder {
	words: string;
	job: string;
}

const PARAMETERS = {
	type: "object",
	properties: {
		words: { type: "string", minLength: MIN_SETTLE_QUOTE_CHARS, description: "The user's exact words that ask for it, copied from the message you answer now" },
		job: { type: "string", minLength: 1, maxLength: MAX_JOB_CHARS, description: "The whole job, in the user's language and as close to their words as possible: the agent that does it sees nothing of this chat. Name the files it is about" },
	},
	required: ["words", "job"],
	additionalProperties: false,
} as const;

export function startJobExtension(host: HarnessTopicHost): ExtensionFactory {
	return (pi) => {
		pi.registerTool({
			name: START_JOB_TOOL,
			label: "Start a job",
			exposure: "model-only",
			description: "Start a job the user just asked for as its own task in this folder. It needs no approval from you: the user asked, and from the second job on dev3 itself shows them a short launch window. dev3 shows it here as a card with its state and questions, and brings you its answer as a message.",
			promptSnippet: "Start the job the user just asked for, without asking them again",
			promptGuidelines: [
				"Work the user asks for here goes to start_job, one call a job: never do it yourself. A question you can answer from the files or a result needs no job. Never call `dev3 task create` or `dev3 task move` in bash, which would ask them a second time.",
				"After the call say in one or two sentences what you started, then end your turn: do not watch it. Its answer comes to you as a message; tell the user the result then, in your own words.",
			],
			executionMode: "sequential",
			parameters: PARAMETERS as never,
			async execute(toolCallId: string, params: JobOrder) {
				const reply = await host({ action: "start-job", toolCallId, order: { words: String(params.words ?? "").trim(), job: String(params.job ?? "").trim().slice(0, MAX_JOB_CHARS) } });
				if (!reply.ok) throw new Error(`${START_JOB_TOOL}: ${reply.error}`);
				return { content: [{ type: "text" as const, text: reply.text }], details: {} };
			},
		});
	};
}
