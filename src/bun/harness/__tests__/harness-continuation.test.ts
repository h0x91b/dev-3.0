import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canContinue, sessionStamp, worktreeIdentity } from "../continuation";

describe("conversation identity before a crash continuation", () => {
	let cwd: string;
	beforeEach(() => { cwd = mkdtempSync(join(tmpdir(), "dev3-branch-")); });
	afterEach(() => rmSync(cwd, { recursive: true, force: true }));

	const call = { type: "toolCall", name: "bash", id: "a", arguments: { command: "echo once >> log" } };
	const reply = { role: "assistant", stopReason: "toolUse", content: [call] };
	const result = { role: "toolResult", toolName: "bash", toolCallId: "a", isError: false };
	function saved(...messages: object[]) {
		const file = join(cwd, "session.jsonl");
		const branch = [{ role: "user" }, ...messages].map((message, i) => ({ id: String(i), type: "message", message }));
		writeFileSync(file, branch.map(e => JSON.stringify(e)).join("\n"));
		const leaf = String(messages.length);
		const manager = { getBranch: () => branch, getSessionFile: () => file, getLeafId: () => leaf };
		const point = { entryId: "0", leaf, file: sessionStamp(file)!, worktree: worktreeIdentity(cwd)! };
		return (changes: Partial<typeof point> = {}) => canContinue(manager as unknown as Parameters<typeof canContinue>[0], { ...point, ...changes }, cwd);
	}

	it("rejects a later request, a final answer or an abort", () => {
		expect(saved(reply, result, { role: "user" })()).toBe(false);
		expect(saved(reply, result, { ...reply, stopReason: "stop", content: [] })()).toBe(false);
		expect(saved({ ...reply, stopReason: "aborted" })()).toBe(false);
	});

	it("goes on when dev3 ended between a stored line and its point, not after a line cut in half", () => {
		const check = saved(reply, result);
		appendFileSync(join(cwd, "session.jsonl"), "\n{}\n");
		expect(check({ leaf: "1" })).toBe(true);
		appendFileSync(join(cwd, "session.jsonl"), '{"type":');
		expect(check({ leaf: "1" })).toBe(false);
	});

	it("rejects changes to the branch, worktree or session file", () => {
		const check = saved(reply);
		expect(check({ entryId: "1" })).toBe(false);
		expect(check({ leaf: "gone" })).toBe(false);
		expect(check({ worktree: "other" })).toBe(false);
		writeFileSync(join(cwd, "session.jsonl"), "changed");
		expect(check()).toBe(false);
	});
});
