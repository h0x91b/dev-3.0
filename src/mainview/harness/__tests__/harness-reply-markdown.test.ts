import { describe, expect, it } from "vitest";
import type { HarnessTranscriptMessage } from "../../../shared/harness-conversation";
import { replyMarkdown, replyTurns, turnMarkdown } from "../../../shared/harness-reply-markdown";

const RICH = "## Plan\n\n1. Read `README.md`\n   - nested *item*\n\n```ts\nfunction answer() {\n\treturn 6 * 7;   \n}\n```\n\n| Step | State |\n| --- | --- |\n| read | done |\n\nSee [the docs](https://example.com/docs).  \nnext line.";

const user = (id: string, at: string, over: Partial<Extract<HarnessTranscriptMessage, { role: "user" }>> = {}): HarnessTranscriptMessage => ({ id, role: "user", text: id, at, ...over });
const reply = (id: string, at: string, blocks: Extract<HarnessTranscriptMessage, { role: "assistant" }>["blocks"], over: Partial<Extract<HarnessTranscriptMessage, { role: "assistant" }>> = {}): HarnessTranscriptMessage => ({ id, role: "assistant", at, blocks, ...over });
const text = (value: string) => ({ kind: "text" as const, text: value });

describe("replyMarkdown", () => {
	it("returns a single text block byte for byte: fences, tabs, trailing spaces, tables and links", () => {
		expect(replyMarkdown([text(RICH)])).toBe(RICH);
		expect(replyMarkdown([text("\n  indented first line\n\n")])).toBe("\n  indented first line\n\n");
	});

	it("drops thoughts and tool calls and joins the pieces they split by one blank line, in order", () => {
		const blocks = [
			{ kind: "thinking" as const, text: "private reasoning" },
			text("Let me look.\n"),
			{ kind: "tool" as const, id: "c1", name: "bash", args: { command: "echo secret-output" }, result: { text: "secret-output", isError: false } },
			text("\n\nFound it:\n\n```sh\nls\n```\n"),
			{ kind: "thinking" as const, text: "more" },
			text("\nDone."),
		];
		expect(replyMarkdown(blocks)).toBe("Let me look.\n\nFound it:\n\n```sh\nls\n```\n\nDone.");
	});

	it("is empty for a reply of tools and thoughts alone, and ignores blank text blocks", () => {
		expect(replyMarkdown([{ kind: "thinking", text: "hm" }, text("   \n"), { kind: "tool", id: "c", name: "bash", args: {} }])).toBe("");
	});
});

describe("replyTurns", () => {
	it("groups a run's messages across tool steps and steers, footed at its last message", () => {
		const messages = [
			user("u1", "2026-12-21T10:00:00.000Z"),
			reply("a1", "2026-12-21T10:00:01.000Z", [text("first")]),
			user("steer", "2026-12-21T10:00:02.000Z", { steered: true }),
			reply("a2", "2026-12-21T10:00:03.000Z", [text("second")]),
			user("u2", "2026-12-21T10:01:00.000Z"),
			reply("a3", "2026-12-21T10:01:01.000Z", [text("third")]),
		];
		const starts = new Map([
			["run-1", "2026-12-21T10:00:00.000Z"],
			["run-2", "2026-12-21T10:01:00.000Z"],
		]);
		const turns = replyTurns(messages, starts, null);
		expect([...turns.entries()]).toEqual([
			[3, [1, 3]],
			[5, [5]],
		]);
		expect(turnMarkdown(messages, turns.get(3) as number[])).toBe("first\n\nsecond");
	});

	it("has no copy for the running turn yet", () => {
		const messages = [user("u1", "2026-12-21T10:00:00.000Z"), reply("a1", "2026-12-21T10:00:01.000Z", [text("half")])];
		expect(replyTurns(messages, new Map([["run-1", "2026-12-21T10:00:00.000Z"]]), "run-1").size).toBe(0);
	});

	it("groups a history with no ledger by the user's prompts, a steer included in its turn", () => {
		const messages = [user("u1", ""), reply("a1", "", [text("one")]), user("s", "", { steered: true }), reply("a2", "", [text("two")]), user("u2", ""), reply("a3", "", [text("three")])];
		expect([...replyTurns(messages, new Map(), null).entries()]).toEqual([
			[3, [1, 3]],
			[5, [5]],
		]);
	});

	it("leaves out a failed attempt a later message of the same turn retried, but keeps a turn's own last failure", () => {
		const messages = [user("u1", ""), reply("a1", "", [text("partial")], { error: "overloaded" }), reply("a2", "", [text("retried")]), user("u2", ""), reply("a3", "", [text("cut")], { error: "network" })];
		const turns = replyTurns(messages, new Map(), null);
		expect(turns.get(2)).toEqual([2]);
		expect(turns.get(4)).toEqual([4]);
	});
});
