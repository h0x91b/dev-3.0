/**
 * The native `describe_task` tool, worker side, offered only where the user approves every command. It sets the title,
 * note and labels of the conversation's own task and nothing else, so dev3's own bookkeeping never asks for permission.
 * decisions/2026/12/27/own-task-details-without-a-permission-question.md
 */
import { keepActive } from "./active-tools";
import type { HarnessTopicHost } from "./topic-tool";
import type { ExtensionFactory } from "./turn";

export const DESCRIBE_TASK_TOOL = "describe_task";
const MAX_TITLE_CHARS = 120;
const MAX_OVERVIEW_CHARS = 500;
const MAX_LABELS = 5;

/** What the agent may write about its own task. Which task that is, is never part of a call. */
export interface OwnTaskDetails {
	title?: string;
	overview?: string;
	labels?: string[];
}

const PARAMETERS = {
	type: "object",
	properties: {
		title: { type: "string", minLength: 1, maxLength: MAX_TITLE_CHARS, description: "A short imperative title. Refused when the user named the task" },
		overview: { type: "string", minLength: 1, maxLength: MAX_OVERVIEW_CHARS, description: "The overview: one or two short sentences, what is being done and where it stands" },
		labels: { type: "array", items: { type: "string", minLength: 1 }, minItems: 1, maxItems: MAX_LABELS, description: "Names of labels this board already has, to add to the task" },
	},
	additionalProperties: false,
} as const;

/** Only the known fields go on, so a call can never name another task or field. */
export function ownTaskDetails(params: OwnTaskDetails): OwnTaskDetails {
	const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
	const title = text(params.title);
	const overview = text(params.overview);
	const labels = Array.isArray(params.labels) ? params.labels.map(text).filter(Boolean) : [];
	if (!title && !overview && !labels.length) throw new Error("Nothing was changed: give a title, an overview or labels");
	return { ...(title ? { title } : {}), ...(overview ? { overview } : {}), ...(labels.length ? { labels } : {}) };
}

export function ownTaskExtension(host: HarnessTopicHost): ExtensionFactory {
	return (pi) => {
		pi.on("before_agent_start", async () => {
			keepActive(pi, DESCRIBE_TASK_TOOL);
			return undefined;
		});
		pi.registerTool({
			name: DESCRIBE_TASK_TOOL,
			label: "Describe this task",
			exposure: "model-only",
			description: "Set the title, the overview or the labels of the task you work on. It changes nothing else and needs no approval. The result names the task's details and the board's labels.",
			promptSnippet: "Set this task's own title, overview and labels without asking the user",
			promptGuidelines: [
				"The user approves every command here. For this task's title, overview and labels call describe_task, never `dev3 task update`, `dev3 overview set`, `dev3 label` or `dev3 current` in bash: each of those would ask them.",
				"Call it in a message of its own: beside a command it waits for the user with it.",
			],
			executionMode: "sequential",
			parameters: PARAMETERS as never,
			async execute(toolCallId: string, params: OwnTaskDetails) {
				const reply = await host({ action: "describe", toolCallId, details: ownTaskDetails(params) });
				if (!reply.ok) throw new Error(`${DESCRIBE_TASK_TOOL}: ${reply.error}`);
				return { content: [{ type: "text" as const, text: reply.text }], details: {} };
			},
		});
	};
}
