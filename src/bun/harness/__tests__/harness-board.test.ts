import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { closedQuestionReason, harnessBoardMove, harnessIdleState, harnessTurnFailure, turnNewerThanCard } from "../board";
import { appendLedger, readLedger } from "../ledger";
import { LOCK_FILE, markDev3HostThread } from "../lock";

markDev3HostThread();

const settled = { kind: "ended", outcome: "settled" } as const;

describe("harness board moves (H4a)", () => {
	it("a starting turn works the card like a submitted prompt, never out of AI Review or a finished column", () => {
		expect(harnessBoardMove({ kind: "started" }, "review-by-user")).toEqual({ status: "in-progress" });
		expect(harnessBoardMove({ kind: "started" }, "user-questions")).toEqual({ status: "in-progress" });
		expect(harnessBoardMove({ kind: "started" }, "in-progress")).toEqual({ status: "in-progress" });
		expect(harnessBoardMove({ kind: "started" }, "review-by-ai")).toBeNull();
		expect(harnessBoardMove({ kind: "started" }, "completed")).toBeNull();
		expect(harnessBoardMove({ kind: "started" }, "todo")).toBeNull();
	});

	it("a turn asking before a change waits in Has Questions with a badge, like a permission prompt (H4b-2b)", () => {
		const confirm = { kind: "confirm", approval: "bash: rm -rf build" } as const;
		expect(harnessBoardMove(confirm, "in-progress")).toEqual({ status: "user-questions", attention: "Approval needed: bash: rm -rf build" });
		expect(harnessBoardMove(confirm, "completed")).toBeNull();
		expect(harnessBoardMove(confirm, "todo")).toBeNull();
	});

	it("waits in Has Questions, with one badge, while the user has yet to say who does a subagent role", () => {
		expect(harnessBoardMove({ kind: "setup", roles: ["worker", "scout"] }, "in-progress")).toEqual({ status: "user-questions", attention: "Choose who runs the worker and scout subagents" });
		expect(harnessBoardMove({ kind: "setup", roles: ["worker"] }, "completed")).toBeNull();
		expect(harnessBoardMove({ kind: "payment" }, "in-progress")).toEqual({ status: "user-questions", attention: expect.stringContaining("an API key would now pay") });
	});

	it("keeps the card on the user while a subagent waits for them, whatever its parent's turn does meanwhile", () => {
		expect(harnessBoardMove({ kind: "started", waits: true }, "user-questions")).toEqual({ status: "user-questions" });
		expect(harnessBoardMove({ ...settled, children: true, waits: true }, "user-questions")).toEqual({ status: "user-questions" });
		expect(harnessBoardMove({ kind: "question-closed", question: "q", running: true, waits: true }, "user-questions")).toBeNull();
	});

	it("a turn that ended as asked goes to Your Review, even where Automatic AI Review would send a terminal agent's to AI Review", () => {
		expect(harnessBoardMove(settled, "in-progress")).toEqual({ status: "review-by-user" });
		expect(harnessBoardMove({ kind: "ended", outcome: "aborted" }, "in-progress")).toEqual({ status: "review-by-user" });
		expect(harnessBoardMove(settled, "review-by-ai")).toEqual({ status: "review-by-user" });
		// The user moved the card meanwhile: it stays where they put it.
		expect(harnessBoardMove(settled, "user-questions")).toBeNull();
		expect(harnessBoardMove(settled, "cancelled")).toBeNull();
	});

	it("a turn that ended on its own parks the card in Has Questions with a reason", () => {
		expect(harnessBoardMove({ kind: "ended", outcome: "aborted", stopCause: "wall-deadline" }, "in-progress")).toEqual({
			status: "user-questions",
			attention: "The harness turn ran past its time limit and was stopped",
		});
		expect(harnessBoardMove({ kind: "ended", outcome: "error", error: "boom" }, "review-by-user")).toEqual({
			status: "user-questions",
			attention: "The harness turn failed: boom",
		});
		expect(harnessBoardMove({ kind: "ended", outcome: "error" }, "completed")).toBeNull();
	});

	it("a question the running turn asks puts the card in Has Questions once, naming it", () => {
		expect(harnessBoardMove({ kind: "asked", question: "Which\ndatabase?" }, "in-progress")).toEqual({
			status: "user-questions",
			attention: "The agent asks: Which database?",
		});
		// A second question alerts too, though the card is there already.
		expect(harnessBoardMove({ kind: "asked", question: "Which port?" }, "user-questions")).toMatchObject({ attention: "The agent asks: Which port?" });
		expect(harnessBoardMove({ kind: "asked", question: "x".repeat(1_000) }, "in-progress")?.attention).toHaveLength("The agent asks: ".length + 300);
		expect(harnessBoardMove({ kind: "asked", question: "Which?" }, "completed")).toBeNull();
	});

	it("open questions keep the card in Has Questions while the agent works and after, without a second alert", () => {
		const open = ["Which database?"];
		expect(harnessBoardMove({ kind: "started", open }, "user-questions")).toEqual({ status: "user-questions" });
		expect(harnessBoardMove({ ...settled, open }, "in-progress")).toEqual({ status: "user-questions" });
		expect(harnessBoardMove({ kind: "ended", outcome: "aborted", open }, "in-progress")).toEqual({ status: "user-questions" });
		// Something new still alerts: a batch it parked, or a failure.
		expect(harnessBoardMove({ ...settled, open, approval: "bash: rm -rf build" }, "in-progress")).toEqual({
			status: "user-questions",
			attention: "Approval needed: bash: rm -rf build",
		});
		expect(harnessBoardMove({ kind: "ended", outcome: "error", error: "boom", open }, "in-progress")?.attention).toBe("The harness turn failed: boom");
	});

	it("a turn that parked a batch asks for the approval in Has Questions, naming the call (H4b-2a)", () => {
		expect(harnessBoardMove({ ...settled, approval: "bash: rm -rf\nbuild (+1 more)" }, "in-progress")).toEqual({
			status: "user-questions",
			attention: "Approval needed: bash: rm -rf build (+1 more)",
		});
		expect(harnessBoardMove({ kind: "idle", interrupted: false, everRan: true, approval: "bash: ls" }, "in-progress")).toEqual({
			status: "user-questions",
			attention: "Approval needed: bash: ls",
		});
	});

	it("names every way a turn can end without the user asking", () => {
		const reason = (over: object) => harnessTurnFailure({ ...settled, ...over } as Parameters<typeof harnessTurnFailure>[0]);
		expect(reason({})).toBeNull();
		expect(reason({ outcome: "aborted" })).toBeNull();
		expect(reason({ stopCause: "idle-deadline" })).toMatch(/no progress/);
		expect(reason({ stopCause: "unresponsive-worker" })).toMatch(/stopped responding/);
		expect(reason({ stopCause: "worker-stopped" })).toMatch(/worker stopped/);
		expect(reason({ outcome: "interrupted" })).toMatch(/could not be stopped/);
		expect(reason({ outcome: "refused" })).toMatch(/update dev3/);
		// A turn that settled but lost its lock or its ledger write is not a clean end either.
		expect(reason({ error: "another dev3 took over this task's run lock" })).toMatch(/took over/);
		// A user's own Stop whose cancel threw is not a failure; the same Stop forced by a takeover is (review 2573 N1).
		expect(reason({ outcome: "aborted", error: "prompt() rejected on cancel" })).toBeNull();
		expect(reason({ outcome: "aborted", error: "another dev3 took over this task's run lock: aborted" })).toMatch(/took over/);
		expect(reason({ outcome: "error", error: "x".repeat(1000) })?.length).toBeLessThan(400);
	});

	it("a card left in Agent is Working moves by what the ledger says, and no other card moves", () => {
		const idle = (interrupted: boolean, everRan: boolean) => ({ kind: "idle", interrupted, everRan }) as const;
		expect(harnessBoardMove(idle(true, true), "in-progress")).toEqual({
			status: "user-questions",
			attention: "dev3 stopped during the harness turn: send a message to go on",
		});
		expect(harnessBoardMove(idle(false, true), "in-progress")).toEqual({ status: "review-by-user" });
		expect(harnessBoardMove(idle(false, false), "in-progress")).toEqual({ status: "user-questions" });
		expect(harnessBoardMove(idle(true, true), "review-by-user")).toBeNull();
		expect(harnessBoardMove(idle(true, true), "user-questions")).toBeNull();
		// dev3 died between the question's record and the card's move (review 2576 N3).
		expect(harnessBoardMove({ ...idle(false, true), open: ["Which one?"] }, "in-progress")).toEqual({
			status: "user-questions",
			attention: "The agent asks: Which one?",
		});
	});

	it("moves a card that missed its turn from another column, once, and never one under AI review", () => {
		const missed = { kind: "idle", interrupted: true, everRan: true, missed: true } as const;
		expect(harnessBoardMove(missed, "review-by-user")).toMatchObject({ status: "user-questions", attention: expect.stringMatching(/dev3 stopped/) });
		expect(harnessBoardMove(missed, "user-questions")).toBeNull();
		expect(harnessBoardMove({ ...missed, interrupted: false }, "user-questions")).toEqual({ status: "review-by-user" });
		expect(harnessBoardMove(missed, "review-by-ai")).toBeNull();
		expect(harnessBoardMove(missed, "completed")).toBeNull();
	});

	it("tells whether a turn began or a question closed after the card last moved", () => {
		const dir = mkdtempSync(join(tmpdir(), "harness-board-"));
		appendLedger(dir, { type: "run-start", runId: "r1", at: "2026-12-24T10:00:00.000Z", pid: 1, instance: "i" });
		expect(turnNewerThanCard(dir, "2026-12-24T09:00:00.000Z")).toBe(true);
		expect(turnNewerThanCard(dir, "2026-12-24T10:00:01.000Z")).toBe(false);
		expect(turnNewerThanCard(dir, undefined)).toBe(false);
		// A turn that merely ended says nothing: the card may have been moved by hand while it ran.
		appendLedger(dir, { type: "run-end", runId: "r1", at: "2026-12-24T11:00:00.000Z", outcome: "settled", piVersion: "1.7.0" });
		expect(turnNewerThanCard(dir, "2026-12-24T10:30:00.000Z")).toBe(false);
		appendLedger(dir, { type: "question-answered", at: "2026-12-24T11:30:00.000Z", id: "q", text: "yes", notice: "n" });
		expect(turnNewerThanCard(dir, "2026-12-24T10:30:00.000Z")).toBe(true);
	});

	it("reads the idle state from the ledger, and has none while a live dev3 holds the run lock", () => {
		const dir = mkdtempSync(join(tmpdir(), "harness-board-"));
		expect(harnessIdleState(dir)).toEqual({ kind: "idle", interrupted: false, everRan: false });
		appendLedger(dir, { type: "run-start", runId: "r1", at: "t", pid: 1, instance: "i" });
		expect(harnessIdleState(dir)).toEqual({ kind: "idle", interrupted: true, everRan: true });
		appendLedger(dir, { type: "run-end", runId: "r1", at: "t", outcome: "settled", piVersion: "1.7.0" });
		expect(harnessIdleState(dir)).toEqual({ kind: "idle", interrupted: false, everRan: true });
		appendLedger(dir, { type: "run-start", runId: "r2", at: "t", pid: 1, instance: "i" });
		appendLedger(dir, { type: "run-end", runId: "r2", at: "t", outcome: "settled", piVersion: "1.7.0", question: { toolCallId: "q", question: "Which?", options: [] } });
		expect(harnessIdleState(dir)).toEqual({ kind: "idle", interrupted: false, everRan: true, open: ["Which?"] });
		appendLedger(dir, { type: "question-dismissed", at: "t", toolCallId: "q", question: "Which?" });
		const calls = [
			{ toolCallId: "c0", name: "read", argsHash: "h", gated: false, summary: "read: a" },
			{ toolCallId: "c1", name: "bash", argsHash: "h", gated: true, summary: "bash: ls" },
		];
		appendLedger(dir, { type: "run-start", runId: "r3", at: "t", pid: 1, instance: "i" });
		appendLedger(dir, { type: "run-end", runId: "r3", at: "t", outcome: "settled", piVersion: "1.7.0", parked: { calls, head: "abc", worktree: "/wt" } });
		expect(harnessIdleState(dir)).toEqual({ kind: "idle", interrupted: false, everRan: true, approval: "bash: ls (+1 more)" });
		writeFileSync(join(dir, LOCK_FILE), JSON.stringify({ pid: process.ppid, instance: "another-dev3", runId: "r2", startedAt: "t" }));
		expect(harnessIdleState(dir)).toBeNull();
	});

	it("does not take a turn another dev3 starts during the read for a dead one (review 2573 W1)", () => {
		const dir = mkdtempSync(join(tmpdir(), "harness-board-"));
		appendLedger(dir, { type: "run-start", runId: "r1", at: "t", pid: 1, instance: "i" });
		appendLedger(dir, { type: "run-end", runId: "r1", at: "t", outcome: "settled", piVersion: "1.7.0" });
		// Another dev3 takes the lock, then writes its run-start, exactly as run-turn does, while this read runs.
		const racing = (target: string) => {
			writeFileSync(join(target, LOCK_FILE), JSON.stringify({ pid: process.ppid, instance: "another-dev3", runId: "r2", startedAt: "t" }));
			appendLedger(target, { type: "run-start", runId: "r2", at: "t", pid: process.ppid, instance: "another-dev3" });
			return readLedger(target);
		};
		expect(harnessIdleState(dir, racing)).toBeNull();
	});

	it("leaves Has Questions once the last question closed, for where the turn stands, unless something still waits", () => {
		const closed = { kind: "question-closed", question: "Which db?" } as const;
		expect(harnessBoardMove(closed, "user-questions")).toEqual({ status: "review-by-user" });
		expect(harnessBoardMove({ ...closed, running: true }, "user-questions")).toEqual({ status: "in-progress" });
		expect(harnessBoardMove({ ...closed, running: true, open: ["Which port?"] }, "user-questions")).toBeNull();
		expect(harnessBoardMove({ ...closed, approval: "bash: ls" }, "user-questions")).toBeNull();
		expect(harnessBoardMove(closed, "in-progress")).toBeNull();
		expect(harnessBoardMove(closed, "completed")).toBeNull();
		expect(closedQuestionReason(closed)).toBe("The agent asks: Which db?");
		// Another open question reads the same: its badge stays.
		expect(closedQuestionReason({ ...closed, open: ["Which  db?"] })).toBeNull();
		expect(closedQuestionReason({ kind: "ended", outcome: "settled", open: ["Which db?"] })).toBeNull();
	});
});
