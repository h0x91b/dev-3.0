import { describe, expect, it } from "vitest";
import { pastedPiece, PROMPT_SEPARATOR } from "../../../shared/harness-conversation";
import { type ContextDraft, contextExtension, type ContextProjectedEntry, formatContextList, listContext, planContextEdits, readFolded } from "../context-edit";
import { type BlockFoldRecord, fencedSpans, FOLD_ENTRY_TYPE, foldedContent, readBlock, userBlocks } from "../context-fold";
import { isGatedTool } from "../approvals";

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
/** The entries once the drafts are committed, as pi would project them. */
function committed(entries: ContextProjectedEntry[], drafts: ContextDraft[]): ContextProjectedEntry[] {
	const out = entries.map((entry) => ({ ...entry }));
	drafts.forEach((draft, index) => {
		if (draft.type === "context_edit") {
			const at = out.findIndex((entry) => entry.sourceEntry.id === draft.targetId);
			const msg = out[at].sourceEntry.message;
			out[at] = { ...out[at], messages: draft.replacement === null ? [] : [{ ...msg, content: draft.replacement.content }] };
			out.push({ sourceEntry: { id: `e${index}`, type: "context_edit", targetId: draft.targetId, replacement: draft.replacement }, messages: [] });
		} else out.push({ sourceEntry: { id: `f${index}`, type: "custom", customType: draft.customType, data: draft.data }, messages: [] });
	});
	return out;
}
const drafts = (result: ReturnType<typeof planContextEdits>) => {
	if ("refused" in result) throw new Error(result.refused.join("\n"));
	return result.drafts;
};
const refusals = (result: ReturnType<typeof planContextEdits>) => ("refused" in result ? result.refused : []);

describe("blocks in a user message", () => {
	it("finds closed fences by exact offsets, with A2's paste header, and ignores an unclosed one", () => {
		const [span] = fencedSpans(prompt);
		expect(prompt.slice(span.start, span.end)).toBe(pastedPiece(log));
		expect(prompt.slice(span.bodyStart, span.bodyEnd)).toBe(log);
		expect(fencedSpans("a\n```js\nx\n```\nb")).toEqual([{ start: 2, end: 13, bodyStart: 8, bodyEnd: 9 }]);
		expect(fencedSpans("a\n```\nnever closed")).toEqual([]);
		// A longer fence is closed only by one at least as long; a tilde fence never by backticks.
		expect(fencedSpans("````\n```\n````").map((s) => [s.bodyStart, s.bodyEnd])).toEqual([[5, 8]]);
		expect(fencedSpans("~~~\n```\n~~~")).toHaveLength(1);
	});

	it("never lets a fence the user left open swallow their words and the A2 paste after it (review 2711 W2)", () => {
		const open = "here is my config:\n```\nkey7 = 1\nnote: do NOT change key7";
		const text = [open, pastedPiece(log)].join(PROMPT_SEPARATOR);
		const spans = fencedSpans(text);
		expect(spans.map((span) => text.slice(span.start, span.end))).toEqual([pastedPiece(log)]);
		const [block] = userBlocks(text);
		const folded = foldedContent("u1", text, [{ kind: "block", target: "u1", block, summary: "s", freedTokens: 0 }]) as string;
		expect(folded.startsWith(`${open}${PROMPT_SEPARATOR}[Folded by the agent`)).toBe(true);
	});

	it("takes a paste header only where a piece starts, so a quoted one inside a fence still closes it (review 2711 N-a)", () => {
		const quoted = "```\nlog says:\nPasted text (2 lines):\n```\nmy words after";
		expect(fencedSpans(quoted).map((span) => quoted.slice(span.start, span.end))).toEqual(["```\nlog says:\nPasted text (2 lines):\n```"]);
	});

	it("numbers fences and images in order of appearance", () => {
		const blocks = userBlocks([{ type: "text", text: prompt }, { type: "image", data: "AAAA", mimeType: "image/png" }]);
		expect(blocks.map((block) => [block.n, block.kind, block.part])).toEqual([
			[1, "fenced", 0],
			[2, "image", 1],
		]);
		expect(blocks[0]).toMatchObject({ lines: 3_000, chars: log.length });
	});
});

describe("folding a block (request 1)", () => {
	it("lists a large block, never a small one, and never the whole user message", () => {
		const list = listContext([...history(), message("u2", "user", "tiny\n```\nsmall\n```")], []);
		expect(list.items.map((item) => [item.id, item.kind])).toEqual([["u1/b1", "block in a user message"]]);
		expect(list.items[0].preview).toMatch(/^a block of 3,000 lines/);
		expect(formatContextList(list)).toContain("context_read reads it back");
	});

	it("splices the marker in place of the block and keeps every other character of the message", () => {
		const result = drafts(planContextEdits(history(), [], [{ id: "u1/b1", action: "fold", text: "access log, all 200s; nothing failing" }]));
		expect(result.map((draft) => draft.type)).toEqual(["context_edit", "custom"]);
		const content = (result[0] as Extract<ContextDraft, { type: "context_edit" }>).replacement?.content as string;
		expect(content.startsWith(`${typed}${PROMPT_SEPARATOR}[Folded by the agent, not the user's words: a block of 3,000 lines`)).toBe(true);
		expect(content).toContain('context_read id="u1/b1" reads the original by lines');
		expect(content.endsWith("Summary: access log, all 200s; nothing failing\n[End of folded block]")).toBe(true);
		expect(content).not.toContain("line 1:");
		expect(result[1]).toMatchObject({ customType: FOLD_ENTRY_TYPE, data: { kind: "block", target: "u1", summary: "access log, all 200s; nothing failing" } });
	});

	it("keeps the typed text around a fence byte-identical on both sides", () => {
		const text = `before\n\n\`\`\`\n${log}\n\`\`\`\n\nafter, keep this rule`;
		const [block] = userBlocks(text);
		const out = foldedContent("u9", text, [{ kind: "block", target: "u9", block, summary: "s", freedTokens: 0 }]) as string;
		expect(out.startsWith("before\n\n[Folded by the agent")).toBe(true);
		expect(out.endsWith("[End of folded block]\n\nafter, keep this rule")).toBe(true);
	});

	it("rebuilds a second fold of the same message from the original, so the first survives", () => {
		const two = `${prompt}${PROMPT_SEPARATOR}${pastedPiece(log.replaceAll("GET", "PUT"))}`;
		const first = drafts(planContextEdits(history(two), [], [{ id: "u1/b1", action: "fold", text: "the GET log" }]));
		const second = drafts(planContextEdits(committed(history(two), first), [], [{ id: "u1/b2", action: "fold", text: "the PUT log" }]));
		const content = (second[0] as Extract<ContextDraft, { type: "context_edit" }>).replacement?.content as string;
		expect(content).toContain("Summary: the GET log");
		expect(content).toContain("Summary: the PUT log");
		expect(content.startsWith(typed)).toBe(true);
		// And a folded block is listed no more.
		expect(listContext(committed(history(two), [...first, ...second]), []).items.map((item) => item.id)).toEqual([]);
	});

	it("lets a second call in the same run fold the same message again, replacing the queued edit, counted once (review 2711 N1)", async () => {
		const two = `${prompt}${PROMPT_SEPARATOR}${pastedPiece(log.replaceAll("GET", "PUT"))}`;
		const tools = new Map<string, { execute: (...args: unknown[]) => Promise<{ content: { text: string }[] }> }>();
		const handlers = new Map<string, () => unknown>();
		contextExtension()({ on: (event: string, fn: () => unknown) => handlers.set(event, fn), registerTool: (tool: { name: string }) => tools.set(tool.name, tool as never) } as never);
		const ctx = { sessionManager: { buildSessionProjection: () => ({ entries: history(two) }) } };
		const edit = (id: string, text: string) => tools.get("context_edit")!.execute("c", { edits: [{ id, action: "fold", text }] }, undefined, undefined, ctx);
		expect((await edit("u1/b1", "the GET log")).content[0].text).toMatch(/^Queued 1 edit /);
		expect((await edit("u1/b2", "the PUT log")).content[0].text).toMatch(/^Queued 1 edit /);
		const { entries } = handlers.get("turn_end")!() as { entries: ContextDraft[] };
		expect(entries.map((draft) => draft.type)).toEqual(["custom", "context_edit", "custom"]);
		const content = (entries[1] as Extract<ContextDraft, { type: "context_edit" }>).replacement?.content as string;
		expect(content).toContain("Summary: the GET log");
		expect(content).toContain("Summary: the PUT log");
	});

	it("folds an image into text, the message's other blocks untouched", () => {
		const content = [{ type: "text", text: typed }, { type: "image", data: "A".repeat(100), mimeType: "image/png" }];
		const result = drafts(planContextEdits(history(content), [], [{ id: "u1/b1", action: "fold", text: "a screenshot of the failing CI page" }]));
		const folded = (result[0] as Extract<ContextDraft, { type: "context_edit" }>).replacement?.content;
		expect(folded).toEqual([{ type: "text", text: typed }, { type: "text", text: expect.stringContaining('[Folded by the agent, not the user\'s words: an image (image/png). context_read id="u1/b1" shows it again.]') }]);
	});

	it("refuses what it does not allow, and folds nothing", () => {
		expect(refusals(planContextEdits(history(), [], [{ id: "u1", action: "fold", text: "x" }]))).toEqual(["[u1]: a fold takes the id of a block in a user message, like <entry>/b1, from context_list"]);
		expect(refusals(planContextEdits(history(), [], [{ id: "u1/b7", action: "fold", text: "x" }]))).toEqual(["[u1/b7]: that message has no such block"]);
		expect(refusals(planContextEdits(history(), [], [{ id: "u1/b1", action: "fold" }]))).toEqual(["[u1/b1]: a fold needs a summary in text"]);
		expect(refusals(planContextEdits(history(), [], [{ id: "u1/b1", action: "fold", text: "y".repeat(2_001) }]))).toEqual(["[u1/b1]: a fold's summary is at most 2000 characters"]);
		expect(refusals(planContextEdits(history(), [], [{ id: "u1/b1", action: "fold", text: "a" }, { id: "u1/b1", action: "fold", text: "b" }]))).toEqual(["[u1/b1]: it is folded twice in this call"]);
		// An alias of a block's number is no id at all, so one call never folds one block twice (review 2711 W1).
		expect(refusals(planContextEdits(history(), [], [{ id: "u1/b01", action: "fold", text: "x" }]))).toEqual(["[u1/b01]: a fold takes the id of a block in a user message, like <entry>/b1, from context_list"]);
		expect(refusals(planContextEdits(history(), [], [{ id: "u1/b0", action: "fold", text: "x" }]))[0]).toMatch(/a fold takes the id of a block/);
		expect(refusals(planContextEdits(history(), [], [{ id: "u1", action: "drop" }]))[0]).toMatch(/a user message is never dropped or replaced/);
		const queued = drafts(planContextEdits(history(), [], [{ id: "u1/b1", action: "fold", text: "a" }]));
		expect(refusals(planContextEdits(history(), queued, [{ id: "u1/b1", action: "fold", text: "b" }]))).toEqual(["[u1/b1]: it is already folded"]);
	});

	it("is ungated, like the other context tools", () => {
		expect(isGatedTool("context_read", "<inline:dev3-context>")).toBe(false);
		expect(isGatedTool("context_read", "/some/extension.ts")).toBe(true);
	});
});

describe("context_read", () => {
	const folded = () => {
		const result = drafts(planContextEdits(history(), [], [{ id: "u1/b1", action: "fold", text: "the log" }]));
		return committed(history(), result);
	};

	it("says so when compaction took the folded message, not that it no longer matches (review 2711 N3)", () => {
		const compacted = folded().filter((entry) => entry.sourceEntry.id !== "u1");
		expect(readFolded(compacted, [], "u1/b1")).toEqual({ kind: "refused", text: "[u1/b1]: its message was compacted away, so the original is no longer in your context's reach." });
	});

	it("reads the original by line ranges, and says where to go on", () => {
		const read = readFolded(folded(), [], "u1/b1", 1_000, 50);
		expect(read.kind).toBe("text");
		const text = read.kind === "text" ? read.text : "";
		const lines = text.split("\n");
		expect(lines[0]).toBe("Lines 1000-1049 of 3000:");
		expect(lines[1]).toBe("line 1000: GET /api/thing 200 in 999ms");
		expect(lines[50]).toBe("line 1049: GET /api/thing 200 in 1048ms");
		expect(lines[51]).toBe("[Next: offset=1050]");
		const last = readFolded(folded(), [], "u1/b1", 2_990, 50);
		expect(last.kind === "text" && last.text.endsWith("line 3000: GET /api/thing 200 in 2999ms\n[End of block]")).toBe(true);
	});

	it("reads a fold queued in this run, before it is committed", () => {
		const queued = drafts(planContextEdits(history(), [], [{ id: "u1/b1", action: "fold", text: "the log" }]));
		expect(readFolded(history(), queued, "u1/b1", 1, 1)).toEqual({ kind: "text", text: "Lines 1-1 of 3000:\nline 1: GET /api/thing 200 in 0ms\n[Next: offset=2]" });
	});

	it("reads only a folded block, refuses past the end, and refuses an original that no longer matches its record", () => {
		expect(readFolded(history(), [], "u1/b1").kind).toBe("refused");
		expect(readFolded(folded(), [], "u1/b1", 5_000)).toEqual({ kind: "refused", text: "The block has 3000 lines; offset 5000 is past its end." });
		const [block] = userBlocks(prompt);
		const tampered: BlockFoldRecord["block"] = { ...block, sha256: "0".repeat(64) };
		expect(readBlock(prompt, tampered).kind).toBe("refused");
	});

	it("caps a read by characters, and clips a single huge line", () => {
		const wide = `\`\`\`\n${"z".repeat(50_000)}\n\`\`\``;
		const [block] = userBlocks(wide);
		const read = readBlock(wide, block);
		expect(read.kind === "text" && read.text.startsWith("Lines 1-1 of 1 (line 1 clipped to 40000 chars):")).toBe(true);
	});
});
