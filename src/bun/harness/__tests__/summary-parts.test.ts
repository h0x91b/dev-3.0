import { describe, expect, it } from "vitest";
import { fitCut, parts } from "../summary-parts";
import type { PiModule } from "../turn";

interface Msg { role: string; content: string; stopReason?: string }
const text = (message: { content: unknown }) => (typeof message.content === "string" ? message.content : (message.content as { text: string }[]).map((block) => block.text).join(""));
/** The parts of pi these functions use, over plain text messages. */
const pi = {
	convertToLlm: (messages: Msg[]) => messages,
	serializeConversation: (messages: Msg[]) => messages.map((message) => `[${message.role === "assistant" ? "Assistant" : "User"}]: ${text(message)}`).join("\n\n"),
	estimateTokens: (message: Msg) => Math.ceil(text(message).length / 4),
	buildSessionProjection: (branch: unknown[]) => ({ entries: branch }),
} as unknown as PiModule;

const entry = (id: string, role: string, content: string, stopReason = "stop") => ({ sourceEntry: { id, type: "message" }, messages: [{ role, content, ...(role === "assistant" ? { stopReason } : {}) }] });
const preparation = (firstKeptEntryId: string, messages: Msg[] = []) => ({ firstKeptEntryId, messagesToSummarize: messages, turnPrefixMessages: [], isSplitTurn: false }) as never;
const cut = (branch: unknown[], from: string, window: number, keepUnanswered = true) => fitCut(pi, preparation(from), branch as never, window, keepUnanswered);

describe("fitCut", () => {
	const branch = [entry("u1", "user", "a"), entry("a1", "assistant", "b"), entry("u2", "user", "c"), entry("a2", "assistant", "", "error")];

	it("keeps the user message nobody answered yet, where pi would summarize it", () => {
		const moved = cut(branch, "a2", 600_000);
		expect(moved?.firstKeptEntryId).toBe("u2");
		expect(moved?.messagesToSummarize.map((message) => (message as Msg).content)).toEqual(["a", "b"]);
		// A model the chat switched to keeps pi's own cut.
		expect(cut(branch, "a2", 272_000, false)?.firstKeptEntryId).toBe("a2");
	});
});

describe("parts", () => {
	it("loses no text and no order, and keeps each part within the limit", () => {
		const messages = [{ role: "user", content: "a".repeat(5_000) }, { role: "assistant", content: "b".repeat(20_000) }, { role: "user", content: "c".repeat(300) }];
		const split = parts(pi, messages as never, 2_000) as unknown as Msg[][];
		expect(split.flat().map(text).join("")).toBe(messages.map((message) => message.content).join(""));
		expect(split.length).toBeGreaterThan(3);
		for (const part of split) expect(pi.serializeConversation(part as never).length / 3.5).toBeLessThanOrEqual(2_000);
	});
});

