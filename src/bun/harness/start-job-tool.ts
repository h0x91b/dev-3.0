/**
 * The native `start_job` tool, worker side: a coordinator in a folder that asks before changes starts the job the user
 * just asked for, without a permission question or a launch dialog. The job itself asks before every change.
 * decisions/2026/12/28/first-start-in-three-steps.md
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
			description: "Start a job the user just asked for as its own task in this folder. It needs no approval: the user asked, and the job asks them before it changes a file. dev3 shows it here as a card with its state, questions and result.",
			promptSnippet: "Start the job the user just asked for, without asking them again",
			promptGuidelines: [
				"The user approves every command and every file change here. Work they ask for goes to start_job, one call a job: never do it yourself, and never `dev3 task create` or `dev3 task move` in bash, which would ask them.",
				"Its card tells the user how it goes, asks them what it needs and shows the result: after the call say in one short sentence that it started, and do not watch it, report it or repeat its result.",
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
