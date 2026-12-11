import { describe, expect, it } from "vitest";
import { projectSessionEvent, projectTrustFor } from "../turn";

describe("projectTrustFor", () => {
	it("is false by default: nobody is there to answer a trust prompt", () => {
		expect(projectTrustFor({ foreignCode: false })).toBe(false);
	});

	it("follows the account's saved decision for the user's own code", () => {
		expect(projectTrustFor({ foreignCode: false, projectTrusted: true })).toBe(true);
	});

	it("never trusts foreign code, whatever was saved", () => {
		expect(projectTrustFor({ foreignCode: true, projectTrusted: true })).toBe(false);
	});
});

describe("projectSessionEvent", () => {
	it("sends only the delta of a message_update, not the whole partial message", () => {
		const projected = projectSessionEvent({
			type: "message_update",
			message: { content: "x".repeat(10_000) },
			assistantMessageEvent: { type: "text_delta", delta: "hi", contentIndex: 0, partial: { content: "big" } },
		});
		expect(projected).toEqual({
			type: "message_update",
			assistantMessageEvent: { type: "text_delta", delta: "hi", contentIndex: 0 },
		});
	});

	it("passes other events through as plain data", () => {
		expect(projectSessionEvent({ type: "agent_settled", aborted: false })).toEqual({ type: "agent_settled", aborted: false });
	});

	it("keeps the type of an event that cannot be serialised", () => {
		const cyclic: Record<string, unknown> = { type: "tool_execution_end" };
		cyclic.self = cyclic;
		expect(projectSessionEvent(cyclic as { type: string })).toEqual({ type: "tool_execution_end", unserializable: true });
	});
});
