import { describe, expect, it } from "vitest";
import { type ContextEditDraft, type ContextProjectedEntry, listContext, planContextEdits, staleLists } from "../context-edit";
import { isGatedTool } from "../approvals";
import { countModel, messageParts, sumOf } from "../context-tokens";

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
/** One tool result's size, framing included. */
const sizeOf = (text: string) => sumOf(messageParts({ role: "toolResult", content: text }, countModel(null)));
const refusals = (result: ReturnType<typeof planContextEdits>) => result.refused;

describe("context_list (H10a)", () => {
	it("lists only earlier replies and tool results, never user messages or the current turn", () => {
		const list = listContext(history(), []);
		expect(list.items.map((item) => item.id)).toEqual(["a1", "r1", "a2"]);
		expect(list.items.find((item) => item.id === "r1")).toMatchObject({ kind: "tool result", tokens: sizeOf(big), preview: expect.stringMatching(/^bash\(command=cat …\): x+/) });
		expect(list.items.find((item) => item.id === "a1")?.preview).toBe("let me look · calls bash(command=cat …)");
	});
});

describe("the agent's own lists", () => {
	it("are never offered, and leave with a later edit before them, all but the newest", () => {
		const list = (id: string) => [message(`a-${id}`, "assistant", [call(id, "context_list")]), message(id, "toolResult", [{ type: "text", text: big }], { toolCallId: id, toolName: "context_list" })];
		const entries = [...list("early"), ...history().slice(0, 4), ...list("old"), ...list("newest"), message("now", "assistant", [call("c9", "context_edit")])];
		expect(listContext(entries, []).items.map((item) => item.id).filter((id) => ["early", "old", "newest"].includes(id))).toEqual([]);
		expect(staleLists(entries, plan([{ id: "a1", action: "drop" }], entries).drafts).map((draft) => draft.targetId)).toEqual(["old"]);
		expect(staleLists(entries, [])).toEqual([]);
	});
});

describe("context_edit plan (H10a)", () => {
	it("drops a reply together with its tool results, so no result is left without its call", () => {
		const result = plan([{ id: "a1", action: "drop" }]);
		expect(result.drafts).toEqual([
			{ type: "context_edit", targetId: "a1", replacement: null },
			{ type: "context_edit", targetId: "r1", replacement: null },
		]);
	});

	it("never edits a user message (coordinator rule, no setting)", () => {
		expect(refusals(plan([{ id: "u1", action: "drop" }]))).toEqual(["[u1]: a user message is never dropped or replaced; fold a block inside it instead (an id like <entry>/b1, from context_list)"]);
		expect(refusals(plan([{ id: "u1", action: "replace", text: "f" }]))).toEqual(["[u1]: a user message is never dropped or replaced; fold a block inside it instead (an id like <entry>/b1, from context_list)"]);
	});

	it("never edits the latest reply or its results (review 2686 W2)", () => {
		expect(refusals(plan([{ id: "r3", action: "replace", text: "l" }]))).toEqual(["[r3]: it is your latest reply or one of its results; edit it from your next call"]);
		expect(refusals(plan([{ id: "a3", action: "drop" }]))).toEqual(["[a3]: it is your latest reply or one of its results; edit it from your next call"]);
	});

	it("queues the valid edits of a batch and names each other one, a result dropped with its reply counting as neither", () => {
		const result = plan([{ id: "r1", action: "drop" }, { id: "a1", action: "drop" }, { id: "u1", action: "drop" }, { id: "gone", action: "drop" }]);
		expect(result.drafts.map((draft) => draft.type === "context_edit" && draft.targetId)).toEqual(["a1", "r1"]);
		expect(refusals(result).map((line) => line.split(":")[0])).toEqual(["[u1]", "[gone]"]);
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
});

