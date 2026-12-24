import { describe, expect, it } from "vitest";
import { countModel } from "../context-tokens";
import { bringsResult, delegationDue, diggingOf, diggingThreshold, LARGE_CHAT, largeChatDue, readsOnly } from "../delegation";
import { commandOpening } from "../command-state";
import { STAMP_ENTRY_TYPE, stampOf } from "../meter";
import { subagentOpening } from "../subagents";

type Entry = Parameters<typeof diggingOf>[0][number];
const TURN = 1_000;
const stamp = (delegate?: string, turnAt = TURN): Entry => ({ type: "custom", customType: STAMP_ENTRY_TYPE, data: { text: "time", day: "2026-12-24", turnAt, ...(delegate ? { delegate } : {}) } });
const reply = (name: string, args: unknown = {}, stopReason = "toolUse"): Entry => ({ type: "message", message: { role: "assistant", stopReason, content: [{ type: "toolCall", id: "c", name, arguments: args }] } });
const result = (words = 1_000): Entry => ({ type: "message", message: { role: "toolResult", toolCallId: "c", content: [{ type: "text", text: "word ".repeat(words) }] } });
const dig = (...branch: Entry[]) => diggingOf(branch, TURN, stampOf, countModel(null));

describe("whether a command only looks things up", () => {
	it.each(["rg -n 'a|b; c' src", "cd /x && FOO=1 git log --oneline", "git -C /x show HEAD", "for f in *.md; do cat $f; done", "GH_TOKEN=x gh pr view 1", "sed -n 1,20p a.ts", "/usr/bin/grep x y", "rtk grep x", "dev3 conversations search x"])("counts %s", (command) => {
		expect(readsOnly(command)).toBe(true);
	});

	it.each(["bun run test | tail -50", "git push", "git commit -m x", "dev3 peek seq:1", "echo cat", "python3 build.py", ""])("does not count %s", (command) => {
		expect(readsOnly(command)).toBe(false);
	});
});

describe("this turn's digging", () => {
	it("adds up search and read results alone, and nothing of an earlier turn", () => {
		const one = dig(stamp(), reply("read"), result()).tokens;
		expect(one).toBeGreaterThan(900);
		expect(dig(stamp(undefined, 5), reply("read"), result(), stamp(), reply("bash", { command: "rg x" }), result(), stamp(), reply("bash", { command: "bun run build" }), result(), stamp(), reply("edit"), result()).tokens).toBe(one);
		expect(dig(stamp(undefined, 5), reply("read"), result()).tokens).toBe(0);
	});

	it("knows a subagent was asked for, and a hint only once its call was answered", () => {
		expect(dig(stamp(), reply("subagent"))).toMatchObject({ delegated: true, hinted: false });
		expect(dig(stamp("H"), reply("read", {}, "error"))).toMatchObject({ hinted: false });
		expect(dig(stamp("H"), reply("read", {}, "error"), stamp("H"), reply("read"), stamp())).toMatchObject({ hinted: true });
	});

	it.each([[LARGE_CHAT - 1, 20_000], [LARGE_CHAT, 10_000]])("in a chat of %i tokens is due at %i, once, and never after a subagent", (chat, threshold) => {
		expect(diggingThreshold(chat)).toBe(threshold);
		const at = { tokens: threshold, delegated: false, hinted: false, answered: true };
		expect([at, { ...at, tokens: threshold - 1 }, { ...at, delegated: true }, { ...at, hinted: true }].map((digging) => delegationDue(digging, chat))).toEqual([true, false, false, false]);
	});

	it("tells a turn that only brings a result from one somebody asks in", () => {
		expect([subagentOpening("sub-1"), `${commandOpening("cmd-1")}: exit code 0`].map(bringsResult)).toEqual([true, true]);
		expect(["Why did [dev3] Subagent sub-1 end?", "[dev3] The user answered"].map(bringsResult)).toEqual([false, false]);
	});

	it("opens a turn of a large chat until its first call is answered", () => {
		const start = dig(stamp(undefined, 5), reply("read"), result());
		expect([largeChatDue(start, LARGE_CHAT - 1), largeChatDue(start, LARGE_CHAT)]).toEqual([false, true]);
		expect(largeChatDue(dig(stamp(), reply("read", {}, "error")), LARGE_CHAT)).toBe(true);
		expect(largeChatDue(dig(stamp(), reply("read")), LARGE_CHAT)).toBe(false);
	});
});
