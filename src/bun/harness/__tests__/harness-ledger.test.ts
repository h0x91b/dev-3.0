import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MAX_RUN_STARTS } from "../../../shared/harness-conversation";
import { appendLedger, closedQuestions, harnessSessionId, isHarnessSessionFile, LEDGER_FILE, lastRunHeld, newestLedgerPiVersion, pendingApproval, pendingQuestion, questionCarried, readLedger, runStarts, unfinishedRuns, untoldDismissal, accountReplayBoundary, type LedgerRecord } from "../ledger";
import { enqueueInbox } from "../inbox";
import { stripForeignReplay } from "../account-replay";
import { compareVersions, readSessionHeaderVersion, versionRefusal } from "../versions";

const at = "2026-12-12T00:00:00.000Z";
const start = (runId: string) => ({ type: "run-start" as const, runId, at, pid: 1, instance: "i" });
const end = (runId: string, piVersion: string) => ({ type: "run-end" as const, runId, at, outcome: "settled" as const, piVersion });

describe("runs.jsonl ledger", () => {
	it("round-trips records and skips a torn last line and unknown junk", () => {
		const dir = mkdtempSync(join(tmpdir(), "harness-ledger-"));
		appendLedger(dir, start("a"));
		appendLedger(dir, end("a", "1.7.0"));
		appendFileSync(join(dir, LEDGER_FILE), '42\n{"type":"run-start","runId":"b"');
		expect(readLedger(dir)).toEqual([start("a"), end("a", "1.7.0")]);
	});

	it("starts a fresh line after a torn one, so the next record is not lost with it", () => {
		const dir = mkdtempSync(join(tmpdir(), "harness-ledger-"));
		appendFileSync(join(dir, LEDGER_FILE), '{"type":"run-start","runId":"torn"');
		appendLedger(dir, end("a", "1.7.0"));
		appendLedger(dir, end("b", "1.7.0"));
		expect(readLedger(dir)).toEqual([end("a", "1.7.0"), end("b", "1.7.0")]);
	});

	it("reads an absent ledger as empty", () => {
		expect(readLedger(mkdtempSync(join(tmpdir(), "harness-ledger-")))).toEqual([]);
	});

	it("lists when each run of the current conversation started, by run id", () => {
		const at2 = "2026-12-12T00:05:00.000Z";
		const restart = { type: "new-conversation" as const, at, generation: 1 };
		expect(runStarts([start("old"), end("old", "1.7.0"), restart, start("a"), end("a", "1.7.0"), { ...start("b"), at: at2 }])).toEqual({ a: at, b: at2 });
		expect(runStarts([])).toEqual({});
	});

	it("sends only the newest run starts: an older run settled long ago", () => {
		const runs = Array.from({ length: MAX_RUN_STARTS + 2 }, (_, index) => start(`r${index}`));
		expect(Object.keys(runStarts(runs))).toEqual(runs.slice(2).map((record) => record.runId));
	});

	it("finds turns that started and never ended", () => {
		expect(unfinishedRuns([start("a"), end("a", "1.7.0"), start("b"), start("c"), end("c", "1.7.0")])).toEqual(["b"]);
	});

	it("counts a pi that started a turn and died in it: its run-start names it", () => {
		expect(newestLedgerPiVersion([end("a", "1.7.0"), { ...start("b"), piVersion: "1.9.0" }])).toBe("1.9.0");
	});

	it("names the newest pi that ended a turn, ignoring empty versions", () => {
		expect(newestLedgerPiVersion([end("a", "1.7.0"), end("b", "1.10.0"), end("c", "1.9.9"), end("d", "")])).toBe("1.10.0");
		expect(newestLedgerPiVersion([start("a")])).toBeUndefined();
	});

	it("keeps the newest run's ask_user question waiting until a later turn starts (H4b-1)", () => {
		const question = { toolCallId: "call-1", question: "Which one?", options: ["A", "B"] };
		const asked = [start("a"), { ...end("a", "1.7.0"), question }];
		expect(pendingQuestion(asked)).toEqual(question);
		// The answer's turn replaces it from its start, before it ends.
		expect(pendingQuestion([...asked, start("b")])).toBeNull();
		expect(pendingQuestion([...asked, start("b"), end("b", "1.7.0")])).toBeNull();
		expect(pendingQuestion([start("a"), end("a", "1.7.0")])).toBeNull();
		// A turn that never reached pi answered nothing (review 2576 N2).
		expect(pendingQuestion([...asked, start("b"), { ...end("b", ""), promptSent: false }])).toEqual(question);
		expect(pendingQuestion([...asked, start("b"), { ...end("b", ""), outcome: "refused" as const }])).toEqual(question);
		expect(pendingQuestion([])).toBeNull();
	});

	it("keeps a question open through a turn sent beside it: running, ended, stopped, died or parked", () => {
		const question = { toolCallId: "call-1", question: "Which one?", options: ["A", "B"] };
		const asked = [start("a"), { ...end("a", "1.7.0"), question }];
		const beside = { ...start("b"), question };
		expect(pendingQuestion([...asked, beside])).toEqual(question);
		expect(pendingQuestion([...asked, beside, end("b", "1.7.0")])).toEqual(question);
		expect(pendingQuestion([...asked, beside, { ...end("b", "1.7.0"), stoppedBy: "user" as const }])).toEqual(question);
		expect(pendingQuestion([...asked, beside, { ...end("b", "1.7.0"), parked: { calls: [], head: null, worktree: "/wt" } }])).toEqual(question);
		// Carried again by the next turn beside it, and gone once a turn starts without it (the answer's).
		expect(pendingQuestion([...asked, beside, end("b", "1.7.0"), { ...start("c"), question }, end("c", "1.7.0")])).toEqual(question);
		expect(pendingQuestion([...asked, beside, end("b", "1.7.0"), start("c")])).toBeNull();
		// The agent's own new question in that turn replaces it.
		const newer = { toolCallId: "call-2", question: "And now?", options: [] };
		expect(pendingQuestion([...asked, beside, { ...end("b", "1.7.0"), question: newer }])).toEqual(newer);
	});

	it("closes only the question the user dismissed, and tells the model once, through a run that reached pi", () => {
		const question = { toolCallId: "call-1", question: "Which one?", options: ["A", "B"] };
		const asked = [start("a"), { ...end("a", "1.7.0"), question }];
		const dismissed = { type: "question-dismissed" as const, at: "2026-12-12T02:00:00.000Z", toolCallId: "call-1", question: "Which one?" };
		expect(pendingQuestion([...asked, dismissed])).toBeNull();
		expect(closedQuestions([...asked, dismissed])).toEqual([{ toolCallId: "call-1", by: "user", at: dismissed.at }]);
		// A stale id closes nothing: the newer question still waits.
		const newer = { toolCallId: "call-2", question: "And now?", options: [] };
		const reasked = [...asked, dismissed, start("b"), { ...end("b", "1.7.0"), question: newer }];
		expect(pendingQuestion([...reasked, { ...dismissed, at, toolCallId: "call-1" }])).toEqual(newer);
		// Untold until a run that reached pi carried the note; a refused one told nothing.
		expect(untoldDismissal([...asked, dismissed])).toEqual({ toolCallId: "call-1", question: "Which one?" });
		expect(untoldDismissal([...asked, dismissed, start("b")])).toEqual({ toolCallId: "call-1", question: "Which one?" });
		const told = { ...start("b"), dismissalTold: "call-1" };
		expect(untoldDismissal([...asked, dismissed, told])).toBeNull();
		expect(untoldDismissal([...asked, dismissed, told, { ...end("b", ""), promptSent: false }])).toEqual({ toolCallId: "call-1", question: "Which one?" });
		expect(untoldDismissal([...asked, dismissed, told, end("b", "1.7.0"), start("c")])).toBeNull();
		expect(untoldDismissal(asked)).toBeNull();
		// A restart leaves nothing of the old conversation to tell.
		expect(untoldDismissal([...asked, dismissed, { type: "new-conversation" as const, at, generation: 1 }])).toBeNull();
	});

	it("closes the carried question the agent withdrew, keeping a new one it asked after", () => {
		const question = { toolCallId: "call-1", question: "Which one?", options: ["A", "B"] };
		const asked = [start("a"), { ...end("a", "1.7.0"), question }];
		const beside = { ...start("b"), question };
		expect(questionCarried([...asked, beside])).toBe(true);
		const withdrew = { ...end("b", "1.7.0"), at: "2026-12-12T03:00:00.000Z", questionWithdrawn: { toolCallId: "call-1", reason: "Resolved above" } };
		expect(pendingQuestion([...asked, beside, withdrew])).toBeNull();
		expect(questionCarried([...asked, beside, withdrew])).toBe(false);
		expect(closedQuestions([...asked, beside, withdrew])).toEqual([{ toolCallId: "call-1", by: "agent", at: withdrew.at, reason: "Resolved above" }]);
		const newer = { toolCallId: "call-2", question: "Which port?", options: [] };
		expect(pendingQuestion([...asked, beside, { ...withdrew, question: newer }])).toEqual(newer);
		// The next turn beside nothing does not bring it back.
		expect(pendingQuestion([...asked, beside, withdrew, start("c"), end("c", "1.7.0")])).toBeNull();
	});

	it("keeps a parked batch waiting until a turn that reached pi starts after it (H4b-2a)", () => {
		const parked = { calls: [{ toolCallId: "c0", name: "bash", argsHash: "h", gated: true, summary: "bash: ls" }], head: "abc", worktree: "/wt" };
		const waiting = [start("a"), { ...end("a", "1.7.0"), at: "2026-12-12T01:00:00.000Z", parked }];
		expect(pendingApproval(waiting)).toEqual({ ...parked, parkedAt: "2026-12-12T01:00:00.000Z" });
		expect(pendingApproval([...waiting, start("b")])).toBeNull();
		expect(pendingApproval([...waiting, start("b"), { ...end("b", ""), promptSent: false }])).toEqual({ ...parked, parkedAt: "2026-12-12T01:00:00.000Z" });
		expect(pendingApproval([start("a"), end("a", "1.7.0")])).toBeNull();
	});
	it("starts each restarted conversation in its own pi session, and leaves nothing of the old one waiting or held", () => {
		const question = { toolCallId: "call-1", question: "Which one?", options: ["A", "B"] };
		const parked = { calls: [], head: "abc", worktree: "/wt" };
		const restart = (generation: number) => ({ type: "new-conversation" as const, at, generation });
		const asked = [start("a"), { ...end("a", "1.7.0"), question }];
		const stopped = [start("a"), { ...end("a", "1.7.0"), stoppedBy: "user" as const }];
		const waiting = [start("a"), { ...end("a", "1.7.0"), parked }];

		expect(harnessSessionId("t1")).toBe("dev3-t1");
		expect(harnessSessionId("t1", [...asked, restart(1)])).toBe("dev3-t1-1");
		expect(harnessSessionId("t1", [restart(1), start("b"), restart(2), start("c")])).toBe("dev3-t1-2");
		expect(pendingQuestion([...asked, restart(1)])).toBeNull();
		expect(pendingApproval([...waiting, restart(1)])).toBeNull();
		const dir = mkdtempSync(join(tmpdir(), "harness-ledger-"));
		expect(lastRunHeld(stopped, dir)).toBe(true);
		expect(lastRunHeld([...stopped, restart(1)], dir)).toBe(false);
		// What the new conversation itself waits on still counts.
		expect(pendingQuestion([...stopped, restart(1), ...asked])).toEqual(question);
	});

	it("holds interrupted human work ahead of the queue without holding traffic alone", () => {
		const dir = mkdtempSync(join(tmpdir(), "harness-ledger-"));
		const traffic = enqueueInbox(dir, "handoff");
		const review = enqueueInbox(dir, "review", { origin: "user" });
		const steer = enqueueInbox(dir, "follow up", { user: {} });
		const run = { ...start("a"), inbox: [traffic.id], checkpoint: { inputHash: "x", binding: "b", origin: at } };
		expect(lastRunHeld([run], dir)).toBe(false);
		expect(lastRunHeld([{ ...run, inbox: [traffic.id, review.id] }], dir)).toBe(true);
		expect(lastRunHeld([run, { type: "steer", runId: "a", at, inbox: steer.id }], dir)).toBe(true);
	});

	it("knows every session file of the task, from any conversation, and no other task's", () => {
		expect(isHarnessSessionFile("/d/2026-12-12T00-00-00-000Z_dev3-t1.jsonl", "t1")).toBe(true);
		expect(isHarnessSessionFile("/d/2026-12-12T00-00-00-000Z_dev3-t1-3.jsonl", "t1")).toBe(true);
		expect(isHarnessSessionFile("/d/2026-12-12T00-00-00-000Z_dev3-t1-x.jsonl", "t1")).toBe(false);
		expect(isHarnessSessionFile("/d/2026-12-12T00-00-00-000Z_dev3-t12.jsonl", "t1")).toBe(false);
		expect(isHarnessSessionFile("/d/2026-12-12T00-00-00-000Z_other.jsonl", "t1")).toBe(false);
	});
});

describe("version refusal", () => {
	it("compares versions numerically, not as strings", () => {
		expect(compareVersions("1.10.0", "1.9.0")).toBe(1);
		expect(compareVersions("1.7.0", "1.7")).toBe(0);
		expect(compareVersions("1.7.0-beta.1", "1.7.0")).toBe(0);
		expect(compareVersions("0.9.9", "1.0.0")).toBe(-1);
	});

	it("refuses when a newer pi ended a turn here", () => {
		expect(versionRefusal({ piVersion: "1.7.0", sessionVersion: 3, newestLedgerPiVersion: "1.8.0" })).toMatch(
			/pi 1\.8\.0, newer than this dev3's pi 1\.7\.0\. Update dev3 to continue\.$/,
		);
	});

	it("refuses a session header newer than this pi reads", () => {
		expect(versionRefusal({ piVersion: "1.7.0", sessionVersion: 3, sessionHeaderVersion: 4 })).toMatch(/session format 4/);
	});

	it("lets the same or an older pi's conversation continue", () => {
		expect(versionRefusal({ piVersion: "1.7.0", sessionVersion: 3, newestLedgerPiVersion: "1.7.0", sessionHeaderVersion: 3 })).toBeNull();
		expect(versionRefusal({ piVersion: "1.7.0", sessionVersion: 3, newestLedgerPiVersion: "1.5.0", sessionHeaderVersion: 1 })).toBeNull();
		expect(versionRefusal({ piVersion: "1.7.0", sessionVersion: 3 })).toBeNull();
	});

	it("reads the header version from the first line only", () => {
		const dir = mkdtempSync(join(tmpdir(), "harness-header-"));
		const file = join(dir, "s.jsonl");
		writeFileSync(file, `${JSON.stringify({ type: "session", version: 3, id: "x" })}\n{"type":"message"}\n`);
		expect(readSessionHeaderVersion(file)).toBe(3);
		writeFileSync(file, '{"type":"message"}\n');
		expect(readSessionHeaderVersion(file)).toBeUndefined();
		writeFileSync(file, "not json");
		expect(readSessionHeaderVersion(file)).toBeUndefined();
		expect(readSessionHeaderVersion(join(dir, "vanished.jsonl"))).toBeUndefined();
	});
});

describe("replay across an account switch", () => {
	const start = (runId: string, at: string, accountId?: string): LedgerRecord => ({
		type: "run-start", runId, at, pid: 1, instance: "i", ...(accountId ? { route: { accountId, model: null, thinkingLevel: null } } : {}),
	});
	const ms = (at: string) => Date.parse(at);

	it("is null while every run ran on the same account, routed or from before routes", () => {
		expect(accountReplayBoundary([], "a")).toBeNull();
		expect(accountReplayBoundary([start("1", "2026-12-21T10:00:00Z"), start("2", "2026-12-21T11:00:00Z")], "a")).toBeNull();
		expect(accountReplayBoundary([start("1", "2026-12-21T10:00:00Z"), start("2", "2026-12-21T11:00:00Z", "a")], "a")).toBeNull();
	});

	it("ends at the run after the newest one on another account, or now when that run is the newest", () => {
		const records = [start("1", "2026-12-21T10:00:00Z", "a"), start("2", "2026-12-21T11:00:00Z", "b"), start("3", "2026-12-21T12:00:00Z", "a")];
		expect(accountReplayBoundary(records, "a")).toBe(ms("2026-12-21T12:00:00Z"));
		expect(accountReplayBoundary(records.slice(0, 2), "a", 42)).toBe(42);
		// Back on b: a's runs, older and newer, are another account's.
		expect(accountReplayBoundary(records, "b", 42)).toBe(42);
	});

	it("reads runs from before routes as the account the first switch left, and an unstamped one as unknown", () => {
		const legacy = [start("1", "2026-12-21T10:00:00Z")];
		const away: LedgerRecord = { type: "account", at: "2026-12-21T10:30:00Z", accountId: "b", previous: "a" };
		expect(accountReplayBoundary([...legacy, away], "b", 7)).toBe(7);
		expect(accountReplayBoundary([...legacy, away], "a", 7)).toBeNull();
		expect(accountReplayBoundary([...legacy, { ...away, previous: null }], "a", 7)).toBe(7);
	});

	it("ignores a conversation the user restarted", () => {
		const records: LedgerRecord[] = [start("1", "2026-12-21T10:00:00Z", "b"), { type: "new-conversation", at: "2026-12-21T10:30:00Z", generation: 1 }, start("2", "2026-12-21T11:00:00Z", "a")];
		expect(accountReplayBoundary(records, "a")).toBeNull();
	});

	it("strips signed reasoning and signatures from older replies only, keeping their visible text and tool calls", () => {
		const reply = (timestamp: number) => ({
			role: "assistant", timestamp, provider: "openai", model: "gpt-a",
			content: [
				{ type: "thinking", thinking: "", thinkingSignature: "enc", redacted: true },
				{ type: "text", text: "Done", textSignature: "msg_1" },
				{ type: "toolCall", id: "c1", name: "bash", arguments: {}, thoughtSignature: "sig" },
			],
		});
		const user = { role: "user", timestamp: 1, content: "hi" };
		const [kept, old, recent] = stripForeignReplay([user, reply(10), reply(30)], 20);
		expect(kept).toBe(user);
		expect(old.content).toEqual([{ type: "text", text: "Done" }, { type: "toolCall", id: "c1", name: "bash", arguments: {} }]);
		expect(old).toMatchObject({ provider: "openai", model: "gpt-a", timestamp: 10 });
		expect(recent).toEqual(reply(30));
	});
});
