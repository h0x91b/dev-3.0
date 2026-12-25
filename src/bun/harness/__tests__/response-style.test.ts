import { describe, expect, it } from "vitest";
import { responseStyleMessage, responseStyleShown } from "../response-style";
import { HARNESS_RESPONSE_STYLES, type HarnessResponseStyle, RESPONSE_STYLE_MESSAGE_TYPE, responseStyleInstruction } from "../../../shared/harness-response-style";
import { harnessSkillBodyFor, skillBodyFor, type SkillFamily } from "../../../shared/agent-skill-content";

const styleInContext = (level: HarnessResponseStyle) => ({ role: "custom", ...responseStyleMessage(level), timestamp: 1 });

describe("the response style levels", () => {
	it("is byte-stable, so a message already sent re-reads the same", () => {
		for (const level of HARNESS_RESPONSE_STYLES) expect(responseStyleInstruction(level)).toBe(responseStyleInstruction(level));
	});

	it("reaches no terminal agent: their bodies never mention inline blocks or a response style", () => {
		const families: SkillFamily[] = ["claude", "codex", "omp", "pi", "agy", "generic"];
		for (const family of families) {
			for (const body of [skillBodyFor(family, "worktree"), skillBodyFor(family, "shared-folder")]) {
				expect(body).not.toContain("## Inline UI blocks");
				expect(body).not.toContain("## Inline charts and diagrams");
				expect(body).not.toContain("dev3-charts");
				expect(body).not.toContain("echarts");
				expect(body).not.toContain("Response style");
			}
		}
		expect(harnessSkillBodyFor("worktree")).toContain("## Inline charts and diagrams");
	});
});

describe("the response style extension", () => {
	it("reads levels only from its own messages", () => {
		expect(responseStyleShown([{ role: "custom", customType: "dev3.compact-notice", content: responseStyleInstruction("rich"), details: { level: "rich" } }], "rich")).toBe(false);
		expect(responseStyleShown([styleInContext("minimal"), { role: "user", customType: RESPONSE_STYLE_MESSAGE_TYPE }], "minimal")).toBe(true);
	});
});

