import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

	it("leaves completed, failed and unknown outcomes to the agent", () => {
		expect(saved()()).toBe(true);
		expect(saved(reply)()).toBe(true);
		expect(saved(reply, result)()).toBe(true);
		// A question no longer ends its turn, so a run that died after asking goes on like any other.
		expect(saved({ ...reply, content: [{ ...call, name: "ask_user" }] }, result)()).toBe(true);
		expect(saved(reply, { ...result, isError: true })()).toBe(true);
		expect(saved({ ...reply, content: [call, { ...call, id: "b" }] }, result)()).toBe(true);
	});

	it("goes on past an image refusal the turn itself answered, and past no other error", () => {
		const refused = { role: "assistant", stopReason: "error", content: [], errorMessage: "This model doesn't support the image field for user messages." };
		expect(saved(reply, result, refused, reply, result)()).toBe(true);
		expect(saved(reply, result, refused)()).toBe(false);
		expect(saved(reply, result, { ...refused, errorMessage: "401 unauthorized" }, reply, result)()).toBe(false);
	});

	it("rejects a later request, a final answer or an abort", () => {
		expect(saved(reply, result, { role: "user" })()).toBe(false);
		expect(saved(reply, result, { ...reply, stopReason: "stop", content: [] })()).toBe(false);
		expect(saved({ ...reply, stopReason: "aborted" })()).toBe(false);
	});

	it("rejects changes to the branch, worktree or session file", () => {
		const check = saved(reply);
		expect(check({ entryId: "1" })).toBe(false);
		expect(check({ leaf: "0" })).toBe(false);
		expect(check({ worktree: "other" })).toBe(false);
		writeFileSync(join(cwd, "session.jsonl"), "changed");
		expect(check()).toBe(false);
	});
});
