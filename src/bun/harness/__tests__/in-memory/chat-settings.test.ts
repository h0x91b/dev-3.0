import { describe, expect, it } from "vitest";
import { scenariosInMemory } from "../fixtures/in-memory";
import type { Turn } from "../fixtures/observed-turn";

const output = scenariosInMemory(["handled-prompt", "composer-commands", "thinking-level", "edit-message"]);

describe("the composer, the thinking level and an edited message", () => {
	it("expands /skill:name from ~/.agents/skills and shows it as typed; /compact summarizes with the instructions and shrinks the next request (H8 item 6)", () => {
		const out = output<{ skillOutcome: string; skillExpanded: boolean; compactOutcome: string; compactError?: string; compactAskedWith: boolean[]; afterMessages: number; transcript: unknown[]; usage: { replies: number; contextTokens: number | null } }>("composer-commands");
		expect(out.skillOutcome).toBe("settled");
		expect(out.skillExpanded).toBe(true);
		expect(out.compactError).toBeUndefined();
		expect(out.compactOutcome).toBe("settled");
		// pi may summarize the history and a split turn's prefix in two calls: each carries the instructions.
		expect(out.compactAskedWith.length).toBeGreaterThan(0);
		expect(out.compactAskedWith).not.toContain(false);
		// Three prompts and replies before it; after it the model reads the summary and the kept tail, not all of them.
		expect(out.afterMessages).toBeLessThan(8);
		expect(out.transcript).toEqual([
			{ role: "user", text: "/skill:demo-skill fix it" },
			{ role: "assistant" },
			{ role: "user", text: "second" },
			{ role: "assistant" },
			{ role: "compaction", tokensBefore: "number" },
			{ role: "user", text: "third" },
			{ role: "assistant" },
		]);
		expect(out.usage.replies).toBe(3);
	});

	it("gives the next turn the skills the composer lists, and resends an unchanged folder's prefix byte for byte", () => {
		type Sent = { system: string; raw: string[]; listed: string[] };
		const { first, unchanged, added, removed } = output<{ skillRefresh: Record<"first" | "unchanged" | "added" | "removed", Sent> }>("composer-commands").skillRefresh;
		const inPrompt = (sent: Sent) => [...sent.system.matchAll(/<name>(.*?)<\/name>/g)].map((match) => match[1]).sort();
		for (const sent of [first, unchanged, added, removed]) expect(inPrompt(sent)).toEqual([...sent.listed].sort());
		expect(added.listed).toEqual(["demo-skill", "late-skill"]);
		expect(added.system).toContain("Edited probe.");
		expect(removed.listed).toEqual(["demo-skill"]);
		expect(unchanged.raw.slice(0, first.raw.length)).toEqual(first.raw);
		// A real change costs the system message alone: the conversation after it is the same.
		expect(added.raw.slice(1, unchanged.raw.length)).toEqual(unchanged.raw.slice(1));
	});

	it("lists a reasoning model's effort levels and sends the task's effort, else the account's default even on a resumed session (H8 item 4)", () => {
		type Effort = { outcome: string; efforts: (string | null)[] };
		const out = output<{ levels: Record<string, string[] | null>; high: Effort; resumed: Effort; plain: Effort }>("thinking-level");
		expect(out.levels).toEqual({ "fake-reasoning": ["off", "minimal", "low", "medium", "high"], "fake-text": null });
		expect(out.high).toEqual({ outcome: "settled", efforts: ["high"] });
		// Same session, no pick: pi would restore "high"; dev3 sends the default instead.
		expect(out.resumed).toEqual({ outcome: "settled", efforts: ["medium"] });
		expect(out.plain).toEqual({ outcome: "settled", efforts: [null] });
	});

	it("lists every effort level pi's Astra takes and sends each one as pi maps it, max included", () => {
		const { astra } = output<{ astra: { levels: string[]; wire: Record<string, string | null> } }>("thinking-level");
		expect(astra.levels).toEqual(["minimal", "low", "medium", "high", "xhigh", "max"]);
		expect(astra.wire).toEqual({ minimal: "low", low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" });
	});

	it("edits the newest message on a branch of its own, keeping earlier requests and the replaced reply's spend (H8 item 8)", () => {
		type Users = { text: string; edited: boolean }[];
		const out = output<{
			stale: { outcome: string; error?: string; promptSent?: boolean; requests: number };
			edited: { outcome: string; promptSent?: boolean };
			afterEdit: Users;
			storedUserTexts: string[];
			carried: { kind: string; provider: string; cost: number }[];
			spentBefore: number;
			spentAfterEdit: number;
			newReplyCost: number;
			secondRaw: string[];
			editedRaw: string[];
			editedMeter: string;
			handled: { outcome: string; promptSent?: boolean; requests: number };
			afterHandled: Users;
			keyless: { outcome: string; error?: string; promptSent?: boolean; requests: number };
			afterKeyless: Users;
			switched: { outcome: string; promptSent?: boolean };
			switchEntries: string[];
			afterSwitch: Users;
			afterNext: Users;
			nextOutcome: string;
		}>("edit-message");
		// Only the newest message: the worker checks under the lock, and nothing reaches the model.
		expect(out.stale).toEqual({ outcome: "error", error: "Only the newest message can be edited", promptSent: false, requests: 0 });
		expect(out.edited).toEqual({ outcome: "settled", promptSent: true });
		expect(out.afterEdit).toEqual([{ text: "one", edited: false }, { text: "two, edited", edited: true }]);
		// Append-only: the replaced message is still in the file, on its own branch.
		expect(out.storedUserTexts).toEqual(["one", "two", "two, edited"]);
		// The request is the earlier one up to the replaced message (review 2662): same bytes, meter line included.
		const at = out.secondRaw.findIndex((message) => message.includes('"text":"two"'));
		expect(at).toBeGreaterThan(0);
		expect(out.editedRaw.slice(0, at)).toEqual(out.secondRaw.slice(0, at));
		// The replaced reply's spend is carried onto the new branch: /usage and the meter still count it.
		expect(out.carried[0]).toEqual({ kind: "dev3-edit", provider: "fake", cost: out.spentBefore / 2 });
		expect(out.spentAfterEdit).toBeCloseTo(out.spentBefore + out.newReplyCost, 10);
		expect(out.editedMeter).toBe("[dev3 meter] message 2 · call 1 · context 25 of 128k tokens (0%)");
		const kept = [{ text: "one", edited: false }, { text: "two, edited", edited: true }];
		// A command an extension handled did run, like a plain send of it, and the conversation it edited stays (review 2683 W1, N2).
		expect(out.handled).toEqual({ outcome: "settled", promptSent: true, requests: 0 });
		expect(out.afterHandled).toEqual(kept);
		// pi's preflight failed after the branch: not sent, and the message it meant to replace is still there (W1).
		expect(out.keyless).toMatchObject({ outcome: "error", promptSent: false, requests: 0 });
		expect(out.keyless.error).toMatch(/keyless/i);
		expect(out.afterKeyless).toEqual(kept);
		// A model and effort switch lands between the marker and the message, and the message still reads as edited (W2).
		expect(out.switchEntries).toEqual(expect.arrayContaining(["thinking_level_change"]));
		expect(out.switched).toEqual({ outcome: "settled", promptSent: true });
		expect(out.afterSwitch).toEqual([{ text: "one", edited: false }, { text: "two, deeper", edited: true }]);
		expect(out.nextOutcome).toBe("settled");
		expect(out.afterNext).toEqual([{ text: "one", edited: false }, { text: "two, deeper", edited: true }, { text: "three", edited: false }]);
	});

	it("restores the old branch when an edit is stopped before its message lands, and still ends the turn if that fails (review 2683 D2, D3)", () => {
		const { stop: out } = output<{ stop: {
			landed: { outcome: string; promptSent?: boolean; requests: number };
			afterLanded: string[];
			stopped: { outcome: string; promptSent?: boolean; requests: number };
			afterStop: string[];
			failed: { outcome: string; promptSent?: boolean; error?: string };
			undone: number;
		} }>("edit-message");
		// A stop during an input hook does not keep pi from starting the run: the edited message lands, unanswered.
		expect(out.landed).toEqual({ outcome: "aborted", promptSent: true, requests: 0 });
		expect(out.afterLanded).toEqual(["one", "two, landed"]);
		// Stopped and then refused by the preflight: never landed, so not sent, and the message it meant to replace is back.
		expect(out.stopped).toEqual({ outcome: "aborted", promptSent: false, requests: 0 });
		expect(out.afterStop).toEqual(["one", "two, landed"]);
		// The session file refuses the restore's append: the turn resolves anyway and says why.
		expect(out.failed.outcome).toBe("error");
		expect(out.failed.error).toMatch(/keyless/i);
		expect(out.failed.error).toMatch(/could not restore the earlier message/);
		expect(out.undone).toBe(1);
	});

	it("runs a subagent at its route's effort, or its model's default, and never at its parent's (H13b)", () => {
		const { subagents } = output<{ subagents: { outcome: string; childEfforts: string[]; started: string[]; childFiles: number } }>("thinking-level");
		expect(subagents.outcome).toBe("settled");
		expect(subagents.childEfforts).toEqual(["fake-reasoning:high", "fake-reasoning:medium"]);
		expect(subagents.started).toEqual([":sub:1", ":sub:2"]);
		expect(subagents.childFiles).toBe(2);
	});

	it("resolves a prompt an extension command handles with no run and no model request", () => {
		const turn = output<Turn>("handled-prompt");
		expect(turn.result.outcome).toBe("settled");
		expect(turn.events).toEqual({});
		expect(turn.requests).toEqual([]);
	});
});
