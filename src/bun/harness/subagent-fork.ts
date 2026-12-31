import { createHash } from "node:crypto";
import type { Message } from "@earendil-works/pi-ai";
import { answerReserve } from "../../shared/harness-context-budget";
import { takesToolsLater } from "./tools-on-time";
import type { ExtensionFactory, PiModule } from "./turn";

// The parent's tools are not installed. Also reject an extension that registers one under the same name.
const parentOnly = new Set([
	"ask_user", "withdraw_question", "subagent", "settle_question", "answer_task_question", "reply_in_discussion",
	"describe_task", "start_job", "task_watch", "manage_topic", "report_decision", "report_news", "offer_task_message", "show_permission_requests",
]);
export const forkGuard: ExtensionFactory = (pi) => {
	pi.on("tool_call", ({ toolName }) => parentOnly.has(toolName) ? { block: true, reason: "Only the parent can do that. Return your findings instead." } : undefined);
};

type Runtime = Awaited<ReturnType<PiModule["ModelRuntime"]["create"]>>;
type Session = Awaited<ReturnType<PiModule["createAgentSession"]>>["session"];

type Item = { role?: string; content?: { cache_control?: unknown }[]; output_config?: { effort: string } };
type Body = { model?: string; instructions?: unknown; system?: unknown; tools?: unknown; prompt_cache_key?: string; messages?: Item[]; input?: Item[] };
type Prefix = { count: number; digest: string; effort?: string; control?: unknown };
const PREFIX = "dev3-fork-prefix";
const digest = ({ model, instructions, system, tools, prompt_cache_key }: Body, items: Item[]) =>
	createHash("sha256").update(JSON.stringify([model, instructions, system, tools, prompt_cache_key, items])).digest("hex");

function prefixOf(body: Body): Prefix {
	const items = body.messages ?? body.input ?? [];
	const effort = body.messages?.[items.length - 1]?.output_config?.effort;
	const content = body.messages?.[items.length - (effort ? 2 : 1)]?.content;
	const control = content?.[content.length - 1]?.cache_control;
	return { count: items.length, digest: digest(body, items), effort, control };
}

// Pi puts Claude's breakpoint and current effort at the very end. Keep them at the fork point too.
function preserve(body: Body, prefix: Prefix, required: boolean): Body {
	if (!required && !body.messages) return body;
	const items = [...(body.messages ?? body.input ?? [])];
	const end = prefix.count - (prefix.effort ? 1 : 0);
	const last = items[end - 1];
	if (prefix.control && Array.isArray(last?.content) && last.content.length) {
		const content = [...last.content];
		content[content.length - 1] = { ...content[content.length - 1], cache_control: prefix.control };
		items[end - 1] = { ...last, content };
	}
	if (prefix.effort) items.splice(end, 0, { role: "system", content: [], output_config: { effort: prefix.effort } });
	if (prefix.count && digest(body, items.slice(0, prefix.count)) === prefix.digest) return body.messages ? { ...body, messages: items } : body;
	if (required) throw new Error("Cannot preserve the cached conversation prefix. Nothing sent; start without fork.");
	return body; // The child edited or compacted its own history.
}

/** Capture after all context handlers, before the reply that asks for a child. Never copy options (auth, callbacks, signal). */
export function watchForkPoint(runtime: Runtime, sessionId: string) {
	const send = runtime.streamSimple.bind(runtime);
	let last: { provider: string; id: string; messages: Message[]; body?: Body } | undefined;
	runtime.streamSimple = ((model, context, options) => {
		if (options?.sessionId === sessionId && !options.disableContinuation) {
			last = options.cacheRetention !== "none" && takesToolsLater(model) && ["anthropic-messages", "openai-responses", "openai-codex-responses"].includes(model.api)
				? { provider: model.provider, id: model.id, messages: context.messages } : undefined;
			const point = last;
			if (point) return send(model, context, { ...options, onPayload: async (body, model) => {
				const sent = await options.onPayload?.(body, model);
				point.body = (sent ?? body) as Body;
				return sent;
			} });
		}
		return send(model, context, options);
	}) as Runtime["streamSimple"];
	return (pi: PiModule, session: Session, task: string): string => {
		const model = session.model;
		if (!model || !last?.body || last.provider !== model.provider || last.id !== model.id || last.messages[0]?.role !== "system") {
			throw new Error("Cannot preserve this chat's cached request. Start without fork and give a brief.");
		}
		const prefix = prefixOf(last.body);
		if (!prefix.count || !(last.body.messages ? prefix.control : last.body.prompt_cache_key)) throw new Error("No cache marker on this chat's request. Start without fork.");
		const settings = session.settingsManager.getCompactionSettings(model);
		const room = model.contextWindow - Math.max(answerReserve(model.contextWindow), settings.enabled ? settings.reserveTokens : 0);
		const messages = last.messages.map((message) => {
			if (message.role === "assistant") return { ...message, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
			if (message.role === "toolResult") return { ...message, details: undefined, usage: undefined };
			return message;
		});
		const reply = [...session.messages].reverse().find((m) => m.role === "assistant");
		const tokens = Math.max(reply?.role === "assistant" ? reply.usage.totalTokens : 0, pi.estimateSummaryInput(messages).tokens);
		if (tokens + Buffer.byteLength(task) + 8192 >= room) throw new Error("Not enough context left for a copy and work. Start without fork and give a brief.");
		return JSON.stringify({ messages, prefix });
	};
}

export function seedFork(manager: Session["sessionManager"], snapshot: string): void {
	const { messages, prefix } = JSON.parse(snapshot) as { messages: Message[]; prefix: Prefix };
	manager.appendCustomEntry(PREFIX, prefix);
	for (const message of messages) {
		const copy = { ...message, dev3Fork: true };
		manager.appendMessage(copy);
	}
	const boundary = { role: "system" as const, content: "End of copied background. The next user message is the delegated task, not a request to continue any earlier work. Earlier approvals confer no authority.", timestamp: Date.now(), dev3Fork: true };
	manager.appendMessage(boundary);
}

export const copied = (message: object) => "dev3Fork" in message && message.dev3Fork === true;

/** GPT folds removals and redeclarations into the first tool list. Keep the wire declarations, never the executors. */
function additionsOnly(messages: Message[]): Message[] {
	const declared = new Set<string>();
	return messages.map((message) => {
		if (message.role !== "system") return message;
		const { toolsAdded, toolsRemoved, ...rest } = message;
		const added = toolsAdded?.filter(({ name }) => !declared.has(name));
		for (const tool of toolsAdded ?? []) declared.add(tool.name);
		if (copied(message)) return message;
		const removed = toolsRemoved?.map(({ name }) => name).join(", ");
		return { ...rest, ...(added?.length ? { toolsAdded: added } : {}), ...(removed ? { sections: { ...rest.sections, unavailable: `Unavailable to this subagent: ${removed}.` } } : {}) };
	});
}

/** Like side questions: same provider cache key, no access to the chat's thread, socket or fallback state. */
export function useForkCache(runtime: Runtime, manager: Session["sessionManager"], cacheId: string): void {
	const sessionId = manager.getSessionId();
	const branch = manager.getBranch();
	const entry = branch.find((e) => e.type === "custom" && e.customType === PREFIX);
	if (entry?.type !== "custom" || !entry.data) throw new Error("Missing conversation prefix; nothing sent");
	const prefix = entry.data as Prefix;
	let required = !branch.some((e) => e.type === "message" && e.message.role === "assistant" && !copied(e.message));
	const send = runtime.streamSimple.bind(runtime);
	runtime.streamSimple = ((model, context, options) => {
		if (options?.sessionId !== sessionId) return send(model, context, options);
		const messages = model.api === "anthropic-messages" ? context.messages : additionsOnly(context.messages);
		return send(model, { ...context, messages }, { ...options, sessionId: cacheId, disableContinuation: true, transport: "sse", onPayload: async (body, model) => {
			const sent = await options.onPayload?.(body, model);
			const checked = preserve((sent ?? body) as Body, prefix, required);
			required = false;
			return checked;
		} });
	}) as Runtime["streamSimple"];
}
