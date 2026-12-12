import { describe, expect, it } from "vitest";
import { promptSegments } from "../../shared/agent-envelope-segments";
import { wrapAgentMessage, wrapExternalSenderMessage, wrapPrStatusMessage } from "../../shared/agent-message-envelope";

const source = {
	taskId: "c4c4a2ec-0000-4000-8000-000000000000",
	seq: 2526,
	title: "Coordinate <the> GUI & move",
	role: "coordinator",
	agent: { kind: "pane", paneId: "%1" },
} as unknown as Parameters<typeof wrapAgentMessage>[1];

describe("promptSegments", () => {
	it("reads back what wrapAgentMessage wrote: sender, title, role, subject and body", () => {
		const text = wrapAgentMessage("Line one\n\nLine <two>", source, "proj", "go H4b");
		expect(promptSegments(text)).toEqual([
			{
				kind: "agent-message",
				fromTask: "<seq:2526>",
				fromTitle: "Coordinate <the> GUI & move",
				fromRole: "coordinator",
				fromSender: null,
				subject: "go H4b",
				body: "Line one\n\nLine <two>",
			},
		]);
	});

	it("splits a burst and its trailer into each message and the plain text around them", () => {
		const one = wrapAgentMessage("first", source, "proj", "a");
		const two = wrapExternalSenderMessage("second", { id: "ci-bot", label: "CI bot", messageId: "m1" }, "b");
		const segments = promptSegments(`${one}\n\n${two}\n\nBoard snapshot: 3 tasks`);
		expect(segments.map((segment) => segment.kind)).toEqual(["agent-message", "agent-message", "text"]);
		expect(segments[1]).toMatchObject({ fromSender: "CI bot", fromTask: null, subject: "b", body: "second" });
		expect(segments[2]).toEqual({ kind: "text", text: "Board snapshot: 3 tasks" });
	});

	it("shows a PR status note as its own segment", () => {
		const text = wrapPrStatusMessage({ prNumber: 7, url: "https://github.com/o/r/pull/7", notices: [{ kind: "merged" }] as never, remaining: [], completion: "pinned" });
		const [segment] = promptSegments(text);
		expect(segment.kind).toBe("pr-status");
		expect(segment.kind === "pr-status" && segment.body).toContain("No watch is left.");
	});

	it("leaves the user's own text, and a malformed or unclosed envelope, as text", () => {
		expect(promptSegments("  just me  ")).toEqual([{ kind: "text", text: "just me" }]);
		expect(promptSegments("<dev3-ai-message>\n<from-task><seq:1></from-task>\nno body\n</dev3-ai-message>")).toEqual([
			{ kind: "text", text: "<dev3-ai-message>\n<from-task><seq:1></from-task>\nno body\n</dev3-ai-message>" },
		]);
		expect(promptSegments("<dev3-ai-message>\n<message>\nnever closed")).toEqual([{ kind: "text", text: "<dev3-ai-message>\n<message>\nnever closed" }]);
	});

	it("keeps a quoted </message> line inside the body", () => {
		const text = wrapAgentMessage("before\n</message>\nafter", source, "proj", "q");
		expect(promptSegments(text)[0]).toMatchObject({ kind: "agent-message", body: "before\n</message>\nafter" });
	});
});
