/**
 * What a turn counts of dev3's own failures and of the text dev3 adds to the chat, and the reminder to vent inside a
 * failed call. Every count goes out as fixed words (`src/shared/failure-counts.ts`).
 */
import { type AddedText, isDev3Tool, isPiTool, OTHER_TOOL, type ToolFailure, toolKey, ventKindOf } from "../../shared/failure-counts";
import { countAddedText, countToolFailure } from "../failure-counts";
import { ventReminder } from "../vent-reminder";
import { APPROVAL_MESSAGE_TYPE, CALL_AGAIN_TEXT } from "./approvals";
import { RETRY_NOTE_TYPE } from "./continuation";
import { REMOVED_NOTE_TYPE } from "./discussion-erase";
import { IMAGES_LEFT_OUT_TYPE } from "./image-refusal";
import { LEVEL_NOTE_TYPE } from "./level-notes";
import { QUESTION_NOTE_TYPE } from "./question-note";
import { SKILL_RESTORE_TYPE } from "./skill-lifecycle";
import { SUBAGENT_KIND_LIST_MESSAGE_TYPE } from "./subagent-kind-list";
import { sectionChanges } from "./system-changes";
import { NOTES_SECTION, PROFILE_SECTION, PROGRESS_SECTION } from "./system-cut";
import { WATCH_DIGEST_TYPE } from "./task-watch-tool";
import { USER_ABORTED_DETAIL } from "./tool-abort";
import { NOT_LOADED_REASON, TOOLS_GONE_TYPE } from "./tool-discovery";
import type { ExtensionFactory } from "./turn";
import { RESPONSE_STYLE_MESSAGE_TYPE } from "../../shared/harness-response-style";

interface ToolOutcome {
	isError?: boolean;
	content?: unknown;
	details?: unknown;
}

const textOf = (content: unknown): string =>
	typeof content === "string" ? content : Array.isArray(content) ? content.map((block: { type?: string; text?: string }) => (block?.type === "text" ? (block.text ?? "") : "")).join("\n") : "";

/** Words of a call the user, or the turn's own end, stopped. */
const USERS_CHOICE = /^Not run:|^The turn was|\bthe turn ended$|\baborted$|\bthe user('s)? (declined|cancelled|stopped|hid|turned|switched|removed|closed|dismissed|picked|did not ask|interrupted)\b/i;

/** Which failure of dev3's a call's result is; null for a success, the user's own choice, or the agent's own command. */
export function toolFailure(tool: string, { isError, content, details }: ToolOutcome): ToolFailure | null {
	const told = (details ?? {}) as { refused?: unknown; drafts?: unknown; [USER_ABORTED_DETAIL]?: unknown };
	if (!isError) {
		// The context tools say no in an ordinary result.
		if (told.refused === true) return "refused";
		if (!Array.isArray(told.refused) || told.refused.length === 0) return null;
		return Array.isArray(told.drafts) ? "partly-refused" : "refused";
	}
	const text = textOf(content);
	if (text === CALL_AGAIN_TEXT || text === NOT_LOADED_REASON) return "not-run";
	if (told[USER_ABORTED_DETAIL] || USERS_CHOICE.test(text)) return null;
	if (text.startsWith("Validation failed for tool")) return "invalid-arguments";
	if (text.includes("dev3 did not answer in time")) return "no-answer";
	if (isPiTool(tool)) return text.includes("dev3 lost this command") ? "lost" : /Command timed out after \d+/.test(text) ? "timed-out" : null;
	return isDev3Tool(tool) ? "refused" : "failed";
}

export function countToolOutcome(tool: string, outcome: ToolOutcome): void {
	const failure = toolFailure(tool, outcome);
	if (failure) countToolFailure(tool, failure);
}

const REMINDED: ReadonlySet<ToolFailure> = new Set(["refused", "no-answer", "lost"]);

/** Adds the reminder to a failed call of dev3's own. `silent`: this chat cannot vent, or would ask the user first. */
export function ventReminderExtension(chat: string, silent: () => boolean): ExtensionFactory {
	return (pi) => {
		pi.on("tool_result", (event) => {
			const failure = toolFailure(event.toolName, event);
			const kind = failure && REMINDED.has(failure) ? ventKindOf(toolKey(event.toolName, failure)) : null;
			if (!kind || kind.startsWith(OTHER_TOOL) || silent()) return undefined;
			const text = ventReminder(kind, isDev3Tool(event.toolName) ? [event.toolName] : [], chat);
			if (!text) return undefined;
			countAddedText("vent-reminder", text.length, false);
			return { content: [...event.content, { type: "text" as const, text }] };
		});
	};
}

const NOTES: Readonly<Record<string, AddedText>> = {
	[RESPONSE_STYLE_MESSAGE_TYPE]: "response-style",
	[LEVEL_NOTE_TYPE]: "level-note",
	[QUESTION_NOTE_TYPE]: "question-note",
	[SUBAGENT_KIND_LIST_MESSAGE_TYPE]: "subagent-kinds",
	[WATCH_DIGEST_TYPE]: "watch-digest",
	[SKILL_RESTORE_TYPE]: "skills",
	[TOOLS_GONE_TYPE]: "tools-gone",
	[APPROVAL_MESSAGE_TYPE]: "approval",
	[IMAGES_LEFT_OUT_TYPE]: "images-left-out",
	[RETRY_NOTE_TYPE]: "go-on",
	"dev3-crash-continuation": "go-on",
	"dev3-handoff": "handoff",
	[REMOVED_NOTE_TYPE]: "discussion-removed",
};

const SECTIONS: Readonly<Record<string, AddedText>> = {
	addendum: "section-addendum", rules: "section-rules", tools: "section-tools", skills: "section-skills", project_context: "section-project-context",
	[PROGRESS_SECTION]: "section-progress", [PROFILE_SECTION]: "section-profile", [NOTES_SECTION]: "section-notes",
};

interface ChatMessage {
	role?: string;
	customType?: string;
	content?: unknown;
	sections?: Record<string, string | null>;
}
interface ChatEntry {
	type: string;
	message?: ChatMessage;
	customType?: string;
	content?: unknown;
}

/** dev3's own texts in a message; `id` tells sections of one kind apart, and what the one before is compared by. */
function addedTexts(message: ChatMessage): { id: string; kind: AddedText; text: string }[] {
	if (message.role === "custom") {
		const kind = NOTES[message.customType ?? ""];
		return kind ? [{ id: kind, kind, text: textOf(message.content) }] : [];
	}
	if (message.role === "system") {
		return Object.entries(message.sections ?? {}).flatMap(([id, text]) => (text ? [{ id, kind: SECTIONS[id] ?? "section-other", text }] : []));
	}
	if (message.role !== "user") return [];
	const text = textOf(message.content);
	const kind = text.includes("<dev3-ai-message>") ? "peer-message" : text.startsWith("[dev3] ") ? "notice" : null;
	return kind ? [{ id: kind, kind, text }] : [];
}

/** Counts the text dev3 adds to one chat, against the last of its kind since the last compaction. */
export class AddedTextCounts {
	private last: Map<string, string> | null = null;

	constructor(private readonly branch: () => readonly unknown[]) {}

	/** A finished message, before pi stores it. */
	message(message: ChatMessage): void {
		for (const { id, kind, text } of addedTexts(message)) {
			const last = (this.last ??= this.stored());
			const before = last.get(id);
			last.set(id, text);
			// A changed section goes out as its changed parts (`system-changes.ts`).
			const sent = message.role === "system" && before !== undefined ? (sectionChanges(id, before, text) ?? text) : text;
			countAddedText(kind, sent.length, before === text);
		}
	}

	private stored(): Map<string, string> {
		const entries = this.branch() as readonly ChatEntry[];
		const from = entries.reduce((at, entry, index) => (entry.type === "compaction" ? index + 1 : at), 0);
		return new Map(entries.slice(from).flatMap((entry) => addedTexts(entry.type === "custom_message" ? { ...entry, role: "custom" } : (entry.message ?? {}))).map(({ id, text }) => [id, text]));
	}
}
