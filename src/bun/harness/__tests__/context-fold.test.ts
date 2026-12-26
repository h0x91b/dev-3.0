import { describe, expect, it } from "vitest";
import { pastedPiece, PROMPT_SEPARATOR } from "../../../shared/harness-conversation";
import { type ContextProjectedEntry, planContextEdits } from "../context-edit";
import { fencedSpans, foldedContent, userBlocks } from "../context-fold";

const log = Array.from({ length: 3_000 }, (_, index) => `line ${index + 1}: GET /api/thing 200 in ${index}ms`).join("\n");
const typed = "Here is the log. Find why the build fails, and do not touch package.json.";
const prompt = [typed, pastedPiece(log)].join(PROMPT_SEPARATOR);

const message = (id: string, role: string, content: unknown, extra: Record<string, unknown> = {}): ContextProjectedEntry => {
	const msg = { role, content, ...extra };
	return { sourceEntry: { id, type: "message", message: msg }, messages: [msg] };
};
const history = (content: unknown = prompt): ContextProjectedEntry[] => [
	message("u1", "user", content),
	message("a1", "assistant", [{ type: "toolCall", id: "c1", name: "context_list", arguments: {} }]),
	message("r1", "toolResult", [{ type: "text", text: "listed" }], { toolCallId: "c1", toolName: "context_list" }),
];
const drafts = (result: ReturnType<typeof planContextEdits>) => {
	if (result.refused.length) throw new Error(result.refused.join("\n"));
	return result.drafts;
};
const refusals = (result: ReturnType<typeof planContextEdits>) => result.refused;

describe("blocks in a user message", () => {
	it("never lets a fence the user left open swallow their words and the A2 paste after it (review 2711 W2)", () => {
		const open = "here is my config:\n```\nkey7 = 1\nnote: do NOT change key7";
		const text = [open, pastedPiece(log)].join(PROMPT_SEPARATOR);
		const spans = fencedSpans(text);
		expect(spans.map((span) => text.slice(span.start, span.end))).toEqual([pastedPiece(log)]);
		const [block] = userBlocks(text);
		const folded = foldedContent("u1", text, [{ kind: "block", target: "u1", block, summary: "s", freedTokens: 0 }]) as string;
		expect(folded.startsWith(`${open}${PROMPT_SEPARATOR}[Folded by the agent`)).toBe(true);
	});
});

describe("folding a block (request 1)", () => {
	it("keeps the typed text around a fence byte-identical on both sides", () => {
		const text = `before\n\n\`\`\`\n${log}\n\`\`\`\n\nafter, keep this rule`;
		const [block] = userBlocks(text);
		const out = foldedContent("u9", text, [{ kind: "block", target: "u9", block, summary: "s", freedTokens: 0 }]) as string;
		expect(out.startsWith("before\n\n[Folded by the agent")).toBe(true);
		expect(out.endsWith("[End of folded block]\n\nafter, keep this rule")).toBe(true);
	});

	it("refuses what it does not allow, and folds nothing", () => {
		expect(refusals(planContextEdits(history(), [], [{ id: "u1", action: "fold", text: "x" }]))).toEqual(["[u1]: a fold takes the id of a block in a user message, like <entry>/b1, from context_list"]);
		expect(refusals(planContextEdits(history(), [], [{ id: "u1/b7", action: "fold", text: "x" }]))).toEqual(["[u1/b7]: that message has no such block; take ids from a new context_list"]);
		expect(refusals(planContextEdits(history(), [], [{ id: "u1/b1", action: "fold" }]))).toEqual(["[u1/b1]: a fold needs a summary in text"]);
		expect(refusals(planContextEdits(history(), [], [{ id: "u1/b1", action: "fold", text: "y".repeat(2_001) }]))).toEqual(["[u1/b1]: the summary is 2001 characters, at most 2000: cut 1 and send it again"]);
		expect(refusals(planContextEdits(history(), [], [{ id: "u1/b1", action: "fold", text: "a" }, { id: "u1/b1", action: "fold", text: "b" }]))).toEqual(["[u1/b1]: it is folded twice in this call; the first summary stands"]);
		// An alias of a block's number is no id at all, so one call never folds one block twice (review 2711 W1).
		expect(refusals(planContextEdits(history(), [], [{ id: "u1/b01", action: "fold", text: "x" }]))).toEqual(["[u1/b01]: a fold takes the id of a block in a user message, like <entry>/b1, from context_list"]);
		expect(refusals(planContextEdits(history(), [], [{ id: "u1/b0", action: "fold", text: "x" }]))[0]).toMatch(/a fold takes the id of a block/);
		expect(refusals(planContextEdits(history(), [], [{ id: "u1", action: "drop" }]))[0]).toMatch(/a user message is never dropped or replaced/);
		const queued = drafts(planContextEdits(history(), [], [{ id: "u1/b1", action: "fold", text: "a" }]));
		expect(refusals(planContextEdits(history(), queued, [{ id: "u1/b1", action: "fold", text: "b" }]))).toEqual(["[u1/b1]: it is already folded: nothing is left to do"]);
	});
});

