import { describe, expect, it } from "vitest";
import { scenariosInMemory } from "../fixtures/in-memory";
import type { HarnessConversationEvent } from "../../../../shared/harness-conversation";
import type { SubagentDetails } from "../../subagents";

const output = scenariosInMemory(["subagents", "steer", "recall-steer"]);

describe("one-shot subagents (H9)", () => {
	type Child = SubagentDetails;
	type Req = { model: string; tools: string[]; system: boolean };
	interface Out {
		basic: { outcome: string; lastText: string; requests: Req[]; children: Child[]; childHeader: { id?: string; parentSession?: string } | null; childToolTexts: string[]; parentFile: string; childFiles: string[]; topLevelFiles: string[]; childEvents: HarnessConversationEvent[] };
		scout: { outcome: string; requests: Req[]; children: Child[] };
		approvals: { outcome: string; parentParked: unknown; children: Child[]; ran: boolean };
		ask: { outcome: string; children: Child[]; childToolTexts: string[]; ghost: boolean };
		unsigned: { children: Child[]; childRequests: number; strays: string[] };
		catalog: { children: Child[]; strays: string[] };
	}
	const out = () => output<Out>("subagents");

	it("answers the call at once with a handle, and records how the child ended with its usage", () => {
		const { basic } = out();
		expect(basic.outcome).toBe("settled");
		expect(basic.lastText).toMatch(/^parent got: Subagent sub-[0-9a-f]{8} \("child 0"\) is starting; the user may first be asked who does the worker role\. Its result will come in a \[dev3\] message of its own/);
		expect(basic.children).toHaveLength(1);
		const [child] = basic.children;
		expect(child).toMatchObject({ label: "child 0", role: "worker", model: "fake/fake-env", outcome: "settled", notRun: [] });
		// The fake's models carry no prices, and its key is per token (review 2665 W4).
		expect(child.usage).toEqual({ input: expect.any(Number), output: expect.any(Number), cacheRead: 0, cacheWrite: 0, cost: 0, priced: false, billing: "api" });
		expect(child.usage.input).toBeGreaterThan(0);
	});

	it("gives the child a clean context, no ask_user and no subagent tool, and the parent's task env plus DEV3_SUBAGENT", () => {
		const { basic } = out();
		const parent = basic.requests.filter((r) => r.model === "fake-subagent");
		const child = basic.requests.filter((r) => r.model === "fake-env");
		expect(parent.length).toBeGreaterThan(0);
		expect(child.length).toBeGreaterThan(0);
		for (const r of parent) expect(r.tools).toEqual(expect.arrayContaining(["subagent", "ask_user"]));
		for (const r of parent) expect(r.system).toBe(false);
		for (const r of child) {
			expect(r.tools).not.toContain("subagent");
			expect(r.tools).not.toContain("ask_user");
			expect(r.system).toBe(true);
		}
		expect(basic.childToolTexts.join("\n")).toContain("DEV3_SUBAGENT=1");
	});

	it("stores the child in subagents/, with a header pointing back at the parent; nothing new beside the task's own session", () => {
		const { basic } = out();
		expect(basic.children[0].sessionFile).toMatch(/^subagents\/[^/]+_sub-basic-sub-[0-9a-f]{16}\.jsonl$/);
		expect(basic.childFiles.filter((name) => name.endsWith(".jsonl"))).toHaveLength(1);
		expect(basic.childHeader?.parentSession).toBe(`../${basic.parentFile}`);
		expect(basic.topLevelFiles.some((name) => name.includes("-sub-"))).toBe(false);
	});

	it("tells the views on the parent's run when the child starts, what its tools do, and how it ended (H9 slice 3)", () => {
		const { basic } = out();
		const [child] = basic.children;
		const events = basic.childEvents;
		// The id is the child's run, never the provider's call id, which the call carries alongside (review 2676 W1).
		expect(child.subagentId).toMatch(/:sub:1$/);
		expect(child.subagentId).not.toBe(child.toolCallId);
		expect(events[0]).toMatchObject({ kind: "subagent-started", subagentId: child.subagentId, toolCallId: child.toolCallId, label: "child 0", role: "worker", model: "fake/fake-env", task: "child task 0", startedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) });
		expect(events.map((event) => event.kind).filter((kind) => kind !== "subagent-tool-progress")).toEqual(["subagent-started", "subagent-tool-started", "subagent-tool-ended", "subagent-ended"]);
		for (const event of events) expect(event).toMatchObject({ subagentId: child.subagentId });
		expect(events[events.length - 1]).toMatchObject({ kind: "subagent-ended", outcome: "settled", durationMs: child.durationMs });
	});

	it("gives a scout only read, grep, find and ls", () => {
		const { scout } = out();
		const child = scout.requests.filter((r) => r.model === "fake-bash");
		expect(child.length).toBeGreaterThan(0);
		for (const r of child) expect([...r.tools].sort()).toEqual(["find", "grep", "ls", "read"]);
		expect(scout.children[0]).toMatchObject({ role: "scout", outcome: "settled" });
	});

	it("with approvals on, a child's changing call waits for the user and does not run; its end says which", () => {
		const { approvals } = out();
		expect(approvals.ran).toBe(false);
		expect(approvals.outcome).toBe("settled");
		expect(approvals.parentParked).toBeNull();
		expect(approvals.children[0].notRun).toEqual([
			{ name: "bash", summary: expect.stringContaining("park-proof.txt"), gated: true },
			{ name: "read", summary: "read: README.md", gated: false },
		]);
	});

	it("a call merely named ask_user does not let a child's gated sibling run (review 2665 B1)", () => {
		const { ask } = out();
		expect(ask.childToolTexts.join("\n")).not.toContain("independent-work");
		expect(ask.ghost).toBe(false);
		expect(ask.children[0].notRun).toEqual(expect.arrayContaining([{ name: "bash", summary: "bash: echo independent-work >> ghost-proof.txt", gated: true }]));
		// A child has no ask_user: in Ask mode its own call to one is an unknown tool, gated like any other, so it parks too (review 2665 D4).
		expect(ask.children[0].notRun).toEqual(expect.arrayContaining([{ name: "ask_user", summary: "ask_user", gated: true }]));
	});

	it("refuses a child model the account is not signed in to, before any request (review 2665 W2)", () => {
		const { unsigned } = out();
		expect(unsigned.children[0].outcome).toBe("error");
		expect(unsigned.children[0].error).toBe("model google/gemini-4-argon is not signed in for this account");
		expect(unsigned.childRequests).toBe(0);
		// Refused before the child's session file or extensions exist (review 2665 D2).
		expect(unsigned.children[0].sessionFile).toBeUndefined();
		expect(unsigned.strays).toEqual([]);
	});

	it("resolves a child model only the account's live ChatGPT list has, and bills it as the subscription it is (review 2665 B2, W4)", () => {
		const { catalog } = out();
		expect(catalog.children[0].error ?? "").not.toMatch(/not configured|not signed in/);
		// The fake serves no Codex turns: a request reaching it proves the child resolved the model and called it.
		expect(catalog.strays).toContain("/backend-api/codex/responses");
		expect(catalog.children[0].usage).toMatchObject({ billing: "subscription" });
	});
});

describe("steering a running turn and queueing for after it", () => {
	type Request = { lastRole: string | null; lastText: string };
	interface SteerOut {
		between: { steered: string; pending: string[]; kinds: string[]; requests: Request[]; stored: { role: string; text: string; steered: boolean }[]; queueAfter: number };
		early: { steered: string; delivered: boolean; undelivered: number; requests: Request[] };
		final: { steered: string; runs: number; requests: Request[] };
		stopped: { steered: string; held: boolean; items: { kind: string; text: string }[]; undelivered: number; runs: number; flushedStored: string[] };
		queued: { order: string[]; runs: number; last: Request | null };
		single: { stored: string[] };
	}
	const out = () => output<SteerOut>("steer");

	it("lands a steer after the running tool call, before the next model request, in the same run", () => {
		const { between } = out();
		expect(between.steered).toBe("steered");
		expect(between.pending).toEqual(["steer"]);
		expect(between.requests).toEqual([
			{ lastRole: "user", lastText: "work on it" },
			{ lastRole: "user", lastText: "steer: skip windows" },
		]);
		const { kinds } = between;
		expect(kinds.indexOf("tool-ended")).toBeLessThan(kinds.indexOf("steer-delivered"));
		expect(kinds.indexOf("steer-delivered")).toBeLessThan(kinds.lastIndexOf("assistant-done"));
		expect(kinds.filter((kind) => kind === "turn-started")).toHaveLength(1);
		expect(between.queueAfter).toBe(0);
	});

	it("stores the steer where pi took it, marked as steered", () => {
		const users = out().between.stored.filter((message) => message.role === "user");
		expect(users).toEqual([
			{ role: "user", text: "work on it", steered: false },
			{ role: "user", text: "steer: skip windows", steered: true },
		]);
	});

	it("lands a steer sent while the session still loads in the same run, never handing it back (review 2735 n6)", () => {
		const { early } = out();
		expect(early.steered).toBe("steered");
		expect(early.delivered).toBe(true);
		expect(early.undelivered).toBe(0);
		expect(early.requests.some((request) => request.lastText === "steer: early")).toBe(true);
	});

	it("still lands a steer sent during the final reply in the same run", () => {
		const { final } = out();
		expect(final.steered).toBe("steered");
		expect(final.runs).toBe(1);
		expect(final.requests.map((request) => request.lastText)).toEqual(["final please", "steer: one more"]);
	});

	it("queues a steer pi never took again, held by the Stop, and sends it on Send now", () => {
		const { stopped } = out();
		expect(stopped.steered).toBe("steered");
		expect(stopped.undelivered).toBe(1);
		expect(stopped.held).toBe(true);
		expect(stopped.items).toEqual([{ kind: "you", text: "steer: never landed" }]);
		expect(stopped.runs).toBe(1);
		expect(stopped.flushedStored).toEqual(["final, then stop", "steer: never landed"]);
	});

	it("sends what was queued during the run as one turn after it, in the order the user set", () => {
		const { queued } = out();
		expect(queued.order).toEqual(["after: two", "after: one"]);
		expect(queued.runs).toBe(2);
		expect(queued.last).toEqual({ lastRole: "user", lastText: "after: two\n\nafter: one" });
	});

	it("sends one turn per queued message when the queue does not go together", () => {
		expect(out().single.stored).toEqual(["work on it", "after: a", "after: b"]);
	});
});

describe("taking a pending steer back against a real pi", () => {
	interface RecallOut {
		between: { steered: string; recall: { status: string; message?: { text: string; pastes: string[] } }; queueAfterRecall: number; reached: boolean; requests: number; delivered: string[]; undelivered: boolean; runs: number; stored: string[] };
		adjacent: { recall: string; delivered: string[]; keptReached: boolean; awayReached: boolean; peerReached: boolean; stored: string[] };
		late: { recall: { status: string }; reached: boolean; delivered: string[]; runs: number };
		early: { recall: string; reached: boolean; runs: number; delivered: string[] };
	}
	const out = () => output<RecallOut>("recall-steer");

	it("hands the steer back whole and the model never receives it, in this run or a later one", () => {
		const { between } = out();
		expect(between.steered).toBe("steered");
		expect(between.recall).toEqual({ status: "recalled", message: { text: "steer: recalled words\n  second line", pastes: [], images: [] } });
		expect(between.queueAfterRecall).toBe(0);
		// The run went on to its next request after the bash call: the steer would have ridden on it.
		expect(between.requests).toBeGreaterThanOrEqual(2);
		expect(between.reached).toBe(false);
		expect(between.delivered).toEqual([]);
		expect(between.undelivered).toBe(true);
		expect(between.runs).toBe(1);
		expect(between.stored).toEqual(["work on it"]);
	});

	it("keeps the other steer and the peer's message going, only the recalled one stays away", () => {
		const { adjacent } = out();
		expect(adjacent.recall).toBe("recalled");
		expect(adjacent.delivered).toEqual(["steer: keep this one"]);
		expect(adjacent.keptReached).toBe(true);
		expect(adjacent.peerReached).toBe(true);
		expect(adjacent.awayReached).toBe(false);
		expect(adjacent.stored).not.toContain("steer: take this back");
	});

	it("says delivered once pi took the steer, and the agent got it exactly once", () => {
		// Asked once the steer landed: the run may already have ended, and the answer is the same.
		const { late } = out();
		expect(late.recall).toEqual({ status: "delivered" });
		expect(late.reached).toBe(true);
		expect(late.delivered).toEqual(["steer: already read"]);
		expect(late.runs).toBe(1);
	});

	it("takes back a steer buffered while the session loads before pi ever sees it", () => {
		const { early } = out();
		expect(early.recall).toBe("recalled");
		expect(early.reached).toBe(false);
		expect(early.delivered).toEqual([]);
		expect(early.runs).toBe(1);
	});
});
