import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { flushFailureCounts } from "../../failure-counts";
import { DENIED_REASON } from "../approvals";
import { AddedTextCounts, countToolOutcome, toolFailure } from "../failure-watch";
import { userAbortedResult } from "../tool-abort";

let home: string;
beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "dev3-failures-"));
	vi.stubEnv("DEV3_HOME", home);
});
afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(home, { recursive: true, force: true });
});
const error = (text: string) => ({ isError: true, content: [{ type: "text", text }], details: {} });

it("tells dev3's refusals, normal results included, from the user's no and the agent's own failed command", () => {
	expect(toolFailure("context_fold", { content: [], details: { refused: ["too long"] } })).toBe("refused");
	expect(toolFailure("context_edit", { content: [], details: { drafts: [], refused: ["too long"] } })).toBe("partly-refused");
	expect(toolFailure("task_watch", error("task_watch list: dev3 did not answer in time"))).toBe("no-answer");
	expect(toolFailure("bash", error("dev3 lost this command and stopped it: its exit code is unknown."))).toBe("lost");
	expect(toolFailure("bash", error("Command exited with code 127"))).toBeNull();
	expect(toolFailure("bash", error(DENIED_REASON))).toBeNull();
	expect(toolFailure("subagent", userAbortedResult("half"))).toBeNull();
});

it("writes fixed words and sizes only, whatever the tool, the message or the section is called", () => {
	countToolOutcome("mcp__acme__secret_tool", error("cannot open /Users/jane/acme"));
	countToolOutcome("subagent", error("subagent: acme-secret is no role"));
	const texts = new AddedTextCounts(() => []);
	const note = { role: "custom", customType: "dev3.question-note", content: "[dev3] acme secret?" };
	texts.message(note);
	texts.message(note);
	texts.message({ role: "custom", customType: "acme.secret", content: "acme" });
	texts.message({ role: "system", sections: { acme_secret: "acme rules" } });
	texts.message({ role: "user", content: "acme: the user's own words" });
	flushFailureCounts();
	const dir = join(home, "failure-counts");
	const file = readdirSync(dir).map((name) => readFileSync(join(dir, name), "utf8")).join("");
	expect(JSON.parse(file).n).toEqual({ "tool|extension-or-mcp|failed": [1], "tool|subagent|refused": [1], "text|question-note": [2, 38, 1], "text|section-other": [1, 10, 0] });
});
