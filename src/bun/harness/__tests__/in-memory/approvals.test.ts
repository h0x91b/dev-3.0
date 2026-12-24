import { describe, expect, it } from "vitest";
import { scenariosInMemory } from "../fixtures/in-memory";
import type { HarnessParkedCall } from "../../../../shared/harness-conversation";
import { FAKE_PARK_COMMAND } from "../fixtures/fake-openai";

const output = scenariosInMemory(["approvals", "live-approvals"]);

describe("parked and live approvals", () => {
	type ParkOut = {
		parked: HarnessParkedCall[];
		parkedOutcome: string;
		parkedRequests: number;
		parkedToolResults: string[];
		ranWhileParked: number;
		ranAfter: number;
		lastText: string;
		requests: number;
		parkedAgain: unknown;
		approval: { role: string; decision: string; parked: string[]; blocks: { name: string; id: string; result?: { text: string; isError: boolean; durationMs?: number; exitCode?: number } }[] } | null;
	};
	const parkOut = () => output<{ off: { parked: unknown; ran: number }; run: ParkOut; deny: ParkOut; changed: ParkOut; unknown: Record<string, unknown> }>("approvals");

	it("never asks while approvals are off: the command runs at once (H4b-2a)", () => {
		expect(parkOut().off).toEqual({ parked: null, ran: 1 });
	});

	it("parks a batch with a call that can change things, runs none of it, and stops after one request", () => {
		const out = parkOut().run;
		expect(out.parked.map(({ name, gated, summary }) => ({ name, gated, summary }))).toEqual([
			{ name: "bash", gated: true, summary: `bash: ${FAKE_PARK_COMMAND}` },
			{ name: "read", gated: false, summary: "read: README.md" },
		]);
		expect(out.parked.every((call) => /^[0-9a-f]{64}$/.test(call.argsHash))).toBe(true);
		expect(out.parkedOutcome).toBe("settled");
		expect(out.parkedRequests).toBe(1);
		expect(out.ranWhileParked).toBe(0);
		expect(out.parkedToolResults.every((line) => line.includes("(error)"))).toBe(true);
	});

	it("runs an approved batch once, through the worker's own tools, and tells the model its output", () => {
		const out = parkOut().run;
		expect(out.ranAfter).toBe(1);
		expect(out.requests).toBe(1);
		expect(out.parkedAgain).toBeNull();
		expect(out.lastText).toContain("dev3 ran them for you");
		expect(out.lastText).toContain("contract worktree");
		expect(out.approval).toMatchObject({ role: "approval", decision: "run", parked: out.parked.map((call) => call.toolCallId) });
		expect(out.approval?.blocks.map((block) => [block.name, block.id, block.result?.isError])).toEqual([
			["bash", `${out.parked[0].toolCallId}:approved`, false],
			["read", `${out.parked[1].toolCallId}:approved`, false],
		]);
		// pi's own time for each approved call, stored in dev3's approval message and read back with it.
		expect(out.approval?.blocks.map((block) => [typeof block.result?.durationMs, block.result?.exitCode])).toEqual([
			["number", 0],
			["number", undefined],
		]);
	});

	it.each(["deny", "changed"] as const)("never runs a batch the user declined or whose calls no longer match: %s", (decision) => {
		const out = parkOut()[decision];
		expect(out.ranWhileParked).toBe(0);
		expect(out.ranAfter).toBe(0);
		expect(out.approval).toMatchObject({ decision, blocks: [] });
		expect(out.lastText).toContain(decision === "deny" ? "did not approve" : "no longer match");
	});

	it("never offers a call pi cut at the token limit, and a forged Run of it runs nothing (review 2577 W1)", () => {
		const out = output<{ length: Record<string, unknown> }>("approvals").length;
		expect(out).toEqual({ parked: null, ran: 0, calls: 2, forgedOutcome: "settled", forgedRan: 0, forgedDecision: "changed" });
	});

	it("parks the calls of a message that stopped plainly, which pi would run (review 2577 W1)", () => {
		expect(output<{ stop: unknown }>("approvals").stop).toEqual({ parked: ["bash", "read"], ran: 0, requests: 1 });
	});

	it("keeps a parked batch when pi fails a sibling before any hook (review 2576 B1, approvals)", () => {
		expect(parkOut().unknown).toEqual({ parked: ["bash", "read", "read_file_that_does_not_exist"], requests: 1, ran: 0, ghost: false, stoppedShown: false });
	});

	type LiveOut = { asked: string[][]; closed: string[]; outcome: string; stopCause: string | null; parked: string[] | null; ran: number; ghost: boolean; requests: number; lastText: string; declined: number };
	const liveOut = () => output<Record<"run" | "switched" | "deny" | "unanswered" | "stopped" | "rewritten", LiveOut>>("live-approvals");

	it("blocks an approved call an extension rewrote before it ran, live and parked (review 2590 W1)", () => {
		expect(liveOut().rewritten).toMatchObject({ asked: [["bash*", "read"], ["bash*"]], closed: ["run", "deny"], outcome: "settled", ran: 0, changed: 1, rewritten: false, lastText: "done" });
		expect(output<{ rewritten: unknown }>("approvals").rewritten).toEqual({ outcome: "settled", ran: 0, rewritten: false, results: ["bash:not-run", "read:done"] });
	});

	it("runs a batch the user approves inside the turn, and asks again for the next one (H4b-2b)", () => {
		expect(liveOut().run).toEqual({ asked: [["bash*", "read"], ["bash*"]], closed: ["run", "deny"], outcome: "settled", stopCause: null, parked: null, ran: 1, ghost: false, requests: 3, lastText: "done", declined: 1 });
	});

	it("changes both ways mid-turn without releasing the pending call, then runs the next batch under bypass", () => {
		expect(liveOut().switched).toMatchObject({ asked: [["bash*", "read"]], closed: ["deny"], outcome: "settled", ran: 0, ghost: true, requests: 3, declined: 2 });
	});

	it("runs nothing the user declines inside the turn, and the agent goes on", () => {
		expect(liveOut().deny).toEqual({ asked: [["bash*", "read"], ["bash*"]], closed: ["deny", "deny"], outcome: "settled", stopCause: null, parked: null, ran: 0, ghost: false, requests: 3, lastText: "done", declined: 3 });
	});

	it("parks a batch nobody answered in time, ignores a wrong hash and a late answer, and is not idle meanwhile", () => {
		expect(liveOut().unanswered).toMatchObject({ asked: [["bash*", "read"]], closed: ["parked"], outcome: "settled", stopCause: null, parked: ["bash", "read"], ran: 0, ghost: false, requests: 1, declined: 0 });
	});

	it("parks what it asked when the turn is stopped meanwhile", () => {
		expect(liveOut().stopped).toMatchObject({ asked: [["bash*", "read"]], closed: ["parked"], outcome: "aborted", parked: ["bash", "read"], ran: 0, ghost: false });
	});
});
