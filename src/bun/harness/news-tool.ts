/**
 * The native `report_news` tool, worker side, offered to a coordinator's primary conversation only: one line for the
 * user's "While you were away" list. The host checks and keeps it, and refuses one too many.
 * decisions/2026/12/29/while-you-were-away.md
 */
import { AWAY_NEWS_KINDS, type AwayNewsKind, MAX_NEWS_CHARS } from "../../shared/harness-away";
import { keepActive } from "./active-tools";
import type { HarnessTopicHost } from "./topic-tool";
import type { ExtensionFactory } from "./turn";

export const REPORT_NEWS_TOOL = "report_news";

/** The model's call; the host checks every field. */
export interface ReportedNews {
	kind: AwayNewsKind;
	text: string;
	task?: number;
	pr?: number;
	topicId?: string;
	replaces?: string;
}

const PARAMETERS = {
	type: "object",
	properties: {
		kind: {
			type: "string",
			enum: AWAY_NEWS_KINDS,
			description: "bad: something they rely on broke or was at risk, fixed or not. wrong: you told them something that was not so. plan: what they agreed to or count on changed. notice: they will see it themselves in what they use",
		},
		text: { type: "string", minLength: 1, maxLength: MAX_NEWS_CHARS, description: "One plain sentence, clear without this chat. If it is fixed, say so" },
		task: { type: "integer", minimum: 1, description: "The task it is about, by its number on this board" },
		pr: { type: "integer", minimum: 1, description: "The pull request it is about, in this repository" },
		topicId: { type: "string", minLength: 1, description: "The topic (d-…) that tells more" },
		replaces: { type: "string", minLength: 1, description: "The id of an entry (news-…) this one takes the place of" },
	},
	required: ["kind", "text"],
	additionalProperties: false,
} as const;

export function newsExtension(host: HarnessTopicHost): ExtensionFactory {
	return (pi) => {
		pi.on("before_agent_start", async () => {
			keepActive(pi, REPORT_NEWS_TOOL);
			return undefined;
		});
		pi.registerTool({
			name: REPORT_NEWS_TOOL,
			label: "Tell the user what they must know",
			exposure: "model-only",
			description: "Put one line in this chat's \"While you were away\" list, for a user who comes back and reads nothing else. It informs only.",
			promptSnippet: "Mark one of the few things the user must know",
			promptGuidelines: [
				"Would the user be surprised or misled if they never heard it? Call report_news as soon as you know it. Most runs have none: never for merged or finished work, progress, a question (ask_user) or your own decision (report_decision).",
			],
			executionMode: "sequential",
			parameters: PARAMETERS as never,
			async execute(toolCallId: string, news: ReportedNews) {
				const reply = await host({ action: "news", toolCallId, news });
				if (!reply.ok) throw new Error(`${REPORT_NEWS_TOOL}: ${reply.error}`);
				return { content: [{ type: "text" as const, text: reply.text }], details: {} };
			},
		});
	};
}
