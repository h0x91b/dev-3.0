/**
 * Keeps a chat's history readable for pi. One block of a wrong shape (`{ type: "text" }` with no text, from an
 * extension's tool) makes pi throw while it counts the context, on that turn and on every later one. So nothing of a
 * wrong shape goes in, and an opened chat that already holds some gets a note in its place, in memory only: its file
 * is never rewritten for it (decisions/2026/12/29/a-chat-survives-broken-history.md).
 */
import type { ExtensionFactory } from "./turn";

export const DAMAGED_NOTE = "[dev3: a part of this message was damaged and is left out.]";

type Fields = Record<string, unknown>;
type Role = "user" | "assistant" | "toolResult" | "system" | "custom";
interface Entry extends Fields {
	type?: string;
	id?: string;
	timestamp?: string;
	message?: unknown;
}

const isObject = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string";
const note = () => ({ type: "text", text: DAMAGED_NOTE });

/** Whether pi can read a block as part of a message of this role. An image that is read from its file on first use is not touched. */
function soundBlock(block: unknown, role: Role): boolean {
	if (!isObject(block)) return false;
	switch (block.type) {
		case "text":
			return isText(block.text);
		case "image":
			return role !== "assistant" && role !== "system" && isText(block.mimeType) && (!!Object.getOwnPropertyDescriptor(block, "data")?.get || isText(block.data));
		case "thinking":
			return role === "assistant" && isText(block.thinking);
		case "toolCall":
			return role === "assistant" && isText(block.id) && isText(block.name) && isObject(block.arguments);
		default:
			return false;
	}
}

function repairedBlock(block: unknown, role: Role): unknown {
	if (soundBlock(block, role)) return block;
	// A call its result can still be matched to stays a call: a result without one is refused by providers.
	if (role === "assistant" && isObject(block) && block.type === "toolCall" && isText(block.id)) {
		return { ...block, name: isText(block.name) ? block.name : "unknown", arguments: isObject(block.arguments) ? block.arguments : {} };
	}
	if (isObject(block) && block.type === "text" && (typeof block.text === "number" || typeof block.text === "boolean")) return { ...block, text: String(block.text) };
	return note();
}

/** The content as pi can read it; the very same value when nothing is wrong with it. */
export function soundContent(content: unknown, role: Role): unknown {
	if (isText(content)) return role === "assistant" || role === "toolResult" ? [{ type: "text", text: content }] : content;
	if (content === undefined || content === null) return [];
	if (!Array.isArray(content)) return [note()];
	return content.every((block) => soundBlock(block, role)) ? content : Array.from(content, (block) => repairedBlock(block, role));
}

const USAGE = ["input", "output", "cacheRead", "cacheWrite", "totalTokens"] as const;
const COST = ["input", "output", "cacheRead", "cacheWrite", "total"] as const;
const numbers = (value: unknown, keys: readonly string[]): boolean => isObject(value) && keys.every((key) => typeof value[key] === "number");
const filled = (value: unknown, keys: readonly string[]): Fields => ({ ...(isObject(value) ? value : {}), ...Object.fromEntries(keys.map((key) => [key, isObject(value) && typeof value[key] === "number" ? value[key] : 0])) });

/** The fields pi reads of a message of this role, filled in where they are missing or of another type. */
function soundFields(message: Fields, role: Role, at: number): Fields {
	const fixed: Fields = {};
	const content = soundContent(message.content, role);
	if (content !== message.content) fixed.content = content;
	if (typeof message.timestamp !== "number") fixed.timestamp = at;
	if (role === "assistant") {
		for (const key of ["api", "provider", "model"]) if (!isText(message[key])) fixed[key] = "unknown";
		if (!isText(message.stopReason)) fixed.stopReason = "stop";
		if (!numbers(message.usage, USAGE) || !numbers((message.usage as Fields).cost, COST)) fixed.usage = { ...filled(message.usage, USAGE), cost: filled((message.usage as Fields | undefined)?.cost, COST) };
	}
	if (role === "toolResult") {
		if (!isText(message.toolName)) fixed.toolName = "unknown";
		if (typeof message.isError !== "boolean") fixed.isError = false;
	}
	return fixed;
}

const CONTENT_ROLES: ReadonlySet<unknown> = new Set<Role>(["user", "assistant", "toolResult", "system", "custom"]);

/** The message as pi can read it, the same object when it already can; null when nothing of it can be kept. */
export function soundMessage(message: unknown, at = Date.now()): Fields | null {
	if (!isObject(message) || !isText(message.role)) return null;
	// pi's own kinds without `content`: a bash line, a summary.
	if (!CONTENT_ROLES.has(message.role)) return message;
	if (message.role === "toolResult" && !isText(message.toolCallId)) return null;
	const fixed = soundFields(message, message.role as Role, at);
	return Object.keys(fixed).length === 0 ? message : { ...message, ...fixed };
}

/** A stored entry as pi can read it; the same object when it already can. One with nothing to keep stays in the chain and out of the context. */
export function soundEntry<T extends Entry>(entry: T): T {
	if (entry.type === "message") {
		const message = soundMessage(entry.message, Date.parse(entry.timestamp ?? "") || 0);
		if (message && message === entry.message) return entry;
		if (message) return { ...entry, message };
		const { message: _message, ...rest } = entry;
		return { ...rest, type: "custom", customType: "dev3-damaged-message" } as unknown as T;
	}
	if (entry.type === "custom_message") {
		const content = soundContent(entry.content, "custom");
		return content === entry.content ? entry : { ...entry, content };
	}
	if (entry.type === "context_edit" && entry.replacement !== null) {
		if (!isObject(entry.replacement)) return { ...entry, replacement: { content: DAMAGED_NOTE } };
		// The role is its target's: only what no role can hold is replaced here.
		const { content } = entry.replacement;
		const kept = Array.isArray(content) ? (content.every((block) => soundBlock(block, "user") || soundBlock(block, "assistant")) ? content : content.map((block) => (soundBlock(block, "user") || soundBlock(block, "assistant") ? block : note()))) : isText(content) ? content : DAMAGED_NOTE;
		return kept === content ? entry : { ...entry, replacement: { ...entry.replacement, content: kept } };
	}
	if (entry.type === "compaction" && !isText(entry.summary)) return { ...entry, summary: DAMAGED_NOTE };
	return entry;
}

/** What a tool or an extension attached to a message, which only has to survive being written down. */
const ATTACHED = ["details", "structuredContent", "diagnostics"] as const;

/** Whether a value can be stored and handed on: no cycle, no BigInt, no function. */
function storable(value: unknown): boolean {
	try {
		JSON.stringify(value);
		structuredClone(value);
		return true;
	} catch {
		return false;
	}
}

function withoutUnstorable(holder: Fields): Fields {
	const bad = ATTACHED.filter((key) => holder[key] !== undefined && !storable(holder[key]));
	return bad.length === 0 ? holder : { ...holder, ...Object.fromEntries(bad.map((key) => [key, undefined])) };
}

/** pi's session manager as this module needs it: its append step is not public. */
interface Session {
	fileEntries: Entry[];
	byId: Map<string, Entry>;
	_appendEntry(entry: Entry): void;
}

/** Repairs an opened session in memory, and lets only sound entries into it from now on. */
export function keepHistorySound(manager: unknown): void {
	const session = manager as Session;
	if (!Array.isArray(session.fileEntries) || !(session.byId instanceof Map) || typeof session._appendEntry !== "function") throw new Error("This pi build cannot keep a chat's history sound");
	session.fileEntries.forEach((entry, index) => {
		const sound = soundEntry(entry);
		if (sound === entry) return;
		session.fileEntries[index] = sound;
		if (sound.id) session.byId.set(sound.id, sound);
	});
	const append = session._appendEntry;
	session._appendEntry = function (this: Session, entry) {
		const sound = soundEntry(entry);
		try {
			append.call(this, sound);
		} catch (error) {
			// A full disk is a disk's error, with a code. Without one it is the entry that cannot be written.
			if ((error as NodeJS.ErrnoException)?.code || (sound.type !== "message" && sound.type !== "custom_message")) throw error;
			const plain = sound.type === "message" ? { ...sound, message: withoutUnstorable(sound.message as Fields) } : withoutUnstorable(sound);
			append.call(this, plain as Entry);
		}
	};
}

/**
 * `last` goes after every extension that may change a result or a message: what they left is made sound before pi reads
 * it. A message one of them broke is put back as it was; `original` runs before them to know how that is.
 */
export function soundMessages(): { original: ExtensionFactory; last: ExtensionFactory } {
	let before: Fields | null = null;
	return {
		original: (pi) => {
			pi.on("message_end", (event) => {
				before = { ...(event.message as unknown as Fields) };
			});
		},
		last: (pi) => {
			pi.on("tool_result", (event) => {
				const content = soundContent(event.content, "toolResult");
				const { details } = event;
				const stored = details === undefined || storable(details);
				if (content === event.content && stored) return undefined;
				return { content: content as typeof event.content, ...(stored ? {} : { details: {} }) };
			});
			pi.on("message_end", (event) => {
				const message = event.message as unknown as Fields;
				if (soundMessage(message) === message) return undefined;
				const kept = soundMessage(before) ?? soundMessage(message);
				return kept ? { message: kept as unknown as typeof event.message } : undefined;
			});
		},
	};
}
