import { SessionManager } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { contextExtension, tooSmallEdit } from "../../context-edit";
import { countModel } from "../../context-tokens";
import { oldResultsToTakeOut } from "../../meter";

const CLAUDE = { id: "claude-opus-5-6", api: "anthropic-messages" };
const MINUTE = 60_000;
const LOG = Array.from({ length: 900 }, (_, line) => `line ${line} of what the command printed`).join("\n");

/** Five turns of the user, each with one large result of `calls`, the last reply at `at`. */
function chat(at: number) {
	const session = SessionManager.inMemory("/tmp");
	const ids: Record<string, string> = {};
	const turn = (name: string, tool: string, args: Record<string, unknown>) => {
		session.appendMessage({ role: "user", content: `${name}: ${LOG}`, timestamp: at } as never);
		session.appendMessage({ role: "assistant", content: [{ type: "text", text: `${name} answer ${LOG}` }, { type: "toolCall", id: name, name: tool, arguments: args }], provider: "anthropic", ...CLAUDE, model: CLAUDE.id, usage: { totalTokens: 1_000 }, timestamp: at } as never);
		ids[name] = session.appendMessage({ role: "toolResult", toolCallId: name, toolName: tool, content: [{ type: "text", text: LOG }], timestamp: at } as never);
	};
	turn("old", "bash", { command: "cat build.log" });
	turn("asked", "ask_user", { question: "Which one?" });
	turn("letter", "bash", { command: "cd /tmp && dev3 task show seq:1 --notes" });
	for (const name of ["b", "c", "d"]) turn(name, "bash", { command: `cat ${name}.log` });
	return { session, ids };
}
const drafts = ({ session }: ReturnType<typeof chat>, now: number, model = CLAUDE) => oldResultsToTakeOut(session.getBranch(), session.buildSessionProjection().entries as never, model, now);
const sent = (session: SessionManager) => session.buildSessionContext().messages.map((message) => JSON.stringify(message));

describe("old large results", () => {
	it("stay while the provider may hold the chat, and on a model that withholds thinking after an edit", () => {
		const at = Date.now();
		const made = chat(at);
		expect(drafts(made, at + 59 * MINUTE)).toEqual([]);
		const warmed = [...made.session.getBranch(), { type: "usage", id: "w", kind: "cache_warm", timestamp: new Date(at + 50 * MINUTE).toISOString() }];
		expect(oldResultsToTakeOut(warmed, made.session.buildSessionProjection().entries as never, CLAUDE, at + 100 * MINUTE)).toEqual([]);
		expect(drafts(made, at + 48 * 60 * MINUTE, { id: "gpt-6.3-astra", api: "openai-codex-responses" })).toEqual([]);
	});

	it("leave after it once, with every other message byte-equal, and read back word for word", async () => {
		const at = Date.now();
		const made = chat(at);
		const { session, ids } = made;
		const before = sent(session);
		const cut = drafts(made, at + 61 * MINUTE);
		expect(cut.map((draft) => draft.type === "context_edit" && draft.targetId)).toEqual([ids.old]);
		for (const draft of cut) if (draft.type === "context_edit") session.appendContextEdit(draft.targetId, draft.replacement);

		const after = sent(session);
		expect(after.flatMap((message, index) => (message === before[index] ? [] : [index]))).toEqual([2]);
		expect(after).toHaveLength(before.length);
		expect(drafts(made, at + 120 * MINUTE)).toEqual([]);

		const tools = new Map<string, { execute: (...args: unknown[]) => Promise<{ content: { text: string }[] }> }>();
		contextExtension()({ on: () => {}, registerTool: (tool: { name: string }) => tools.set(tool.name, tool as never) } as never);
		const read = await tools.get("context_read")?.execute("r", { id: ids.old, limit: 2_000 }, undefined, undefined, { sessionManager: session });
		expect(read?.content[0].text).toContain(LOG);
	});
});

it("an edit too small for GPT waits for more, but not beside a queued one, near the hard limit or on Claude", () => {
	const last = (id: string, total = 200_000) => ({ model: countModel(id), total, full: 400_000 });
	const queued = [{ type: "context_edit" as const, targetId: "x", replacement: null }];
	expect(tooSmallEdit(9_000, [], last("gpt-6.3-astra"))).toContain("Not done");
	expect(tooSmallEdit(10_000, [], last("gpt-6.3-astra"))).toBeNull();
	expect(tooSmallEdit(9_000, queued, last("gpt-6.3-astra"))).toBeNull();
	expect(tooSmallEdit(9_000, [], last("gpt-6.3-astra", 370_000))).toBeNull();
	expect(tooSmallEdit(9_000, [], last(CLAUDE.id))).toBeNull();
});
