import { describe, expect, it } from "vitest";
import { type ContextDraft, type ContextEditDraft, contextExtension, type ContextProjectedEntry, formatContextList, listContext, planContextEdits } from "../context-edit";
import { isGatedTool } from "../approvals";
import { TOKEN_SAMPLES, type TokenSample } from "./fixtures/token-samples";
import type { LastRequest } from "../context-projection";
import { type CountedMessage, countModel, countRequest, messageParts, sumOf } from "../context-tokens";

const big = "x".repeat(4_000);
const message = (id: string, role: string, content: unknown, extra: Record<string, unknown> = {}): ContextProjectedEntry => {
	const msg = { role, content, ...extra };
	return { sourceEntry: { id, type: "message", message: msg }, messages: [msg] };
};
const call = (id: string, name: string) => ({ type: "toolCall", id, name, arguments: { command: "cat log" } });

/** Two user turns: an earlier exchange with a large bash output, then the current turn. */
const history = (): ContextProjectedEntry[] => [
	message("u1", "user", "first"),
	message("a1", "assistant", [{ type: "text", text: "let me look" }, call("c1", "bash")]),
	message("r1", "toolResult", [{ type: "text", text: big }], { toolCallId: "c1", toolName: "bash" }),
	message("a2", "assistant", [{ type: "text", text: "done" }]),
	message("u2", "user", "second"),
	message("a3", "assistant", [call("c2", "context_list")]),
	message("r3", "toolResult", [{ type: "text", text: "listed" }], { toolCallId: "c2", toolName: "context_list" }),
];
const plan = (edits: Parameters<typeof planContextEdits>[2], entries = history(), pending: ContextEditDraft[] = []) => planContextEdits(entries, pending, edits);
const targetOf = (draft: ContextDraft) => (draft.type === "context_edit" ? draft.targetId : draft.customType);
/** One tool result's size, framing included. */
const sizeOf = (text: string) => sumOf(messageParts({ role: "toolResult", content: text }, countModel(null)));
const refusals = (result: ReturnType<typeof planContextEdits>) => ("refused" in result ? result.refused : []);

describe("context_list (H10a)", () => {
	it("lists only earlier replies and tool results, never user messages or the current turn", () => {
		const list = listContext(history(), []);
		expect(list.items.map((item) => item.id)).toEqual(["a1", "r1", "a2"]);
		expect(list.items.find((item) => item.id === "r1")).toMatchObject({ kind: "tool result", tokens: sizeOf(big), preview: expect.stringMatching(/^bash\(command=cat …\): x+/) });
		expect(list.items.find((item) => item.id === "a1")?.preview).toBe("let me look · calls bash(command=cat …)");
	});

	it("keeps the largest within the limit and shows them oldest first", () => {
		const list = listContext(history(), [], 2);
		expect(list.items.map((item) => item.id)).toEqual(["a1", "r1"]);
		expect(list.editable).toBe(3);
		expect(formatContextList(list)).toMatch(/^3 entries .* the 2 largest, oldest first:\n\[a1\] reply/);
	});

	it("leaves out what is already dropped, replaced or queued", () => {
		const entries = [...history(), { sourceEntry: { id: "e1", type: "context_edit", targetId: "a2" }, messages: [] }];
		expect(listContext(entries, [{ type: "context_edit", targetId: "r1", replacement: { content: "short" } }]).items.map((item) => item.id)).toEqual(["a1"]);
	});
});

describe("context_edit plan (H10a)", () => {
	it("replaces a tool result with shorter text", () => {
		expect(plan([{ id: "r1", action: "replace", text: "a long log, nothing failed" }])).toEqual({
			drafts: [{ type: "context_edit", targetId: "r1", replacement: { content: "a long log, nothing failed" } }],
			freedTokens: sizeOf(big) - sizeOf("a long log, nothing failed"),
		});
	});

	it("drops a reply together with its tool results, so no result is left without its call", () => {
		const result = plan([{ id: "a1", action: "drop" }]);
		expect("drafts" in result && result.drafts).toEqual([
			{ type: "context_edit", targetId: "a1", replacement: null },
			{ type: "context_edit", targetId: "r1", replacement: null },
		]);
	});

	it("never edits a user message (coordinator rule, no setting)", () => {
		expect(refusals(plan([{ id: "u1", action: "drop" }]))).toEqual(["[u1]: a user message is never dropped or replaced; fold a block inside it instead (an id like <entry>/b1, from context_list)"]);
		expect(refusals(plan([{ id: "u1", action: "replace", text: "f" }]))).toEqual(["[u1]: a user message is never dropped or replaced; fold a block inside it instead (an id like <entry>/b1, from context_list)"]);
	});

	it("never edits the latest reply or its results (review 2686 W2)", () => {
		expect(refusals(plan([{ id: "r3", action: "replace", text: "l" }]))).toEqual(["[r3]: it is your latest reply or one of its results"]);
		expect(refusals(plan([{ id: "a3", action: "drop" }]))).toEqual(["[a3]: it is your latest reply or one of its results"]);
	});

	it("edits finished steps of the current turn, as whole exchanges, in one prompt's tool loop (review 2686 W2)", () => {
		const loop = [
			message("u1", "user", "do the task"),
			message("a1", "assistant", [{ type: "thinking", thinking: "plan" }, call("c1", "bash")]),
			message("r1", "toolResult", [{ type: "text", text: big }], { toolCallId: "c1", toolName: "bash" }),
			message("a2", "assistant", [call("c2", "bash")]),
			message("r2", "toolResult", [{ type: "text", text: big }], { toolCallId: "c2", toolName: "bash" }),
			message("a3", "assistant", [call("c3", "context_edit")]),
		];
		expect(listContext(loop, []).items.map((item) => item.id)).toEqual(["a1", "r1", "a2", "r2"]);
		const result = plan([{ id: "a1", action: "drop" }, { id: "r2", action: "replace", text: "build passed" }], loop);
		expect("drafts" in result && result.drafts.map(targetOf)).toEqual(["a1", "r1", "r2"]);
		// Still never a reply's thinking alone, nor a result without its call.
		expect(refusals(plan([{ id: "a1", action: "replace", text: "x" }], loop))).toEqual(["[a1]: a reply with thinking cannot be replaced; drop it"]);
		expect(refusals(plan([{ id: "r1", action: "drop" }], loop))).toEqual(["[r1]: a tool result is dropped with the reply that called it ([a1]); or replace it"]);
		expect(refusals(plan([{ id: "u1", action: "drop" }], loop))).toEqual(["[u1]: a user message is never dropped or replaced; fold a block inside it instead (an id like <entry>/b1, from context_list)"]);
	});

	it("drops an exchange whose result was replaced, the one edit a drop may stack on (review 2686 N3)", () => {
		const replaced = [
			...history().map((entry) => (entry.sourceEntry.id === "r1" ? { ...entry, messages: [{ role: "toolResult", content: [{ type: "text", text: "short" }] }] } : entry)),
			{ sourceEntry: { id: "e1", type: "context_edit", targetId: "r1", replacement: { content: "short" } }, messages: [] },
		];
		const committed = plan([{ id: "a1", action: "drop" }], replaced);
		expect("drafts" in committed && committed.drafts.map(targetOf)).toEqual(["a1", "r1"]);
		// What it frees is what the result costs now, its replacement.
		expect("drafts" in committed && committed.freedTokens).toBeLessThan(50);
		const queued = plan([{ id: "a1", action: "drop" }], history(), [{ type: "context_edit", targetId: "r1", replacement: { content: "short" } }]);
		expect("drafts" in queued && queued.drafts.map(targetOf)).toEqual(["a1", "r1"]);
		// A queued replacement is not projected yet, but it is what the drop frees (review 2686 delta N-a).
		expect("drafts" in queued && queued.freedTokens).toBe("drafts" in committed && committed.freedTokens);
		// Replacing twice, or dropping over a drop, still stacks.
		expect(refusals(plan([{ id: "r1", action: "replace", text: "s" }], replaced))).toEqual(["[r1]: it is already dropped or replaced"]);
		const dropped = [...history(), { sourceEntry: { id: "e2", type: "context_edit", targetId: "r1", replacement: null }, messages: [] }];
		expect(refusals(plan([{ id: "a1", action: "drop" }], dropped.map((entry) => (entry.sourceEntry.id === "r1" ? { ...entry, messages: [] } : entry))))).toEqual([
			"[a1]: its tool result [r1] cannot go with it: it is already dropped or replaced",
		]);
	});

	it("refuses to drop a tool result alone, and names the reply to drop instead", () => {
		expect(refusals(plan([{ id: "r1", action: "drop" }]))).toEqual(["[r1]: a tool result is dropped with the reply that called it ([a1]); or replace it"]);
	});

	it("never replaces a reply, and says so for one with thinking", () => {
		expect(refusals(plan([{ id: "a2", action: "replace", text: "d" }]))).toEqual(["[a2]: a reply cannot be replaced; drop it, with its tool results"]);
		const thinking = history().map((entry) =>
			entry.sourceEntry.id === "a2" ? message("a2", "assistant", [{ type: "thinking", thinking: "hmm, a long thought" }, { type: "text", text: "done after all of that" }]) : entry,
		);
		expect(refusals(plan([{ id: "a2", action: "replace", text: "d" }], thinking))).toEqual(["[a2]: a reply with thinking cannot be replaced; drop it"]);
	});

	it("refuses a replacement that is not shorter, or empty", () => {
		const small = history().map((entry) => (entry.sourceEntry.id === "r1" ? message("r1", "toolResult", [{ type: "text", text: "ok" }], { toolCallId: "c1", toolName: "bash" }) : entry));
		expect(refusals(plan([{ id: "r1", action: "replace", text: "it said ok" }], small))).toEqual(["[r1]: a replacement must be shorter than what it replaces (~6 tokens)"]);
		expect(refusals(plan([{ id: "r1", action: "replace", text: "y".repeat(2_001) }]))).toEqual(["[r1]: a replacement is at most 2000 characters"]);
		expect(refusals(plan([{ id: "r1", action: "replace", text: "  " }]))).toEqual(["[r1]: a replacement needs text"]);
	});

	it("does not stack an edit on an entry already dropped, replaced or queued (coordinator rule)", () => {
		const replaced = [...history(), { sourceEntry: { id: "e1", type: "context_edit", targetId: "r1" }, messages: [] }];
		expect(refusals(plan([{ id: "r1", action: "replace", text: "x" }], replaced))).toEqual(["[r1]: it is already dropped or replaced"]);
		expect(refusals(plan([{ id: "a1", action: "drop" }], replaced))).toEqual(["[a1]: its tool result [r1] cannot go with it: it is already dropped or replaced"]);
		const queued: ContextEditDraft[] = [{ type: "context_edit", targetId: "a2", replacement: null }];
		expect(refusals(plan([{ id: "a2", action: "drop" }], history(), queued))).toEqual(["[a2]: it is already dropped or replaced"]);
		const dropped = history().map((entry) => (entry.sourceEntry.id === "a2" ? { ...entry, messages: [] } : entry));
		expect(refusals(plan([{ id: "a2", action: "drop" }], [...dropped, { sourceEntry: { id: "e2", type: "context_edit", targetId: "a2" }, messages: [] }]))).toEqual([
			"[a2]: it is already dropped or replaced",
		]);
	});

	it("refuses the same entry twice in one call", () => {
		expect(refusals(plan([{ id: "a1", action: "drop" }, { id: "r1", action: "replace", text: "x" }]))).toEqual(["[r1]: it is edited twice in this call"]);
	});

	it("refuses what the context does not hold", () => {
		expect(refusals(plan([{ id: "nope", action: "drop" }]))).toEqual(["[nope]: it is not in your context (compacted away, or never there)"]);
	});

	it("is all or nothing: one refused edit leaves the others unqueued", () => {
		const result = plan([{ id: "a2", action: "drop" }, { id: "u1", action: "drop" }]);
		expect(result).toEqual({ refused: ["[u1]: a user message is never dropped or replaced; fold a block inside it instead (an id like <entry>/b1, from context_list)"] });
	});
});

describe("context tools and approvals (H10a)", () => {
	it("never wait for an approval, but only as dev3 registers them", () => {
		expect(isGatedTool("context_edit", "<inline:dev3-context>")).toBe(false);
		expect(isGatedTool("context_list", "<inline:dev3-context>")).toBe(false);
		expect(isGatedTool("context_edit", "/somewhere/else.ts")).toBe(true);
	});
});

describe("context_list diagnostics", () => {
	it("summarizes the envelope and final answer without the board, title or reply command", () => {
		const board = '<dev3-board at="now">' + "BOARD_PRIVATE".repeat(1000) + "</dev3-board>";
		const request = "<dev3-ai-message><from-task><seq:32></from-task><from-title>TITLE_PRIVATE</from-title><subject>Build failed</subject><reply-with>CMD_PRIVATE</reply-with><message>Investigate " + big + " today</message></dev3-ai-message>";
		const list = listContext([message("start", "user", request + board), message("a", "assistant", "Fixed " + big + " verified"), message("end", "user", "next")], []);
		expect(list.turns[0].preview).toMatch(/^<seq:32> · Build failed · Investigate .* … .* today → Fixed .* … .* verified$/);
		expect(list.turns[0].preview.length).toBeLessThanOrEqual(320);
		expect(list.use.rows.find((row) => row.kind === "board")?.tokens).toBeGreaterThan(1_000);
		expect(JSON.stringify(list)).not.toContain("_PRIVATE");
	});

	it("counts the whole projection even without candidates, keeping measurement separate", () => {
		const list = listContext([
			{ sourceEntry: { id: "cp", type: "compaction" }, messages: [{ role: "system", content: "HIDDEN!!" }, { role: "compactionSummary", summary: big }] },
			{ sourceEntry: { id: "old", type: "message" }, messages: [] },
			message("a", "assistant", "done", { usage: { input: 300, cacheRead: 200, output: 10 } }),
			message("r", "toolResult", "data", { usage: { totalTokens: 999 } }),
		], []);
		expect(list).toMatchObject({ editable: 0, use: { confirmed: 510, whole: false } });
		expect(list.use.rows.map((row) => [row.kind, row.clearable])).toEqual(expect.arrayContaining([["system", 0], ["summary", 0], ["reply", 0]]));
		expect(formatContextList(list)).toContain("this answer: 510 tokens");
		expect(formatContextList(list)).not.toContain("HIDDEN");
		expect(formatContextList(listContext([], []))).toContain("with no provider reading for it");
	});

	it("exposes only projected text and safe tool hints in both details and text", () => {
		const entries = [
			message("u", "user", "password=PRIVATE"),
			message("a", "assistant", [
				{ type: "thinking", text: "PRIVATE", thinking: "PRIVATE" },
				{ type: "image", data: "PRIVATE" },
				{ ...call("1", "bash"), arguments: { command: "curl -H PRIVATE", nested: { value: "PRIVATE" } } },
				{ ...call("2", "read"), arguments: { path: "src/test.ts", offset: 5, token: "PRIVATE" } },
			]),
			message("r", "toolResult", "start " + big + " end", { toolName: "read", details: { data: "PRIVATE" } }),
			message("r2", "toolResult", "Bearer PRIVATE", { toolName: "bash" }),
			message("r3", "toolResult", "PRIVATE", { toolName: "context_read" }),
			message("reply", "assistant", "PRIVATE"),
			message("next", "user", "next"),
			message("now", "assistant", "now"),
		];
		entries[5].messages = [{ role: "assistant", content: "visible" }];
		const list = listContext(entries, []);
		expect(JSON.stringify(list)).not.toContain("PRIVATE");
		expect(formatContextList(list)).toContain("calls bash(command=curl …), read(path=src/test.ts, offset=5)");
		expect(list.items[1].preview).toMatch(/^read: start .* … .* end$/);
		expect(list.items[1].preview).toHaveLength(320);
		expect(list.turns[0].preview).toBe("[redacted] → visible");
	});

	it("sorts the same largest candidates by size or type, including turns by size", () => {
		const entries = [message("small", "user", "short"), ...history()];
		const sized = listContext(entries, [], 3, "size");
		expect(sized.items.map((item) => item.id)).toEqual(["r1", "a1", "a2"]);
		expect(sized.turns.map((turn) => turn.id)).toEqual(["u1", "small"]);
		expect(listContext(entries, [], 3, "type").items.map((item) => item.id)).toEqual(["a1", "a2", "r1"]);
	});

	it("does not count queued edits as committed savings or list overlapping turns", () => {
		const list = listContext(history(), [{ type: "context_edit", targetId: "r1", replacement: { content: "summary" } }]);
		expect(list.use.estimated).toBe(listContext(history(), []).use.estimated);
		expect(list.turns).toHaveLength(0);
		expect(list.queued).toBe(1);
	});

	it("keeps ordinary task ids while suppressing credential-bearing results across a preview cut", () => {
		const entries = [
			message("task", "toolResult", "hello-from-tool task=task-contract", { toolName: "bash" }),
			message("key", "toolResult", big + " sk-test_private_value", { toolName: "bash" }),
			message("now", "assistant", "done"),
		];
		expect(listContext(entries, []).items.map((item) => item.preview)).toEqual(["bash: hello-from-tool task=task-contract", "bash: [redacted]"]);
	});

	it("withholds even unlabeled output from a sensitive file when the caller falls outside the limit", () => {
		const list = listContext([
			message("a", "assistant", [{ ...call("one", "read"), arguments: { path: ".env.local" } }]),
			message("r", "toolResult", "PRIVATE".repeat(500), { toolCallId: "one", toolName: "read" }),
			message("now", "assistant", "done"),
		], [], 1);
		expect(list.items[0].preview).toBe("read(path=[redacted]): [redacted]");
	});

	it("passes order and limit through the registered tool without exposing internal maps", async () => {
		const tools = new Map<string, { execute: (...args: unknown[]) => Promise<{ content: { text: string }[]; details: unknown }> }>();
		contextExtension()({ on: () => {}, registerTool: (tool: { name: string }) => tools.set(tool.name, tool as never) } as never);
		const ctx = { sessionManager: { buildSessionProjection: () => ({ entries: history() }) } };
		const out = await tools.get("context_list")!.execute("id", { limit: 2, order: "size" }, undefined, undefined, ctx);
		expect(out.content[0].text).toMatch(/largest first:\n\[r1\] tool result .*bash\(command=cat …\)/);
		expect(out.details).toEqual(listContext(history(), [], 2, "size"));
		expect(out.details).not.toHaveProperty("calls");
	});

	it("bounds previews and row counts even for a maximum-size listing", () => {
		const entries = Array.from({ length: 150 }, (_, i) => [message("u" + i, "user", big), message("a" + i, "assistant", big)]).flat();
		const list = listContext(entries, [], 500);
		expect(list.items).toHaveLength(100);
		expect(list.turns).toHaveLength(20);
		expect(formatContextList(list).length).toBeLessThan(25_000);
	});
});

describe("context_list breakdown", () => {
	const model = countModel("gpt-5.6");
	const usage = (totalTokens: number) => ({ provider: "p", model: "gpt-5.6", usage: { totalTokens } });
	const secret = "SECRET-VALUE-9 ".repeat(300);
	const entries = () => [
		message("u1", "user", `first ${secret}`),
		message("a1", "assistant", [{ type: "text", text: "let me look" }, call("c1", "bash")], usage(1_000)),
		message("r1", "toolResult", [{ type: "text", text: secret }, { type: "image", data: secret }], { toolCallId: "c1", toolName: "bash" }),
		message("u2", "user", "second"),
		message("a3", "assistant", [call("c2", "context_list")], usage(20_000)),
	];
	const last = (extra: Partial<LastRequest> = {}): LastRequest => {
		const system = { role: "system", content: secret, toolsAdded: [{ name: "bash", description: secret }] };
		return { ...countRequest([system, ...entries().slice(0, 4).map((entry) => entry.messages[0] as CountedMessage), { role: "custom", customType: "dev3-meter", content: "[dev3 meter]" }], model), model, modelKey: "p/gpt-5.6", window: 100_000, target: 15_000, scales: new Map(), lines: new Map(), sections: [], ...extra };
	};
	const listed = (extra?: Partial<LastRequest>, pending: ContextDraft[] = []) => listContext(entries(), pending, undefined, undefined, undefined, last(extra));

	it("adds up: the rows to the count, and with the rest to the provider's own reading", () => {
		const { use } = listed();
		expect(use.confirmed).toBe(20_000);
		expect(use.rows.reduce((sum, row) => sum + row.tokens, 0)).toBe(use.estimated);
		expect(use.estimated + (use.unassigned as number)).toBe(20_000);
		expect(use.rows.map((row) => row.kind)).toEqual(expect.arrayContaining(["system", "tools", "meter", "user", "reply", "results", "images"]));
	});

	it("tells what can be cleared from what is fixed, and never more than a kind holds", () => {
		const { use } = listed();
		const clearable = Object.fromEntries(use.rows.map((row) => [row.kind, row.clearable]));
		expect(clearable).toMatchObject({ system: 0, tools: 0, meter: 0 });
		expect(clearable.results).toBeGreaterThan(500);
		for (const row of use.rows) expect(row.clearable).toBeLessThanOrEqual(row.tokens);
	});

	it("counts an entry once: editable by itself and inside a finished turn, or already queued", () => {
		const row = (list: ReturnType<typeof listed>) => list.use.rows.find((each) => each.kind === "results");
		const plain = row(listed());
		expect(plain?.clearable).toBe(plain?.tokens);
		const queued = listed({}, [{ type: "context_edit", targetId: "r1", replacement: { content: "read" } }]);
		// Still in the request the reading counted, but nothing more to clear.
		expect(row(queued)?.tokens).toBe(plain?.tokens);
		expect(row(queued)?.clearable).toBe(0);
		expect(formatContextList(queued)).toContain("1 edits are queued");
	});

	it("counts the old meter lines an edit would take along: from the earliest entry it could clear, less what a queued edit takes", () => {
		const dated = entries().map(({ sourceEntry }, at) => message(sourceEntry.id, sourceEntry.message?.role ?? "", sourceEntry.message?.content, { ...sourceEntry.message, timestamp: at }));
		// The line before a1 goes with a1; a3 is the latest reply, and its line is after everything an edit may touch.
		const lines = new Map([["assistant:1", 50], ["assistant:4", 70]]);
		const meter = (pending: ContextDraft[] = []) => {
			const { use } = listContext(dated, pending, undefined, undefined, undefined, last({ lines, kinds: { ...last().kinds, meter: 200 } }));
			return use.rows.find((row) => row.kind === "meter");
		};
		expect(meter()).toMatchObject({ tokens: 200, clearable: 120 });
		// The queued edit of a1's result already takes a3's line along; a1 can still go, with its own.
		expect(meter([{ type: "context_edit", targetId: "r1", replacement: { content: "read" } }])?.clearable).toBe(50);
		expect(meter([{ type: "context_edit", targetId: "u1", replacement: { content: "folded" } }])?.clearable).toBe(0);
	});

	it("compares with no other model's reading, and says when it only estimates", () => {
		const { use } = listed({ modelKey: "p/other" });
		expect(use).toMatchObject({ confirmed: null, unassigned: null });
		const text = formatContextList(listed({ modelKey: "p/other" }));
		expect(text).toContain("Your context, estimated, with no provider reading for it: ~");
		expect(text).toMatch(/^= ~\S+ estimated;/m);
	});

	it("names a count above the reading as such", () => {
		const list = listContext(entries().map((entry) => (entry.sourceEntry.id === "a3" ? message("a3", "assistant", [call("c2", "context_list")], usage(3_000)) : entry)), [], undefined, undefined, undefined, last());
		expect(formatContextList(list)).toMatch(/^-\S+ overcounted: dev3's count is above the provider's$/m);
	});

	it("still adds up when dev3 counts more than the provider did, as for Russian on o200k_base", () => {
		const { text, gpt } = TOKEN_SAMPLES.find((sample) => sample.name === "Russian prose") as TokenSample;
		const count = 40;
		const russian = [message("u1", "user", text.repeat(count)), message("a1", "assistant", "готово", usage(1)), message("u2", "user", text), message("a2", "assistant", "вижу", usage(gpt * (count + 1) + 20))];
		const request = countRequest(russian.slice(0, 3).map((entry) => entry.messages[0] as CountedMessage), model);
		const { use, ...list } = listContext(russian, [], undefined, undefined, undefined, { ...request, model, modelKey: "p/gpt-5.6", window: 100_000, target: 5_000, scales: new Map(), lines: new Map(), sections: [] });
		const over = -(use.unassigned as number);
		// Counted above the reading, by what the sample is off, and named as that: no row absorbs or repeats it.
		expect(over).toBeGreaterThan(0);
		expect(over / (use.confirmed as number)).toBeLessThan(0.15);
		expect(use.rows.reduce((sum, row) => sum + row.tokens, 0) - over).toBe(use.confirmed);
		expect(use.rows.map((row) => row.kind).sort()).toEqual(["reply", "user"]);
		for (const row of use.rows) expect(row.clearable).toBeLessThanOrEqual(row.tokens);
		expect(formatContextList({ use, ...list })).toMatch(/^-\S+ overcounted: /m);
	});

	it("reads as sizes only: window, target, rows, and none of the context's own text in them", () => {
		const text = formatContextList(listed());
		expect(text).toContain("Your context as the provider counted your last request and this answer: 20.0k tokens of 100k (20%), 80.0k free. Cleanup target 15.0k (15%): 5.0k to go.");
		expect(text).toMatch(/^~\S+ tool results · clearable ~\S+$/m);
		expect(text).toMatch(/^~\S+ tool schemas · fixed$/m);
		expect(text.slice(text.indexOf("Your context as"))).not.toContain("SECRET");
		expect(JSON.stringify(listed().use)).not.toContain("SECRET");
	});
});
