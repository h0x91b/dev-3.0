/**
 * dev3's own tools that make sense only after something happened: each is declared when that happens, not at the start
 * of every chat. pi sends a later tool as an addition to the conversation, so what was sent before stays the same bytes.
 * Only for a model that takes additions: on any other one each new tool would send the whole chat again, so there every
 * tool is declared from the start (decisions/2026/12/28/tools-arrive-at-their-event.md).
 * Their rules stand in their descriptions, never in the system prompt's rules, which would change with them.
 */
import { DISCUSSION_TOOL } from "../../shared/harness-discussions";
import { ruleTriggers } from "./rules-on-time";
import type { ExtensionFactory } from "./turn";

export const TOOLS_EXTENSION = "dev3-tools-on-time";

type Event = "question" | "discussion" | "tasks" | "cleanup" | "skill";
const LATE_TOOLS: ReadonlyMap<string, Event> = new Map([
	["withdraw_question", "question"],
	[DISCUSSION_TOOL, "discussion"],
	["offer_task_message", "tasks"], ["show_permission_requests", "tasks"],
	["context_edit", "cleanup"], ["context_fold", "cleanup"], ["context_read", "cleanup"],
	["skill_unload", "skill"], ["skill_status", "skill"],
]);
const AFTER_TOOL: Readonly<Record<string, Event>> = { ask_user: "question", context_list: "cleanup", skill_load: "skill", task_watch: "tasks" };

type Block = { type?: string; text?: unknown; name?: unknown; arguments?: unknown };
type Message = { role?: string; content?: unknown; toolsAdded?: readonly { name: string }[] };
type Entry = { type: string; content?: unknown; message?: Message };
type Compat = { supportsMidConvoSystemMessages?: boolean; supportsMidConvoToolChanges?: boolean; supportsAdditionalTools?: boolean };

/** Whether the model's API takes a new tool without its earlier text changing. */
export const takesToolsLater = (model: { compat?: unknown } | undefined): boolean => {
	const compat = model?.compat as Compat | undefined;
	return !!compat?.supportsMidConvoSystemMessages && !!(compat.supportsMidConvoToolChanges || compat.supportsAdditionalTools);
};

const textOf = (content: unknown): string => (typeof content === "string" ? content : Array.isArray(content) ? (content as Block[]).map((block) => (typeof block?.text === "string" ? block.text : "")).join("\n") : "");

/** An extension's button sends in the same envelope, and no agent stands behind it. */
const FROM_ANOTHER_AGENT = /<dev3-ai-message>(?!\n<from-extension>)/;

/** What a message to the agent makes possible: a thread to answer, another task's agent to deal with. */
function eventsOfText(text: string): Event[] {
	return [...(text.includes(DISCUSSION_TOOL) ? (["discussion"] as const) : []), ...(FROM_ANOTHER_AGENT.test(text) ? (["tasks"] as const) : [])];
}

function eventsOfCall(name: string, input: unknown, own: readonly string[]): Event[] {
	const after = AFTER_TOOL[name];
	return [...(after ? [after] : []), ...(ruleTriggers(name, input, own).some((each) => each.rule === "tasks" || each.rule === "message") ? (["tasks"] as const) : []), ...(name === "bash" && /\bdev3\b[^\n]*(--task\b|\bpeek\b)/.test(String((input as { command?: unknown } | undefined)?.command)) ? (["tasks"] as const) : [])];
}

/** The late tools a chat holds already, by its own history: also every one an earlier request declared, which stays. */
export function arrivedTools(branch: readonly unknown[], own: readonly string[]): Set<string> {
	const events = new Set<Event>();
	const arrived = new Set<string>();
	for (const { type, content, message } of branch as readonly Entry[]) {
		for (const { name } of message?.role === "system" ? (message.toolsAdded ?? []) : []) if (LATE_TOOLS.has(name)) arrived.add(name);
		if (type === "custom_message") for (const event of eventsOfText(textOf(content))) events.add(event);
		if (message?.role === "user") for (const event of eventsOfText(textOf(message.content))) events.add(event);
		if (message?.role === "assistant" && Array.isArray(message.content)) for (const block of message.content as Block[]) if (block?.type === "toolCall") for (const event of eventsOfCall(String(block.name), block.arguments, own)) events.add(event);
	}
	for (const [tool, event] of LATE_TOOLS) if (events.has(event)) arrived.add(tool);
	return arrived;
}

export interface ToolsOnTime {
	factory: ExtensionFactory;
	/** Before a turn's first request: `later` false declares all of them. */
	start(branch: readonly unknown[], later: boolean): void;
	/** A message on its way into the running turn: once pi has delivered it, the request that carries it is already made up. */
	hear(text: string): void;
}

/** `coordinator`: other tasks are its work, so it has the tools for them from the start. */
export function toolsOnTime(own: readonly string[], coordinator: boolean): ToolsOnTime {
	let api: Parameters<ExtensionFactory>[0] | null = null;
	let waiting = new Set<string>();
	const arrive = (events: readonly Event[]) => {
		const now = [...waiting].filter((tool) => events.includes(LATE_TOOLS.get(tool) as Event));
		if (!api || !now.length) return;
		for (const tool of now) waiting.delete(tool);
		api.setActiveTools([...api.getActiveTools(), ...now]);
	};
	return {
		factory: (pi) => {
			api = pi;
			pi.on("before_agent_start", (event) => arrive(eventsOfText(event.messageType === "user" ? event.prompt : textOf(event.message.content))));
			pi.on("tool_call", (event) => arrive(eventsOfCall(event.toolName, event.input, own)));
		},
		hear: (text) => arrive(eventsOfText(text)),
		start(branch, later) {
			if (!api) return;
			const arrived = arrivedTools(branch, own);
			const registered = new Set(api.getAllTools().map((tool) => tool.name));
			waiting = new Set(later ? [...LATE_TOOLS].filter(([tool, event]) => registered.has(tool) && !arrived.has(tool) && !(coordinator && event === "tasks")).map(([tool]) => tool) : []);
			const active = api.getActiveTools();
			const next = [...active.filter((name) => !waiting.has(name)), ...[...LATE_TOOLS.keys()].filter((name) => registered.has(name) && !waiting.has(name) && !active.includes(name))];
			if (next.length !== active.length || next.some((name) => !active.includes(name))) api.setActiveTools(next);
		},
	};
}
