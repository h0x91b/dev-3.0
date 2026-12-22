import { describe, expect, it } from "vitest";
import { responseStyleExtension, responseStyleMessage, responseStyleShown, runAsksAgain } from "../response-style";
import {
	DEFAULT_HARNESS_RESPONSE_STYLE,
	HARNESS_RESPONSE_STYLES,
	harnessResponseStyle,
	harnessResponseStyleSetting,
	type HarnessResponseStyle,
	RESPONSE_STYLE_MESSAGE_TYPE,
	responseStyleInstruction,
	responseStyleReminder,
} from "../../../shared/harness-response-style";
import { harnessSkillBodyFor, leanSkillBodyFor, skillBodyFor, type SkillFamily } from "../../../shared/agent-skill-content";

type Handler = (event: unknown, ctx: unknown) => unknown;

/** The extension's handlers over a fake session; `sent` collects what it steers. */
function loaded(level: HarnessResponseStyle, context: unknown[], branch: unknown[] = []) {
	const handlers: Record<string, Handler> = {};
	const sent: { message: unknown; options: unknown }[] = [];
	const factory = responseStyleExtension(level) as unknown as (pi: { on: (event: string, handler: Handler) => void; sendMessage: (message: unknown, options: unknown) => void }) => void;
	factory({ on: (event, handler) => (handlers[event] = handler), sendMessage: (message, options) => sent.push({ message, options }) });
	const ctx = { sessionManager: { buildSessionProjection: () => ({ messages: context }), getBranch: () => branch } };
	return { start: () => handlers.before_agent_start({}, ctx), compacted: (willRetry = false) => handlers.session_compact({ willRetry }, ctx), sent };
}

/** What the extension adds beside a run's first message, given the messages the model sees now. */
const injected = (level: HarnessResponseStyle, context: unknown[]): unknown => loaded(level, context).start();

const styleInContext = (level: HarnessResponseStyle) => ({ role: "custom", ...responseStyleMessage(level), timestamp: 1 });
const user = { role: "user", content: [{ type: "text", text: "hi" }] };

describe("the response style levels", () => {
	it("each level injects its own text, and only the level differs in the header", () => {
		const texts = HARNESS_RESPONSE_STYLES.map((level) => (injected(level, []) as { message: { content: string } }).message.content);
		expect(new Set(texts).size).toBe(3);
		expect(texts[0]).toContain("Response style: Minimal");
		expect(texts[1]).toContain("Response style: Balanced");
		expect(texts[2]).toContain("Response style: Rich");
		expect(texts[1]).toContain("Prefer native dev3 inline UI over Markdown");
		expect(texts[0]).toContain("prefers text");
		expect(texts[2]).toContain("Lead with native dev3 inline UI");
	});

	it.each(["balanced", "rich"] as const)("%s has the agent check for a chart before it answers, and says when not to draw one", (level) => {
		const text = responseStyleInstruction(level);
		const check = text.split("\n\n").find((part) => part.startsWith("Before you answer")) ?? "";
		for (const trigger of ["three or more comparable values", "a trend", "a comparison across categories", "a distribution", "proportions", "progress over several observations", "without being asked", "cleanup"]) expect(check).toContain(trigger);
		expect(check).toMatch(/`echarts` chart instead of a table or list/);
		expect(check).toMatch(/dependencies, branching.*`mermaid` diagram/);
		const limits = text.split("\n\n").find((part) => part.startsWith("Do not chart")) ?? "";
		for (const no of ["one or two numbers", "routine status", "acknowledgement", "never invent", "not a table or prose repeating them"]) expect(limits).toContain(no);
		// The block list must not claim the same numbers: that is what kept agents on tables.
		expect(text).not.toMatch(/before\/after results|comparisons,|counts, percentages/);
	});

	it("Minimal keeps the user's text preference: a chart only on request, and none of the proactive rule", () => {
		const text = responseStyleInstruction("minimal");
		expect(text).toMatch(/only when the user asks for one or the data cannot be read as text\.$/);
		expect(text).not.toMatch(/without being asked|Before you answer|three or more/);
		expect(responseStyleReminder("minimal")).not.toMatch(/chart|echarts|mermaid/);
	});

	it("is byte-stable, so a message already sent re-reads the same", () => {
		for (const level of HARNESS_RESPONSE_STYLES) expect(responseStyleInstruction(level)).toBe(responseStyleInstruction(level));
	});

	it("falls back to Balanced for anything unknown, and stores nothing for it", () => {
		expect(DEFAULT_HARNESS_RESPONSE_STYLE).toBe("balanced");
		expect(harnessResponseStyle(undefined)).toBe("balanced");
		expect(harnessResponseStyle("loud")).toBe("balanced");
		expect(harnessResponseStyle("rich")).toBe("rich");
		expect(harnessResponseStyleSetting("balanced")).toBeUndefined();
		expect(harnessResponseStyleSetting("nonsense")).toBeUndefined();
		expect(harnessResponseStyleSetting("minimal")).toBe("minimal");
	});

	it("never puts a level's text into the system prompt, which stays the same whatever the level", () => {
		const body = harnessSkillBodyFor("worktree");
		for (const level of HARNESS_RESPONSE_STYLES) expect(body).not.toContain(responseStyleInstruction(level));
		expect(body).toContain("[dev3] Response style");
	});

	it("reaches no terminal agent: their bodies never mention inline blocks or a response style", () => {
		const families: SkillFamily[] = ["claude", "codex", "omp", "pi", "agy", "generic"];
		for (const family of families) {
			for (const body of [skillBodyFor(family, "worktree"), skillBodyFor(family, "shared-folder"), leanSkillBodyFor(family, "worktree")]) {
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
	it("sends the level when the context has none: a conversation's first run", () => {
		expect(injected("balanced", [user])).toEqual({
			message: { customType: RESPONSE_STYLE_MESSAGE_TYPE, content: responseStyleInstruction("balanced"), display: false, details: { level: "balanced" } },
		});
	});

	it("sends nothing while the newest style in context is the level", () => {
		expect(injected("rich", [styleInContext("balanced"), user, styleInContext("rich"), user])).toBeUndefined();
	});

	it("sends the new level once it changed, and reads only the newest one", () => {
		expect(injected("rich", [styleInContext("rich"), user, styleInContext("minimal")])).toEqual({ message: responseStyleMessage("rich") });
	});

	it("tells a chat from an older build the new words once, and nothing on the runs after", () => {
		const older = { ...styleInContext("balanced"), content: "[dev3] Response style: Balanced. An older build's words." };
		expect(injected("balanced", [older, user])).toEqual({ message: responseStyleMessage("balanced") });
		expect(injected("balanced", [older, user, styleInContext("balanced"), user])).toBeUndefined();
	});

	it("sends it again when a compaction summarised the last one away", () => {
		const summary = { role: "compactionSummary", summary: "earlier work" };
		expect(injected("minimal", [summary, user])).toEqual({ message: responseStyleMessage("minimal") });
	});

	it("reads levels only from its own messages", () => {
		expect(responseStyleShown([{ role: "custom", customType: "dev3.compact-notice", content: responseStyleInstruction("rich"), details: { level: "rich" } }], "rich")).toBe(false);
		expect(responseStyleShown([styleInContext("minimal"), { role: "user", customType: RESPONSE_STYLE_MESSAGE_TYPE }], "minimal")).toBe(true);
	});

	it("sends it again when a context edit kept the level but replaced the words", () => {
		const edited = { ...styleInContext("rich"), content: "[note omitted]" };
		expect(injected("rich", [edited, user])).toEqual({ message: responseStyleMessage("rich") });
		const asParts = { ...styleInContext("rich"), content: [{ type: "text", text: responseStyleInstruction("rich") }] };
		expect(injected("rich", [asParts, user])).toBeUndefined();
	});
});

describe("the response style after pi's own compaction inside a run", () => {
	const toolResult = { type: "message", message: { role: "toolResult" } };
	const finished = { type: "message", message: { role: "assistant" } };
	const compaction = { type: "compaction" };
	const summary = { role: "compactionSummary", summary: "earlier work" };

	it("steers the style back when the summary took it and the run asks the model again", () => {
		const { compacted, sent } = loaded("minimal", [summary, user], [toolResult, compaction]);
		compacted();
		expect(sent).toEqual([{ message: responseStyleMessage("minimal"), options: { deliverAs: "steer" } }]);
	});

	it("steers it before an overflowed reply is retried, whatever came last", () => {
		const { compacted, sent } = loaded("rich", [summary], [finished, compaction]);
		compacted(true);
		expect(sent).toHaveLength(1);
	});

	it("leaves it to the next run after a finished reply: a steer would cost a call that answers only the style", () => {
		const { compacted, sent } = loaded("rich", [summary], [toolResult, finished, compaction]);
		compacted();
		expect(sent).toEqual([]);
	});

	it("sends nothing when the style survived the compaction", () => {
		const { compacted, sent } = loaded("balanced", [summary, styleInContext("balanced"), user], [toolResult, compaction]);
		compacted();
		expect(sent).toEqual([]);
	});

	it("knows which compactions leave the run going", () => {
		expect(runAsksAgain([toolResult, compaction], false)).toBe(true);
		expect(runAsksAgain([finished, compaction], false)).toBe(false);
		expect(runAsksAgain([finished, compaction], true)).toBe(true);
		expect(runAsksAgain([finished, { type: "custom_message" }, compaction], false)).toBe(true);
		expect(runAsksAgain([], false)).toBe(false);
	});
});

describe("the reminder on each meter line", () => {
	it("says in one short clause per level what to do, not just its name", () => {
		expect(HARNESS_RESPONSE_STYLES.map(responseStyleReminder)).toEqual([
			"reply style Minimal: prose and Markdown by default, inline UI only where it is clearly better than text",
			"reply style Balanced: dev3 inline UI for structured info, echarts when the point is a pattern in 3+ values, mermaid for branching, prose to explain",
			"reply style Rich: lead with dev3 inline UI, echarts first when the point is a pattern in 3+ values, mermaid for branching",
		]);
	});
});
