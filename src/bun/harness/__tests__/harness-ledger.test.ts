import { appendFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { appendLedger, harnessSessionId, LEDGER_FILE, lastRunHeld, legacyQuestion, pendingApproval, readLedger, unfinishedRuns } from "../ledger";
import { stripForeignReplay } from "../account-replay";
import { versionRefusal } from "../versions";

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

	it("finds turns that started and never ended", () => {
		expect(unfinishedRuns([start("a"), end("a", "1.7.0"), start("b"), start("c"), end("c", "1.7.0")])).toEqual(["b"]);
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
		expect(legacyQuestion([...asked, restart(1)])).toBeNull();
		expect(pendingApproval([...waiting, restart(1)])).toBeNull();
		const dir = mkdtempSync(join(tmpdir(), "harness-ledger-"));
		expect(lastRunHeld(stopped, dir)).toBe(true);
		expect(lastRunHeld([...stopped, restart(1)], dir)).toBe(false);
		// What the new conversation itself waits on still counts.
		expect(legacyQuestion([...stopped, restart(1), ...asked])).toMatchObject(question);
	});
});

describe("version refusal", () => {
	it("refuses when a newer pi ended a turn here", () => {
		expect(versionRefusal({ piVersion: "1.7.0", sessionVersion: 3, newestLedgerPiVersion: "1.8.0" })).toMatch(
			/pi 1\.8\.0, newer than this dev3's pi 1\.7\.0\. Update dev3 to continue\.$/,
		);
	});

	it("refuses a session header newer than this pi reads", () => {
		expect(versionRefusal({ piVersion: "1.7.0", sessionVersion: 3, sessionHeaderVersion: 4 })).toMatch(/session format 4/);
	});
});

describe("replay across an account switch", () => {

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
