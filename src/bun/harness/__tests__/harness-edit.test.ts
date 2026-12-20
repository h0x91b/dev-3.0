import { describe, expect, it } from "vitest";
import { API_KEY_SPEND_PROVIDER, type EditBranchEntry, editedAwaySpend, editRefusal } from "../edit";
import { SUBAGENT_TOOL } from "../protocol";
import { editableMessageId, type HarnessTranscriptMessage } from "../../../shared/harness-conversation";

const user = (id: string): EditBranchEntry => ({ type: "message", id, message: { role: "user" } });
const reply = (id: string, provider: string, cost: number, model = "m"): EditBranchEntry => ({
	type: "message",
	id,
	message: { role: "assistant", provider, model, usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { total: cost } } },
});
const subagent = (id: string, usage: Record<string, unknown>): EditBranchEntry => ({
	type: "message",
	id,
	message: { role: "toolResult", toolName: SUBAGENT_TOOL, details: { usage: { input: 4, output: 2, ...usage } } },
});

describe("editRefusal (H8 item 8)", () => {
	const branch = [user("u1"), reply("a1", "p", 1), user("u2"), reply("a2", "p", 1)];

	it("takes the newest user message", () => {
		expect(editRefusal(branch, "u2")).toBeNull();
	});

	it("refuses an older one, a reply, and a message no longer on the branch", () => {
		expect(editRefusal(branch, "u1")).toBe("Only the newest message can be edited");
		expect(editRefusal(branch, "a2")).toBe("Only a user message can be edited");
		expect(editRefusal(branch, "gone")).toBe("That message is no longer in the conversation");
	});

	it("refuses a message a compaction came after: editing it would undo the compaction", () => {
		expect(editRefusal([...branch, { type: "compaction", id: "c1" }], "u2")).toBe("A message before a compaction cannot be edited");
	});
});

describe("editedAwaySpend (H8 item 8)", () => {
	it("sums the replaced replies per provider and model, and nothing before the edited message", () => {
		const earlierTool: EditBranchEntry = { type: "message", id: "t1", message: { role: "toolResult", toolName: "codemode", usage: { cost: { total: 7 } } } };
		const branch = [user("u1"), reply("a1", "p", 1), earlierTool, user("u2"), reply("a2", "p", 2), reply("a3", "q", 3, "n")];
		expect(editedAwaySpend(branch, 3)).toEqual([
			{ provider: "p", model: "m", usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 2 } } },
			{ provider: "q", model: "n", usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 3 } } },
		]);
	});

	it("gives a tool's and a summary's spend to the reply before it, and a usage entry to its own provider", () => {
		const branch: EditBranchEntry[] = [
			reply("a0", "before", 1),
			user("u1"),
			{ type: "compaction", id: "c", usage: { cost: { total: 0.5 } } },
			reply("a1", "p", 1),
			{ type: "message", id: "t", message: { role: "toolResult", toolName: "codemode", usage: { cost: { total: 0.25 } } } },
			{ type: "usage", id: "w", provider: "warm", model: "w", usage: { cost: { total: 0.125 } } },
		];
		const costs = Object.fromEntries(editedAwaySpend(branch, 1).map((spend) => [spend.provider, spend.usage.cost.total]));
		expect(costs).toEqual({ before: 0.5, p: 1.25, warm: 0.125 });
	});

	it("carries a subagent's spend by its billing: an API key always counts, a subscription or no price keeps only tokens", () => {
		const branch = [user("u1"), reply("a1", "p", 0), subagent("s1", { cost: 2, billing: "api" }), subagent("s2", { cost: 3, billing: "subscription" }), subagent("s3", { cost: 4, priced: false }), subagent("s4", { cost: 5 })];
		const spend = editedAwaySpend(branch, 0);
		expect(spend.find((entry) => entry.provider === API_KEY_SPEND_PROVIDER)?.usage.cost.total).toBe(2);
		const parent = spend.find((entry) => entry.provider === "p");
		expect(parent?.usage.cost.total).toBe(5);
		expect(parent?.usage.input).toBe(10 + 4 + 4 + 4);
	});

	it("carries nothing when the replaced branch spent nothing", () => {
		expect(editedAwaySpend([user("u1")], 0)).toEqual([]);
	});
});

describe("editableMessageId (H8 item 8)", () => {
	const at = "2026-12-18T00:00:00.000Z";
	const said = (id: string, text: string): HarnessTranscriptMessage => ({ id, at, role: "user", text });
	const answer = (id: string): HarnessTranscriptMessage => ({ id, at, role: "assistant", blocks: [] });

	it("is the newest user message, with replies after it", () => {
		expect(editableMessageId([said("u1", "a"), answer("a1"), said("u2", "b"), answer("a2")])).toBe("u2");
	});

	it("is none when another agent sent the newest message, or a compaction came after it", () => {
		const delivered: HarnessTranscriptMessage = { id: "u2", at, role: "user", text: "x", parts: [{ kind: "agent-message", from: { kind: "task", ref: "<seq:1>" }, body: "x" }] };
		expect(editableMessageId([said("u1", "a"), delivered])).toBeNull();
		expect(editableMessageId([said("u1", "a"), answer("a1"), { id: "c", at, role: "compaction", tokensBefore: null }])).toBeNull();
		expect(editableMessageId([])).toBeNull();
	});
});
