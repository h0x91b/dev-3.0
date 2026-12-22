import { describe, expect, it } from "vitest";
import { type ContextDraft, type ContextProjectedEntry, formatContextList, listContext, planContextEdits, planTopicFold, readFolded } from "../context-edit";
import { isGatedTool, runsOnlyInItsTurn } from "../approvals";
import { isTopicFoldRecord } from "../context-fold";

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
/** As pi projects it once the drafts are committed. */
function committed(entries: ContextProjectedEntry[], drafts: ContextDraft[]): ContextProjectedEntry[] {
	const out = entries.map((entry) => ({ ...entry }));
	drafts.forEach((draft, index) => {
		if (draft.type === "context_edit") {
			const at = out.findIndex((entry) => entry.sourceEntry.id === draft.targetId);
			out[at] = { ...out[at], messages: draft.replacement === null ? [] : [{ ...out[at].sourceEntry.message, content: draft.replacement.content }] };
		} else out.push({ sourceEntry: { id: `f${index}`, type: "custom", customType: draft.customType, data: draft.data }, messages: [] });
	});
	return out;
}
const fold = { from: "t1", to: "t2", done: "Found and fixed the login bug: the session cookie expired at once (auth.ts).", decided: "Keep cookies HttpOnly.", open: "nothing", keep: ["t1"] };
const drafts = (plan: ReturnType<typeof planTopicFold>) => {
	if ("refused" in plan) throw new Error(plan.refused.join("\n"));
	return plan.drafts;
};
const refused = (plan: ReturnType<typeof planTopicFold>) => ("refused" in plan ? plan.refused : []);

describe("folding a finished topic (request 2)", () => {
	it("lists the finished turns, never the current one", () => {
		const list = listContext(history(), []);
		expect(list.turns.map((turn) => turn.id)).toEqual(["t1", "t2", "t3"]);
		expect(list.turns[0]).toMatchObject({ entries: 4, preview: "Find why login fails. Never touch the migrations folder. → Found it: the session cookie expires at once." });
		expect(formatContextList(list)).toContain("Finished turns, for context_fold");
	});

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
			"[The user's instructions from that topic that still apply, word for word:]",
			"[User message t1:]",
			"Find why login fails. Never touch the migrations folder.",
			"[End of folded topic]",
		]);
		expect(result[result.length - 1]).toMatchObject({ type: "custom", data: { kind: "topic", from: "t1", keep: ["t1"], userMessages: 2 } });
		// t3, the current turn and everything else get no edit at all.
		expect(edits.some((draft) => ["t3", "a5", "t4", "a6"].includes(draft.targetId))).toBe(false);
	});

	it("keeps a kept message's images, as blocks", () => {
		const entries = history().map((entry) => (entry.sourceEntry.id === "t2" ? message("t2", "user", [{ type: "text", text: "Fix it like this:" }, { type: "image", data: "AAAA", mimeType: "image/png" }]) : entry));
		const carrier = drafts(planTopicFold(entries, [], { ...fold, keep: ["t2"] }))[0];
		expect(carrier.type === "context_edit" && carrier.replacement?.content).toEqual([
			expect.objectContaining({ type: "text" }),
			{ type: "text", text: "[User message t2:]" },
			{ type: "text", text: "Fix it like this:" },
			{ type: "image", data: "AAAA", mimeType: "image/png" },
			{ type: "text", text: "[End of folded topic]" },
		]);
	});

	it("leaves the system messages pi records between turns in place: pi edits none, so one in the range would drop the whole fold (seq 3046)", () => {
		// dev3's system text (the task's notes) changed before t2 and before t3: pi records each change as a system message.
		const entries = history();
		entries.splice(8, 0, message("s2", "system", ""));
		entries.splice(4, 0, message("s1", "system", ""));
		expect(listContext(entries, []).turns.map((turn) => [turn.id, turn.entries])).toEqual([["t1", 4], ["t2", 4], ["t3", 2]]);
		const result = drafts(planTopicFold(entries, [], fold));
		const targets = result.flatMap((draft) => (draft.type === "context_edit" ? [draft.targetId] : []));
		expect(targets).toEqual(["t1", "a1", "r1", "a2", "t2", "a3", "r2", "a4"]);
		const record = result.find((draft) => draft.type === "custom")?.data;
		expect(isTopicFoldRecord(record) && record.entries).toEqual(targets);
		const after = committed(entries, result);
		expect(after.filter((entry) => entry.messages.length > 0).map((entry) => entry.sourceEntry.id)).toEqual(["t1", "s1", "s2", "t3", "a5", "t4", "a6"]);
	});

	it("refuses what is not a finished, closed range of whole turns", () => {
		expect(refused(planTopicFold(history(), [], { ...fold, from: "a1" }))[0]).toMatch(/^\[a1\]: from must be a user message/);
		expect(refused(planTopicFold(history(), [], { ...fold, from: "t2", to: "t1" }))).toEqual(["[t1]: to comes before from"]);
		expect(refused(planTopicFold(history(), [], { ...fold, to: "t4" }))).toEqual(["[t4]: a topic must be finished, so it cannot reach into the turn you are in"]);
		expect(refused(planTopicFold(history(), [], { ...fold, keep: ["t3"] }))).toEqual(["[t3]: keep takes user messages inside the topic"]);
		expect(refused(planTopicFold(history(), [], { from: "t1", to: "t2" }))).toEqual(["a topic fold needs a summary: done, decided or open"]);
		expect(refused(planTopicFold(history(), [], { ...fold, done: "x".repeat(2_001) }))).toEqual(["done is at most 2000 characters"]);
		// A tool call whose result sits outside the range.
		const open = history().map((entry) => (entry.sourceEntry.id === "a5" ? message("a5", "assistant", [call("c9", "bash")]) : entry));
		const withResult = [...open.slice(0, 10), message("r9", "toolResult", [{ type: "text", text: big("x") }], { toolCallId: "c9", toolName: "bash" }), ...open.slice(10)];
		expect(refused(planTopicFold(withResult, [], { ...fold, from: "t3", to: "t3", keep: [] }))).toEqual([]);
		const orphan = [...open.slice(0, 11), message("r9", "toolResult", [{ type: "text", text: "x" }], { toolCallId: "c9", toolName: "bash" }), ...open.slice(11)];
		expect(refused(planTopicFold(orphan, [], { ...fold, from: "t3", to: "t3", keep: [] }))).toEqual(["a tool call in it has its result outside it, or the other way round"]);
	});

	it("refuses a range an edit queued in this run already touches", () => {
		const queued = drafts(planContextEdits(history(), [], [{ id: "r1", action: "replace", text: "grep found auth.ts" }]));
		expect(refused(planTopicFold(history(), queued, fold))).toEqual(["it overlaps an edit queued in this run; fold it once that edit is in, from your next call"]);
	});

	it("folds a range again, the earlier summary inside it, and lists the folded turn no more apart", () => {
		const once = committed(history(), drafts(planTopicFold(history(), [], fold)));
		expect(listContext(once, []).turns.map((turn) => turn.id)).toEqual(["t1", "t3"]);
		expect(listContext(once, []).turns[0].preview).toMatch(/^\[Topic folded by the agent/);
		expect(refused(planTopicFold(once, [], { ...fold, to: "t3", keep: ["t1"] }))).toEqual(["[t1]: it is an earlier folded topic; carry what still applies into this summary instead"]);
		const twice = drafts(planTopicFold(once, [], { from: "t1", to: "t3", done: "login fixed; logout button added" }));
		expect(twice.filter((draft) => draft.type === "context_edit").map((draft) => draft.targetId)).toEqual(["t1", "t3", "a5"]);
		// Committed, the newer fold is the topic, and it lists the earlier topic's messages too (review 2728 W1).
		const index = readFolded(committed(once, twice), [], "t1/topic");
		expect(index.kind === "text" && index.text.split("\n")[1]).toBe("The 10 messages of the folded topic, in order:");
		expect(index.kind === "text" && index.text.split("\n").slice(2, 12).map((line) => line.slice(1, line.indexOf("]")))).toEqual(["t1", "a1", "r1", "a2", "t2", "a3", "r2", "a4", "t3", "a5"]);
	});

	it("covers an earlier topic folded inside a range that starts before it (review 2728 N1)", () => {
		const inner = committed(history(), drafts(planTopicFold(history(), [], { from: "t2", to: "t2", done: "fixed the cookie in auth.ts" })));
		const outer = drafts(planTopicFold(inner, [], { from: "t1", to: "t3", done: "login fixed; logout button added" }));
		const record = outer.find((draft) => draft.type === "custom") as { data: { entries: string[]; userMessages: number } };
		expect(record.data.entries).toEqual(["t1", "a1", "r1", "a2", "t2", "a3", "r2", "a4", "t3", "a5"]);
		expect(record.data.userMessages).toBe(3);
	});

	it("says a topic's message was compacted away instead of reading it as empty (review 2728 N2)", () => {
		const once = committed(history(), drafts(planTopicFold(history(), [], fold)));
		const compacted = once.filter((entry) => entry.sourceEntry.id !== "r1");
		const index = readFolded(compacted, [], "t1/topic");
		expect(index.kind === "text" && index.text).toContain("[r1] compacted away");
		expect(readFolded(compacted, [], "r1")).toEqual({ kind: "refused", text: "[r1]: it was compacted away, so the original is no longer in your context's reach." });
	});

	it("ignores a topic record whose summary is not text (review 2728 N3)", () => {
		expect(isTopicFoldRecord({ kind: "topic", from: "t1", entries: ["t1"], keep: [], done: "d", decided: "", open: "" })).toBe(true);
		expect(isTopicFoldRecord({ kind: "topic", from: "t1", entries: ["t1"], keep: [], done: 7, decided: "", open: "" })).toBe(false);
		expect(isTopicFoldRecord({ kind: "topic", from: "t1", entries: [1], keep: [], done: "d", decided: "", open: "" })).toBe(false);
	});

	it("reads the folded topic back: its list, then any message whole, by lines", () => {
		const once = committed(history(), drafts(planTopicFold(history(), [], fold)));
		const index = readFolded(once, [], "t1/topic");
		expect(index.kind === "text" && index.text.split("\n").slice(0, 4)).toEqual([
			"Lines 1-9 of 9:",
			"The 8 messages of the folded topic, in order:",
			expect.stringMatching(/^\[t1\] user · ~\d+ tokens · Find why login fails. Never touch the migrations folder\.$/),
			expect.stringMatching(/^\[a1\] reply · ~\d+ tokens · Looking\. \[calls bash \{"command":"grep -r login"\}\]$/),
		]);
		const result = readFolded(once, [], "r1", 1, 1);
		expect(result).toEqual({ kind: "text", text: "Lines 1-1 of 2:\n[bash result]\n[Next: offset=2]" });
		expect(readFolded(once, [], "t3").kind).toBe("refused");
	});

	it("is ungated, and like context_edit runs only inside its own turn", () => {
		expect(isGatedTool("context_fold", "<inline:dev3-context>")).toBe(false);
		expect(runsOnlyInItsTurn("context_fold", "<inline:dev3-context>")).toBe(true);
		expect(runsOnlyInItsTurn("context_read", "<inline:dev3-context>")).toBe(false);
	});
});
