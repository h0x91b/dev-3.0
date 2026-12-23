import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RestartGate } from "../../restart-gate";
import { worktreeIdentity } from "../continuation";
import { harnessIdleState } from "../board";
import { lastRunHeld, lastRunInterrupted, latestRun, type LedgerRecord, type PlannedRestart } from "../ledger";
import { completeBatch, dropOldCompactRequest, OLD_COMPACT_REQUEST, OLD_COMPACT_REQUEST_TYPE, sessionDigest, steerDigest, validSession } from "../planned-restart";
import { recoveryFor, saveInput } from "../recovery";
import type { HarnessTranscriptMessage } from "../../../shared/harness-conversation";

const runId = "a";
const at = new Date().toISOString();
const start = { type: "run-start", at, runId, instance: "old", pid: -1, reviewOnly: true, inbox: ["image"] } as const;
const point: PlannedRestart = { format: 1, runId, piVersion: "1.7.0", leaf: "last", binding: "chat", worktree: "tree", file: "digest", steers: [], steerDigest: steerDigest("", []) };
const records: LedgerRecord[] = [{ ...start, inbox: ["image"] }, { type: "planned-restart", at, runId, point }];
afterEach(() => vi.useRealTimers());

describe("planned chat restart", () => {
	it("only accepts the complete final batch on the selected branch", () => {
		const call = (id: string) => ({ type: "toolCall", id, name: "bash" });
		const result = (id: string) => ({ role: "toolResult", toolCallId: id, toolName: "bash" });
		const assistant = { role: "assistant", content: [call("a"), call("b")] };
		const check = (...messages: unknown[]) => completeBatch({
			getBranch: () => messages.map(message => ({ type: "message", message })),
		} as unknown as Parameters<typeof completeBatch>[0]);
		expect(check(assistant, result("a"))).toBe(false);
		expect(check(assistant, result("a"), result("a"))).toBe(false);
		expect(check(assistant, result("a"), result("c"))).toBe(false);
		expect(check(assistant, result("b"), result("a"))).toBe(true);
		expect(check(assistant, result("a"), result("b"), { role: "assistant", content: [] })).toBe(false);
	});

	it("keeps review-only inbox work ahead of the queue without a crash alert, then consumes the point once", () => {
		expect(latestRun(records)?.planned?.point).toEqual(point);
		expect(lastRunHeld(records, "unused")).toBe(true);
		expect(lastRunInterrupted(records)).toBe(false);
		expect(harnessIdleState("unused", () => records)).toBeNull();
		expect(recoveryFor("unused", records, [])).toBeNull();
		const resumed: LedgerRecord[] = [...records, { type: "restart-resumed", at, runId }];
		expect(latestRun(resumed)?.planned).toBeUndefined();
		expect(lastRunInterrupted(resumed)).toBe(true);
		expect(recoveryFor("unused", resumed, [])?.view.action).toBe("review");
		expect(latestRun([...records, { type: "recovery", at, runId, state: "cancelled" }])?.planned).toBeUndefined();
		expect(latestRun([...records, { type: "new-conversation", at, generation: 1 }])).toBeNull();
	});

	it("still retries by itself when the network fails after dev3 left a refused image out", () => {
		const dir = mkdtempSync(join(tmpdir(), "left-out-"));
		try {
			const time = new Date().toISOString();
			const checkpoint = saveInput(dir, { text: "look", images: [], pastes: [] }, "binding", time);
			const run: LedgerRecord[] = [
				{ type: "run-start", at: time, runId, instance: "old", pid: -1, checkpoint } as LedgerRecord,
				{ type: "recovery", at: time, runId, state: "attempt" },
				{ type: "recovery", at: time, runId, state: "failed" },
				{ type: "run-end", at: time, runId, outcome: "error", error: "fetch failed" } as LedgerRecord,
			];
			const failed = (id: string, error: string): HarnessTranscriptMessage => ({ id, at: time, role: "assistant", blocks: [], error });
			const notice: HarnessTranscriptMessage = { id: "n", at: time, role: "images-left-out", attached: true, returned: false, toolImages: false, tooMany: false, blocks: [{ kind: "text", text: "left out" }] };
			const recovery = recoveryFor(dir, run, [{ id: "u", at: time, role: "user", text: "look" }, failed("e1", "400 no images"), notice, failed("e2", "fetch failed")]);
			expect(recovery).toMatchObject({ view: { action: "retry", reason: "provider" }, plan: { automatic: true, entryId: "u" } });
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("holds a malformed restart record for review without attempting crash recovery", () => {
		const damaged = [records[0], { ...records[1], point: null }] as unknown as LedgerRecord[];
		expect(lastRunHeld(damaged, "unused")).toBe(true);
		expect(lastRunInterrupted(damaged)).toBe(false);
		expect(recoveryFor("unused", damaged, [])).toBeNull();
	});

	it("rejects changed contents, worktree, schema and SDK even with the same session path", () => {
		const dir = mkdtempSync(join(tmpdir(), "planned-"));
		try {
			const path = join(dir, "session");
			writeFileSync(path, "original");
			const snapshot = { ...point, worktree: worktreeIdentity(dir)!, file: sessionDigest(path) };
			expect(validSession(snapshot, path, dir, "1.7.0")).toBe(true);
			expect(validSession(snapshot, path, dir, "1.8.0")).toBe(false);
			expect(validSession(snapshot, path, tmpdir(), "1.7.0")).toBe(false);
			expect(validSession({ ...snapshot, format: 2 } as unknown as PlannedRestart, path, dir, "1.7.0")).toBe(false);
			writeFileSync(path, "modified");
			expect(validSession(snapshot, path, dir, "1.7.0")).toBe(false);
		} finally { rmSync(dir, { recursive: true, force: true }); }
	});

	it("still accepts a point an older build wrote with a compact request, and tells the agent once that it will not run", async () => {
		const dir = mkdtempSync(join(tmpdir(), "planned-"));
		try {
			const path = join(dir, "session");
			writeFileSync(path, "original");
			const old = { ...point, worktree: worktreeIdentity(dir)!, file: sessionDigest(path), compactInstructions: "keep the plan" };
			expect(validSession(old, path, dir, "1.7.0")).toBe(true);
			const sendCustomMessage = vi.fn(async () => {});
			await dropOldCompactRequest({ sendCustomMessage }, point);
			expect(sendCustomMessage).not.toHaveBeenCalled();
			// Asked for without instructions: older builds stored that as an empty string.
			await dropOldCompactRequest({ sendCustomMessage }, { ...old, compactInstructions: "" });
			expect(sendCustomMessage.mock.calls).toEqual([[{ customType: OLD_COMPACT_REQUEST_TYPE, content: OLD_COMPACT_REQUEST, display: false }]]);
		} finally { rmSync(dir, { recursive: true, force: true }); }
	});

	it.each(["typing", "draft"] as const)("thaws a waiting chat when a %s guard appears behind another batch", (guard) => {
		vi.useFakeTimers();
		let held = false;
		const gate = new RestartGate({ now: Date.now, stuckMs: 1000,
			untilQuiet: () => held && guard === "typing" ? 1000 : 0,
			draftsHeld: () => held && guard === "draft" ? 1 : 0 });
		let first = gate.admit("harness:p:a")!;
		const slow = gate.admit("harness:p:b")!;
		const perform = vi.fn(async () => ({ restarting: true }));
		gate.requestRestart({ source: "update-auto", perform });
		const thaw = vi.fn(() => { first = gate.hold("harness:p:a"); });
		gate.pauseBatch(first, vi.fn(), thaw);
		held = true;
		vi.advanceTimersByTime(1000);
		expect(thaw).toHaveBeenCalledOnce();
		expect(gate.pauseBatch(first, vi.fn(), thaw)).toBeNull();
		slow.release();
		expect(perform).not.toHaveBeenCalled();
		held = false;
		first.release();
		expect(perform).toHaveBeenCalledOnce();
		gate.resetForTests();
	});

	it("a failed durable write prevents the updater and restores every lease", async () => {
		const gate = new RestartGate();
		const first = gate.admit("harness:p:a")!;
		const second = gate.admit("harness:p:b")!;
		const perform = vi.fn(async () => ({ restarting: true }));
		gate.requestRestart({ source: "update", perform });
		const commit = vi.fn();
		gate.pauseBatch(first, commit, () => gate.hold("harness:p:a"));
		expect(commit).not.toHaveBeenCalled();
		gate.pauseBatch(second, () => { throw new Error("disk full"); }, () => gate.hold("harness:p:b"));
		await Promise.resolve();
		expect(commit).toHaveBeenCalledOnce();
		expect(perform).not.toHaveBeenCalled();
		expect(gate.state()).toMatchObject({ phase: "idle", working: 2, failure: { message: "disk full" } });
	});
});
