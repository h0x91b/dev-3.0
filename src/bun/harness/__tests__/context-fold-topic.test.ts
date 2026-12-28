import { describe, expect, it } from "vitest";
import { type ContextProjectedEntry, planTopicFold } from "../context-edit";
import { isGatedTool, runsOnlyInItsTurn } from "../approvals";

const message = (id: string, role: string, content: unknown, extra: Record<string, unknown> = {}): ContextProjectedEntry => {
	const msg = { role, content, ...extra };
	return { sourceEntry: { id, type: "message", message: msg }, messages: [msg] };
};
const call = (id: string, name: string, args: Record<string, unknown> = {}) => ({ type: "toolCall", id, name, arguments: args });
const big = (word: string) => `${word} `.repeat(1_500);

/** Topic A (t1, t2: a bug hunt with tool calls), topic B (t3), then the current turn t4. */
const history = (): ContextProjectedEntry[] => [
	message("t1", "user", "Find why login fails. Never touch the migrations folder."),
	message("a1", "assistant", [{ type: "text", text: "Looking." }, call("c1", "bash", { command: "grep -r login" })]),
	message("r1", "toolResult", [{ type: "text", text: big("grep-output") }], { toolCallId: "c1", toolName: "bash" }),
	message("a2", "assistant", [{ type: "text", text: "Found it: the session cookie expires at once." }]),
	message("t2", "user", "Fix it."),
	message("a3", "assistant", [call("c2", "edit", { path: "auth.ts" })]),
	message("r2", "toolResult", [{ type: "text", text: big("edit-diff") }], { toolCallId: "c2", toolName: "edit" }),
	message("a4", "assistant", [{ type: "text", text: "Fixed and tested." }]),
	message("t3", "user", "Now add a logout button."),
	message("a5", "assistant", [{ type: "text", text: "Added." }]),
	message("t4", "user", "Clean up the context, then write the release notes."),
	message("a6", "assistant", [call("c3", "context_fold", {})]),
];
const fold = { from: "t1", to: "t2", done: "Found and fixed the login bug: the session cookie expired at once (auth.ts).", decided: "Keep cookies HttpOnly.", open: "nothing", keep: ["t1"] };
const drafts = (plan: ReturnType<typeof planTopicFold>) => {
	if (plan.refused.length) throw new Error(plan.refused.join("\n"));
	return plan.drafts;
};
const refused = (plan: ReturnType<typeof planTopicFold>) => plan.refused;

describe("folding a finished topic (request 2)", () => {
	it("puts one marked summary in the first message's place and drops the rest of the range, neighbours untouched", () => {
		const result = drafts(planTopicFold(history(), [], fold));
		const edits = result.filter((draft) => draft.type === "context_edit");
		expect(edits.map((draft) => [draft.targetId, draft.replacement === null ? "drop" : "carry"])).toEqual([
			["t1", "carry"],
			["a1", "drop"],
			["r1", "drop"],
			["a2", "drop"],
			["t2", "drop"],
			["a3", "drop"],
			["r2", "drop"],
			["a4", "drop"],
		]);
		const carrier = edits[0].replacement?.content as string;
		expect(carrier.split("\n")).toEqual([
			"[Topic folded by the agent, not the user's words: 8 messages, 2 of them the user's. context_read id=\"t1/topic\" lists them, and any of their ids reads one back.]",
			"Done: Found and fixed the login bug: the session cookie expired at once (auth.ts).",
			"Decided: Keep cookies HttpOnly.",
			"Still open: nothing",
			"[The user's messages kept word for word:]",
			"[User message t1:]",
			"Find why login fails. Never touch the migrations folder.",
			"[End of folded topic]",
		]);
		expect(result[result.length - 1]).toMatchObject({ type: "custom", data: { kind: "topic", from: "t1", keep: ["t1"], userMessages: 2 } });
		// t3, the current turn and everything else get no edit at all.
		expect(edits.some((draft) => ["t3", "a5", "t4", "a6"].includes(draft.targetId))).toBe(false);
	});

	it("folds a folded topic again into a shorter one, and an instruction named in keep comes back from the original", () => {
		const first = drafts(planTopicFold(history(), [], { ...fold, keep: ["t1", "t2"] }));
		const stored = history().map((entry): ContextProjectedEntry => {
			const edit = first.find((draft) => draft.type === "context_edit" && draft.targetId === entry.sourceEntry.id);
			if (edit?.type !== "context_edit") return entry;
			return { ...entry, messages: edit.replacement ? [{ role: "user", content: edit.replacement.content }] : [] };
		});
		const records = first.map((draft, index): ContextProjectedEntry => ({
			sourceEntry: draft.type === "custom" ? { id: `f${index}`, ...draft } : { id: `f${index}`, ...draft },
			messages: [],
		}));
		const again = (keep: string[]) => {
			const plan = planTopicFold([...stored, ...records], [], { from: "t1", to: "t1", done: "Login fixed.", keep });
			const carrier = drafts(plan).flatMap((draft) => (draft.type === "context_edit" && draft.targetId === "t1" ? [String(draft.replacement?.content)] : []))[0];
			return { carrier, notes: plan.notes.join() };
		};
		// t2 was folded away, t1 now carries the summary: both are only in the stored originals.
		expect(again(["t2"]).carrier).toContain("\nFix it.\n");
		expect(again(["t2"]).notes).toContain("[t1]");
		expect(again(["t1"]).carrier).toContain("\nFind why login fails. Never touch the migrations folder.\n");
		expect(again([]).carrier).not.toContain("migrations");
	});

	it("refuses what is not a finished, closed range of whole turns", () => {
		expect(refused(planTopicFold(history(), [], { ...fold, from: "a1" }))[0]).toMatch(/^\[a1\]: from must be a user message/);
		expect(refused(planTopicFold(history(), [], { ...fold, from: "t2", to: "t1" }))).toEqual(["[t1]: to comes before from; swap them"]);
		expect(refused(planTopicFold(history(), [], { ...fold, to: "t4" }))).toEqual(["[t4]: it starts the turn you are in; a topic ends with an earlier turn"]);
		expect(refused(planTopicFold(history(), [], { ...fold, keep: ["typo"] }))[0]).toMatch(/^\[typo\]: keep takes ids of user messages/);
		expect(refused(planTopicFold(history(), [], { from: "t1", to: "t2" }))).toEqual(["a topic fold needs a summary: done, decided or open"]);
		expect(refused(planTopicFold(history(), [], { ...fold, done: "x".repeat(2_001) }))).toEqual(["done is 2001 characters, at most 2000: cut 1 and send it again"]);
		// A tool call whose result sits outside the range.
		const open = history().map((entry) => (entry.sourceEntry.id === "a5" ? message("a5", "assistant", [call("c9", "bash")]) : entry));
		const withResult = [...open.slice(0, 10), message("r9", "toolResult", [{ type: "text", text: big("x") }], { toolCallId: "c9", toolName: "bash" }), ...open.slice(10)];
		expect(refused(planTopicFold(withResult, [], { ...fold, from: "t3", to: "t3", keep: [] }))).toEqual([]);
		const orphan = [...open.slice(0, 11), message("r9", "toolResult", [{ type: "text", text: "x" }], { toolCallId: "c9", toolName: "bash" }), ...open.slice(11)];
		expect(refused(planTopicFold(orphan, [], { ...fold, from: "t3", to: "t3", keep: [] }))).toEqual([
			"[a5]: this tool call's result is [r9], outside the topic; its other half is in the turn you are in, so leave the turn of [t3] out for now",
		]);
	});

	it("folds a turn whose tool call never got a result: it was stopped, so the call is closed", () => {
		const stopped = history().filter((entry) => entry.sourceEntry.id !== "r2");
		const edited = drafts(planTopicFold(stopped, [], fold)).flatMap((draft) => (draft.type === "context_edit" ? [draft.targetId] : []));
		expect(edited).toEqual(["t1", "a1", "r1", "a2", "t2", "a3", "a4"]);
	});

	it("is ungated, and like context_edit runs only inside its own turn", () => {
		expect(isGatedTool("context_fold", "<inline:dev3-context>")).toBe(false);
		expect(runsOnlyInItsTurn("context_fold", "<inline:dev3-context>")).toBe(true);
		expect(runsOnlyInItsTurn("context_read", "<inline:dev3-context>")).toBe(false);
	});
});
