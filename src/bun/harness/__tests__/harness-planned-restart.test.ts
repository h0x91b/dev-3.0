import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RestartGate } from "../../restart-gate";
import { worktreeIdentity } from "../continuation";
import { type PlannedRestart } from "../ledger";
import { completeBatch, dropOldCompactRequest, OLD_COMPACT_REQUEST, OLD_COMPACT_REQUEST_TYPE, sessionDigest, steerDigest, validSession } from "../planned-restart";

const runId = "a";
const point: PlannedRestart = { format: 1, runId, piVersion: "1.7.0", leaf: "last", binding: "chat", worktree: "tree", file: "digest", steers: [], steerDigest: steerDigest("", []) };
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
