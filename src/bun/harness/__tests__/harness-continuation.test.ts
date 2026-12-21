import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { completedCalls, isRecheck, sessionStamp, worktreeIdentity } from "../continuation";

describe("reconciliation before a crash continuation", () => {
	let cwd: string;
	beforeEach(() => { cwd = mkdtempSync(join(tmpdir(), "dev3-branch-")); });
	afterEach(() => rmSync(cwd, { recursive: true, force: true }));

	const call = { type: "toolCall", name: "bash", id: "a", arguments: { command: "echo once >> log" } };
	const reply = { role: "assistant", stopReason: "toolUse", content: [call] };
	const result = { role: "toolResult", toolName: "bash", toolCallId: "a", isError: false };
	function reconcile(...messages: object[]) {
		const file = join(cwd, "session.jsonl");
		const branch = [{ role: "user" }, ...messages].map((message, i) => ({ id: String(i), type: "message", message }));
		writeFileSync(file, branch.map(e => JSON.stringify(e)).join("\n"));
		const leaf = String(messages.length);
		const manager = { getBranch: () => branch, getSessionFile: () => file, getLeafId: () => leaf };
		return completedCalls(manager as unknown as Parameters<typeof completedCalls>[0], {
			entryId: "0", leaf, file: sessionStamp(file)!, worktree: worktreeIdentity(cwd)!,
		}, cwd);
	}

	it("accepts a completed batch or an interrupted stream without calls", () => {
		expect(reconcile(reply, result)?.get("a")).toEqual({ name: "bash", args: call.arguments });
		expect(reconcile()?.size).toBe(0);
	});

	it("rejects unresolved, failed, repeated and mismatched calls or a later message", () => {
		expect(reconcile(reply)).toBeNull();
		expect(reconcile(reply, { ...result, isError: true })).toBeNull();
		expect(reconcile(reply, result, result)).toBeNull();
		expect(reconcile(reply, result, reply, result)).toBeNull();
		expect(reconcile(reply, { ...result, toolName: "read" })).toBeNull();
		expect(reconcile(reply, result, { role: "user" })).toBeNull();
		expect(reconcile(reply, result, { ...reply, content: [] })).toBeNull();
		expect(reconcile({ ...reply, content: [call, { ...call, id: "b" }] }, result)).toBeNull();
	});

	it("permits real reads and literal git status, not a shadow tool or compound command", () => {
		expect(isRecheck("read", "builtin:read", {})).toBe(true);
		expect(isRecheck("read", "extension", {})).toBe(false);
		expect(isRecheck("bash", "<sdk:bash>", { command: "git status --short" })).toBe(true);
		expect(isRecheck("bash", "extension", { command: "git status" })).toBe(false);
		for (const command of ["git status > report", "git status; echo once >> log", "git status\nrm x", "git status $(touch file)"]) {
			expect(isRecheck("bash", "<sdk:bash>", { command })).toBe(false);
		}
	});
});
