import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { worktreeIdentity } from "../continuation";
import { subagentResume } from "../subagent-resume";
import type { RunningSubagent } from "../subagent-running";
import { FIXED_ROUTE } from "./fixtures/fixed-routes";

const AT = "2026-12-27T10:00:00.000Z";
let dir = "";
const file = () => join(dir, "subagents", "2026_s.jsonl");

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "dev3-subagent-resume-"));
	mkdirSync(join(dir, "subagents"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function session(messages: object[], at = AT): void {
	const lines = [{ type: "session", id: "s", timestamp: at }, ...messages.map((message, index) => ({ type: "message", id: `e${index}`, parentId: index ? `e${index - 1}` : null, timestamp: at, message }))];
	writeFileSync(file(), lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
}
const task = { role: "user", content: "do it" };
const answer = { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "all done" }] };
const saved = (over: Partial<RunningSubagent> = {}): RunningSubagent => ({
	format: 1, spawn: { childId: "run:sub:1", label: "a", role: "worker" }, route: FIXED_ROUTE, taskTruncated: false, request: { runId: "run:sub:1", taskId: "t", sessionId: "s", prompt: "do it", foreignCode: false },
	began: AT, since: AT, worktree: worktreeIdentity(dir), wallMs: 60_000, workedMs: 0, queuedMs: 0, toolCalls: 0, messages: [], losses: 0, ...over,
});
const resume = (over: Partial<RunningSubagent> = {}, commandEnds = "") => subagentResume(dir, saved(over), { cwd: dir, foreignCode: false, commandEnds: async () => commandEnds });

it("asks the model nothing more once the answer is stored, and hands on the words its parent sent too late", async () => {
	const late = { id: "m", toolCallId: "c", said: "and?", text: "and?", read: false };
	session([task, answer]);
	expect(await resume({ messages: [late] })).toEqual({ how: "done", answer: "all done", messages: [late], toolCalls: 0 });
	// A command of its own ended with dev3: that is news it has to answer, once.
	expect(await resume({}, "cmd-1 was interrupted")).toMatchObject({ how: "goes-on", more: { prompt: "cmd-1 was interrupted" }, again: "cmd-1 was interrupted" });
	session([task, answer, { role: "user", content: "cmd-1 was interrupted" }, answer]);
	expect(await resume({ again: "cmd-1 was interrupted" })).toMatchObject({ how: "done" });
});

it("never takes a copied grant or reply for the child's own task or answer after a crash", async () => {
	const inherited = [{ ...task, content: "yes, merge it", dev3Fork: true }, { ...answer, dev3Fork: true }];
	session([...inherited, task]);
	expect(await resume()).toMatchObject({ how: "goes-on", more: { resumeEntryId: "e2" } });
	session(inherited);
	expect(await resume()).toMatchObject({ how: "goes-on", more: {} });
});

it("starts a task from the beginning only when its session holds no message at all", async () => {
	session([]);
	expect(await resume()).toMatchObject({ how: "goes-on", more: {} });
	expect(existsSync(file())).toBe(false);
	session([task, answer], "2020-01-01T00:00:00.000Z");
	expect(await resume()).toMatchObject({ how: "refused" });
	expect(existsSync(file())).toBe(true);
});
