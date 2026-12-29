import { readFile } from "node:fs/promises";
import type { HarnessBlock, HarnessConversation, HarnessTranscriptMessage } from "../../shared/harness-conversation";
import { hasUserWords } from "../../shared/harness-user-words";
import type { HarnessHistoryPage, HarnessUserMessagePlace, HistoryAnchor } from "../../shared/harness-history";

/**
 * The dev3 conversation `dev3 extension dev` shows: canned messages, no agent and no model behind them. It is what
 * tool cards, reply blocks and panels are drawn into; `--conversation <file>` replaces it with the author's own.
 */
const SESSION_ID = "extension-dev";

const PATCH = "--- a/src/total.ts\n+++ b/src/total.ts\n@@ -1,3 +1,3 @@\n export function total(rows) {\n-\treturn rows.length;\n+\treturn rows.reduce((sum, row) => sum + row.amount, 0);\n }";

const DEFAULT_MESSAGES: readonly unknown[] = [
	{ role: "user", text: "Fix the total, then show me the numbers per month." },
	{
		role: "assistant",
		blocks: [
			{ kind: "thinking", text: "The total counts rows instead of adding their amounts." },
			{ kind: "text", text: "I will run the tests first." },
			{ kind: "tool", id: "call-1", name: "bash", args: { command: "bun test total" }, result: { text: "3 passed\n1 failed\nExpected 60, received 3", isError: true } },
			{ kind: "tool", id: "call-2", name: "read", args: { path: "src/total.ts" }, result: { text: "export function total(rows) {\n\treturn rows.length;\n}", isError: false } },
			{ kind: "tool", id: "call-3", name: "edit", args: { path: "src/total.ts" }, result: { text: "Edited src/total.ts", isError: false, patch: PATCH } },
			{ kind: "tool", id: "call-4", name: "bash", args: { command: "bun test total" }, result: { text: "4 passed\n0 failed", isError: false } },
			{ kind: "tool", id: "call-5", name: "bash", args: { command: "sleep 600" } },
		],
	},
	{ role: "user", text: "And the numbers?" },
	{
		role: "assistant",
		blocks: [
			{
				kind: "text",
				text: 'The tests pass. Per month:\n\n```csv\nmonth,amount\nJanuary,10\nFebruary,20\nMarch,30\n```\n\n```json\n{ "total": 60 }\n```\n\n```mermaid\ngraph LR\n  rows --> total\n```\n\n```ts\nconst sum = total(rows);\n```',
			},
		],
	},
];

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function toBlock(raw: unknown, where: string): HarnessBlock {
	if (!isRecord(raw)) throw new Error(`${where} is not an object`);
	if ((raw.kind === "text" || raw.kind === "thinking") && typeof raw.text === "string") return { kind: raw.kind, text: raw.text };
	if (raw.kind !== "tool" || typeof raw.name !== "string") throw new Error(`${where} needs { kind: "text" | "thinking", text } or { kind: "tool", name, args, result? }`);
	const { result } = raw;
	if (result !== undefined && (!isRecord(result) || typeof result.text !== "string")) throw new Error(`${where}.result needs { text, isError }`);
	return {
		kind: "tool",
		id: typeof raw.id === "string" ? raw.id : where,
		name: raw.name,
		args: isRecord(raw.args) ? raw.args : {},
		...(isRecord(result) ? { result: { text: result.text as string, isError: result.isError === true, ...(typeof result.patch === "string" ? { patch: result.patch } : {}) } } : {}),
	};
}

/** The messages in the shape `dev3 extension types` calls `ConversationMessage`; `id` and `at` may be left out. */
export function parseDevConversation(raw: unknown): HarnessTranscriptMessage[] {
	if (!Array.isArray(raw) || raw.length === 0) throw new Error("the conversation must be a JSON list of messages");
	return raw.map((message: unknown, index): HarnessTranscriptMessage => {
		const where = `message ${index + 1}`;
		if (!isRecord(message)) throw new Error(`${where} is not an object`);
		const base = {
			id: typeof message.id === "string" ? message.id : `message-${index + 1}`,
			at: typeof message.at === "string" ? message.at : new Date(Date.UTC(2026, 0, 1, 10, index)).toISOString(),
		};
		if (message.role === "user" && typeof message.text === "string") return { ...base, role: "user", text: message.text };
		if (message.role === "assistant" && Array.isArray(message.blocks)) {
			return { ...base, role: "assistant", blocks: message.blocks.map((block, at) => toBlock(block, `${where}, block ${at + 1}`)) };
		}
		throw new Error(`${where} needs { role: "user", text } or { role: "assistant", blocks }`);
	});
}

/** What the author's own buttons sent since the host started; nobody answers them. */
const pressed: HarnessTranscriptMessage[] = [];

/** `reply()` on the sample conversation: the message shows as it would in a chat, with no agent behind it. */
export function devButtonReply(extension: { id: string; name: string }, text: string): void {
	const from = { kind: "extension" as const, id: extension.id, label: extension.name };
	pressed.push({ id: `button-${pressed.length + 1}`, at: new Date().toISOString(), role: "user", text, parts: [{ kind: "agent-message", from, body: text }] });
}

const readMessages = async (file: string | null): Promise<HarnessTranscriptMessage[]> => [...(await writtenMessages(file)), ...pressed];

/** Read again every time, so an edited file shows up with a page reload. */
async function writtenMessages(file: string | null): Promise<HarnessTranscriptMessage[]> {
	let raw: unknown = DEFAULT_MESSAGES;
	if (file) {
		try {
			raw = JSON.parse(await readFile(file, "utf8"));
		} catch (error) {
			throw new Error(`${file} could not be read as JSON: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	return parseDevConversation(raw);
}

/** The chat keeps a window of a long conversation and asks for the rest as the reader scrolls. */
export async function devHistoryPage(file: string | null, { anchor, limit }: { anchor: HistoryAnchor; limit: number }): Promise<HarnessHistoryPage> {
	const messages = await readMessages(file);
	const id = "before" in anchor ? anchor.before : "after" in anchor ? anchor.after : "at" in anchor ? messages[Math.min(anchor.at, messages.length - 1)]?.id : anchor.around;
	const at = messages.findIndex((message) => message.id === id);
	if (at < 0) return { status: "gone" };
	const start = "before" in anchor ? Math.max(0, at - limit) : "after" in anchor ? at + 1 : Math.max(0, at - Math.floor(limit / 2));
	const end = "before" in anchor ? at : Math.min(messages.length, start + limit);
	return { status: "ok", messages: messages.slice(start, end), hasOlder: start > 0, hasNewer: end < messages.length, older: start, newer: messages.length - end, runs: { starts: {}, stats: {} }, ...("around" in anchor || "at" in anchor ? { target: id } : {}) };
}

export async function devUserMessage(file: string | null, { anchor }: { anchor: { before: string } | { after: string } }): Promise<HarnessUserMessagePlace> {
	const messages = await readMessages(file);
	const at = messages.findIndex((message) => message.id === ("before" in anchor ? anchor.before : anchor.after));
	if (at < 0) return { status: "gone" };
	const side = "before" in anchor ? messages.slice(0, at).reverse() : messages.slice(at + 1);
	const written = side.filter((message) => message.role === "user" && hasUserWords(message));
	return { status: "ok", target: written[0]?.id ?? null, more: written.length > 1 };
}

export async function devConversation(file: string | null): Promise<HarnessConversation> {
	return {
		sessionId: SESSION_ID,
		messages: await readMessages(file),
		truncated: false,
		runningRunId: null,
		runningMessage: null,
		runStarts: {},
		runStats: {},
		interrupted: false,
		newerVersion: false,
		queued: 0,
		queue: { items: [], together: true, held: false, waitsFor: null },
		questions: { open: [], settled: [] },
		approval: null,
		extensionFailure: null,
		unsentTurn: null,
		composer: { account: null, choice: null },
	};
}
