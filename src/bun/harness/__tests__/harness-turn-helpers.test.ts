import { describe, expect, it, vi } from "vitest";
import { CANCELLED_TOOL_REASON } from "../tool-abort";
import { cancelGuard, projectTrustFor } from "../turn";

describe("projectTrustFor", () => {
	it("is false by default: nobody is there to answer a trust prompt", () => {
		expect(projectTrustFor({ foreignCode: false })).toBe(false);
	});

	it("never trusts foreign code, whatever was saved", () => {
		expect(projectTrustFor({ foreignCode: true, projectTrusted: true })).toBe(false);
	});
});

describe("cancelGuard", () => {
	function load(signal: AbortSignal) {
		const handlers = new Map<string, (event: unknown, ctx: { abort: () => void }) => unknown>();
		const pi = { on: (event: string, handler: (event: unknown, ctx: { abort: () => void }) => unknown) => handlers.set(event, handler) };
		(cancelGuard(signal) as unknown as (api: typeof pi) => void)(pi);
		return handlers;
	}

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

