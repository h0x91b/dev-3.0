import { describe, expect, it, vi } from "vitest";
import { CANCELLED_TOOL_REASON, cancelGuard, projectSessionEvent, projectTrustFor, thinkingLevelFor } from "../turn";
import { withoutTerminalSkills } from "../skills";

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

describe("cancelGuard", () => {
	function load(signal: AbortSignal) {
		const handlers = new Map<string, (event: unknown, ctx: { abort: () => void }) => unknown>();
		const pi = { on: (event: string, handler: (event: unknown, ctx: { abort: () => void }) => unknown) => handlers.set(event, handler) };
		(cancelGuard(signal) as unknown as (api: typeof pi) => void)(pi);
		return handlers;
	}

	it("lets tools and runs through until the turn is cancelled", () => {
		const handlers = load(new AbortController().signal);
		const abort = vi.fn();
		expect(handlers.get("tool_call")?.({}, { abort })).toBeUndefined();
		handlers.get("agent_start")?.({}, { abort });
		expect(abort).not.toHaveBeenCalled();
	});

	it("blocks every tool call and stops the run at agent_start once cancelled", () => {
		const cancel = new AbortController();
		const handlers = load(cancel.signal);
		cancel.abort();
		const abort = vi.fn();
		expect(handlers.get("tool_call")?.({}, { abort })).toEqual({ block: true, reason: CANCELLED_TOOL_REASON, terminate: true });
		handlers.get("agent_start")?.({}, { abort });
		expect(abort).toHaveBeenCalledOnce();
	});
});

describe("withoutTerminalSkills (H4c)", () => {
	it("drops the terminal agent's dev3 skills and keeps every other skill and diagnostic", () => {
		const base = { skills: [{ name: "dev3" }, { name: "dev3-tmux" }, { name: "dev3-artifact" }, { name: "review" }], diagnostics: [{ message: "x" }] };
		expect(withoutTerminalSkills(base)).toEqual({ skills: [{ name: "dev3-artifact" }, { name: "review" }], diagnostics: [{ message: "x" }] });
	});
});

describe("thinkingLevelFor (H8 item 4)", () => {
	const settings = (perModel?: string, global?: string) => ({ getModelThinkingLevel: () => perModel, getDefaultThinkingLevel: () => global });
	const model = { provider: "p", id: "m" };
	it("takes the task's pick, else the account's per-model then global default, else pi's, never the session's last one", () => {
		expect(thinkingLevelFor("high", settings("low", "minimal"), model, "medium")).toBe("high");
		expect(thinkingLevelFor(undefined, settings("low", "minimal"), model, "medium")).toBe("low");
		expect(thinkingLevelFor(undefined, settings(undefined, "minimal"), model, "medium")).toBe("minimal");
		expect(thinkingLevelFor(undefined, settings(), model, "medium")).toBe("medium");
		expect(thinkingLevelFor(undefined, settings("low"), undefined, "medium")).toBe("medium");
	});
});
