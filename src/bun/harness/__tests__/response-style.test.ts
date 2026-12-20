import { describe, expect, it } from "vitest";
import { responseStyleExtension, responseStyleInContext, responseStyleMessage } from "../response-style";
import {
	DEFAULT_HARNESS_RESPONSE_STYLE,
	HARNESS_RESPONSE_STYLES,
	harnessResponseStyle,
	harnessResponseStyleSetting,
	type HarnessResponseStyle,
	RESPONSE_STYLE_MESSAGE_TYPE,
	responseStyleInstruction,
} from "../../../shared/harness-response-style";
import { harnessSkillBodyFor, leanSkillBodyFor, skillBodyFor, type SkillFamily } from "../../../shared/agent-skill-content";

type Handler = (event: unknown, ctx: unknown) => unknown;

/** What the extension adds beside a run's first message, given the messages the model sees now. */
function injected(level: HarnessResponseStyle, context: unknown[]): unknown {
	const handlers: Record<string, Handler> = {};
	const factory = responseStyleExtension(level) as unknown as (pi: { on: (event: string, handler: Handler) => void }) => void;
	factory({ on: (event, handler) => (handlers[event] = handler) });
	return handlers.before_agent_start({}, { sessionManager: { buildSessionProjection: () => ({ messages: context }) } });
}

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
				expect(body).not.toContain("Response style");
			}
		}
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

	it("sends it again when a compaction summarised the last one away", () => {
		const summary = { role: "compactionSummary", summary: "earlier work" };
		expect(injected("minimal", [summary, user])).toEqual({ message: responseStyleMessage("minimal") });
	});

	it("reads levels only from its own messages", () => {
		expect(responseStyleInContext([{ role: "custom", customType: "dev3.compact-notice", details: { level: "rich" } }])).toBeNull();
		expect(responseStyleInContext([styleInContext("minimal"), { role: "user", customType: RESPONSE_STYLE_MESSAGE_TYPE }])).toBe("minimal");
	});
});
