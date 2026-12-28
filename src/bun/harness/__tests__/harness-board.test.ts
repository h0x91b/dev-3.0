import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { harnessBoardMove, harnessIdleState } from "../board";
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

	it("a turn that ended as asked goes to Your Review, even where Automatic AI Review would send a terminal agent's to AI Review", () => {
		expect(harnessBoardMove(settled, "in-progress")).toEqual({ status: "review-by-user" });
		expect(harnessBoardMove({ kind: "ended", outcome: "aborted" }, "in-progress")).toEqual({ status: "review-by-user" });
		expect(harnessBoardMove(settled, "review-by-ai")).toEqual({ status: "review-by-user" });
		// The user moved the card meanwhile: it stays where they put it.
		expect(harnessBoardMove(settled, "user-questions")).toBeNull();
		expect(harnessBoardMove(settled, "cancelled")).toBeNull();
	});

	it("a turn dev3 started to remind the agent takes no card out of Your Review, and still reports a failure", () => {
		expect(harnessBoardMove({ kind: "started", reminder: true }, "review-by-user")).toBeNull();
		expect(harnessBoardMove({ ...settled, reminder: true }, "review-by-user")).toBeNull();
		expect(harnessBoardMove({ ...settled, outcome: "error", error: "no", reminder: true }, "review-by-user")).toMatchObject({ status: "user-questions" });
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
});
