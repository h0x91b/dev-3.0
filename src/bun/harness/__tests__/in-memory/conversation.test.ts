import { describe, expect, it } from "vitest";
import { scenariosInMemory } from "../fixtures/in-memory";
import type { HarnessConversationEvent, HarnessTranscriptMessage } from "../../../../shared/harness-conversation";
import { unfinishedRuns } from "../../ledger";
import type { LedgerRecord } from "../../ledger";
import { FAKE_MARKDOWN_REPLY } from "../fixtures/fake-openai";

/** A message's text: the user's as typed, an assistant's text blocks joined. */
const plain = (message: HarnessTranscriptMessage) =>
	message.role === "user" ? message.text : message.role === "compaction" ? "[compaction]" : message.blocks.flatMap((block) => (block.kind === "text" ? [block.text] : [])).join("");

const output = scenariosInMemory(["task-turn", "conversation", "conversation-newer"]);

describe("H2a storage (design D2): version refusal, ledger, lock", () => {
	type TaskTurn = {
		dir: string;
		one: string;
		two: { outcome: string; contextMessages: number };
		lockAfterTwo: boolean;
		busy: string;
		slow: string;
		recovered: string;
		refused: { outcome: string; error?: string };
		files: string[];
		ledger: LedgerRecord[];
		lockAtEnd: boolean;
	};

	it("keeps a task's session and ledger under <projectData>/harness/<taskId>/ and resumes it", () => {
		const out = output<TaskTurn>("task-turn");
		expect(out.dir).toMatch(/\/dev3-home\/data\/[^/]+\/harness\/t1$/);
		expect(out.one).toBe("settled");
		expect(out.two.outcome).toBe("settled");
		expect(out.two.contextMessages).toBeGreaterThanOrEqual(8);
		expect(out.files).toEqual([expect.stringMatching(/_dev3-t1\.jsonl$/), "runs.jsonl"]);
		expect(out.lockAfterTwo).toBe(false);
		expect(out.lockAtEnd).toBe(false);
	});

	it("refuses a second turn while one runs, and leaves the running one alone", () => {
		const out = output<TaskTurn>("task-turn");
		expect(out.busy).toMatch(/^HarnessTaskBusyError: Harness task t1 is already running a turn \(pid \d+, run /);
		expect(out.slow).toBe("settled");
	});

	it("takes over a dead dev3's lock and closes its unfinished run in the ledger", () => {
		const out = output<TaskTurn>("task-turn");
		expect(out.recovered).toBe("settled");
		expect(out.ledger).toContainEqual(
			expect.objectContaining({ type: "lock-takeover", previous: expect.objectContaining({ runId: "dead-run" }) }),
		);
		expect(out.ledger).toContainEqual(
			expect.objectContaining({ type: "run-end", runId: "dead-run", outcome: "interrupted", stopCause: "worker-stopped" }),
		);
		expect(unfinishedRuns(out.ledger)).toEqual([]);
	});

	it("records every run's pi version, and a refused run as none", () => {
		const out = output<TaskTurn>("task-turn");
		const starts = out.ledger.filter((r) => r.type === "run-start" && r.runId !== "dead-run");
		expect(starts.length).toBeGreaterThanOrEqual(5);
		// Written before the turn runs, so a pi that dies mid-turn is still on record.
		expect(starts.every((r) => r.type === "run-start" && r.piVersion === "1.7.0")).toBe(true);
		expect(out.refused.outcome).toBe("refused");
		const ends = out.ledger.filter((r): r is Extract<LedgerRecord, { type: "run-end" }> => r.type === "run-end");
		expect(ends.filter((r) => r.outcome === "settled" && r.runId !== "future").every((r) => r.piVersion === "1.7.0")).toBe(true);
		expect(ends[ends.length - 1]).toMatchObject({ outcome: "refused", piVersion: "", promptSent: false });
		expect(ends.filter((r) => r.outcome === "settled").every((r) => r.promptSent === undefined)).toBe(true);
	});
});

describe("conversation (H2b)", () => {
	type Conversation = {
		models: { provider: string; id: string; images?: true }[];
		before: { messages: unknown[]; composer: { choice: unknown } };
		after: { messages: HarnessTranscriptMessage[]; runningRunId: string | null };
		runs: string[];
		pushes: { runId: string; kind: string; delta?: string; outcome?: string }[];
	};

	it("sends three messages and reads them back from pi's session as text-only user and assistant turns", () => {
		const out = output<Conversation>("conversation");
		expect(out.before.messages).toEqual([]);
		expect(out.before.composer.choice).toEqual({ accountId: "contract", model: { provider: "fake", id: "fake-text" }, thinkingLevel: null });
		expect(out.after.runningRunId).toBeNull();
		expect(out.after.messages.map((m) => ({ role: m.role, text: plain(m), model: m.role === "assistant" ? m.model : undefined }))).toEqual([
			{ role: "user", text: "hello", model: undefined },
			{ role: "assistant", text: expect.stringMatching(/^done after \d+ messages$/), model: "fake/fake-text" },
			{ role: "user", text: "and **again**", model: undefined },
			{ role: "assistant", text: expect.stringMatching(/^done after \d+ messages$/), model: "fake/fake-text" },
			{ role: "user", text: "now in Markdown", model: undefined },
			{ role: "assistant", text: FAKE_MARKDOWN_REPLY.join(""), model: "fake/fake-markdown" },
		]);
	});

	it("pushes each turn's start, its streamed text, and its end, and the text adds up to the reply", () => {
		const out = output<Conversation>("conversation");
		for (const [i, runId] of out.runs.entries()) {
			const own = out.pushes.filter((p) => p.runId === runId);
			expect(own[0].kind).toBe("turn-started");
			expect(own[own.length - 1]).toMatchObject({ kind: "turn-ended", outcome: "settled" });
			expect(own.some((p) => p.kind === "assistant-done")).toBe(true);
			const streamed = own.filter((p) => p.kind === "assistant-delta").map((p) => p.delta).join("");
			expect(streamed).toBe(plain(out.after.messages[i * 2 + 1]));
		}
	});
});

describe("a conversation a newer pi continued (H3b)", () => {
	it("is flagged by the host before a send, and the worker refuses the send", () => {
		const out = output<{ fresh: boolean; before: boolean; ended: HarnessConversationEvent }>("conversation-newer");
		expect(out.fresh).toBe(false);
		expect(out.before).toBe(true);
		expect(out.ended).toMatchObject({ kind: "turn-ended", outcome: "refused", error: expect.stringContaining("99.0.0") });
	});
});

