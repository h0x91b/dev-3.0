import { expect, it } from "vitest";
import { scenariosInMemory } from "../fixtures/in-memory";
import type { HarnessTurnResult } from "../../protocol";
import { FAKE_HOLD_MS, FAKE_SLOW_MS } from "../fixtures/fake-openai";
import type { Turn } from "../fixtures/observed-turn";

const output = scenariosInMemory(["park", "abort", "abort-tool", "handler-throws", "hung-abort", "abort-cold", "abort-setup", "shutdown", "retry-policy"]);

it("runs only the remaining retries against HTTP errors and lets Stop interrupt the wait", () => {
	const out = output<Record<string, { outcome: string; requests: number; attempts: number; delay: number }>>("retry-policy");
	expect(out.throttled).toMatchObject({ outcome: "settled", requests: 2, attempts: 1 });
	expect(out.throttled.delay).toBeGreaterThanOrEqual(1950);
	expect(out.unauthorized).toMatchObject({ outcome: "error", requests: 1, attempts: 0 });
	expect(out.exhausted).toMatchObject({ outcome: "error", requests: 2, attempts: 1 });
	expect(out.stopped).toMatchObject({ outcome: "aborted", requests: 1, attempts: 1 });
	expect(out.recovery).toEqual({ outcome: "settled", requests: 1, users: 1, hasImage: true, hasText: true, staleRequests: 0 });
});

it("parks a lone gated call in one model request, but not a batch with an ungated call", () => {
	const { alone, batch } = output<{ alone: Turn; batch: Turn }>("park");
	expect(alone.requests).toHaveLength(1);
	expect(alone.toolResults).toEqual(["bash (error): parked for approval"]);
	expect(batch.requests).toHaveLength(2);
});

it("aborts a streaming call: the turn settles as aborted and the stop reason persists", () => {
	const turn = output<Turn>("abort");
	expect(turn.result.outcome).toBe("aborted");
	expect(turn.result.lastStopReason).toBe("aborted");
	// Before the fake would have answered, timed from where its hold starts: the turn's setup is not the abort's.
	expect(turn.requests.map((r) => r.model)).toEqual(["fake-slow"]);
	expect(turn.requests[0].settledAfterMs).toBeLessThan(FAKE_SLOW_MS);
});

it("aborts a running tool call: the turn settles as aborted long before the command would end, with no further model call", () => {
	const turn = output<Turn & { settledAfterAbortMs: number }>("abort-tool");
	expect(turn.result.outcome).toBe("aborted");
	expect(turn.requests.map((r) => r.model)).toEqual(["fake-hold"]);
	expect(turn.settledAfterAbortMs).toBeLessThan(FAKE_HOLD_MS / 4);
});

it("survives a throwing tool_call handler", () => {
	const turn = output<Turn>("handler-throws");
	expect(turn.result.outcome).toBe("settled");
	expect(turn.toolResults[0]).toContain("tool_call handler throws");
});

it("drops a turn whose abort() hangs behind a never-settling handler, as interrupted", () => {
	const out = output<{ turn: Turn; settledAfterMs: number; next: Turn }>("hung-abort");
	expect(out.turn.result.outcome).toBe("interrupted");
	expect(out.turn.result.error).toBe("the turn did not stop within 1000 ms of its cancel");
	expect(out.turn.events.agent_settled).toBeUndefined();
	// 1 s of grace after the abort, never the hang's forever.
	expect(out.settledAfterMs).toBeGreaterThanOrEqual(900);
	expect(out.settledAfterMs).toBeLessThan(10_000);
	// Its session may still hold what the hung handler holds: the worker is recycled once idle.
	expect(out.next.result.outcome).toBe("interrupted");
	expect(out.next.result.error).toBe("recycled after a turn whose abort hung");
});

it("honours an abort sent while a fresh worker still loads pi: no model request, no tool", () => {
	const out = output<{ result: HarnessTurnResult; events: string[]; requests: number; warm: Turn }>("abort-cold");
	expect(out.result.outcome).toBe("aborted");
	expect(out.events).toEqual([]);
	expect(out.requests).toBe(0);
	expect(out.warm.result.outcome).toBe("settled");
});

it.each(["session_start", "input", "before_agent_start"])(
	"honours a cancel inside the %s handlers: no model request, no tool",
	(stage) => {
		const out = output<Record<string, { outcome: string; requests: number; toolStarts: number }>>("abort-setup");
		expect(out[stage]).toEqual(expect.objectContaining({ outcome: "aborted", requests: 0, toolStarts: 0 }));
	},
);

it("ends every turn with session_shutdown, so extensions close what session_start opened", () => {
	const out = output<{ first: Turn; second: Turn; afterTwo: string[]; hung: Turn; hungMs: number; next: Turn }>(
		"shutdown",
	);
	expect(out.afterTwo).toEqual(["start", "shutdown", "start", "shutdown"]);
	expect(out.first.result.outcome).toBe("settled");
});

it("bounds a session_shutdown handler that never returns, and keeps the worker", () => {
	const out = output<{ hung: Turn; hungMs: number; next: Turn }>("shutdown");
	expect(out.hung.result.outcome).toBe("settled");
	expect(out.hung.result.error).toContain("session_shutdown did not return within 5000 ms");
	expect(out.hungMs).toBeGreaterThanOrEqual(4_900);
	expect(out.hungMs).toBeLessThan(30_000);
	expect(out.next.result.outcome).toBe("settled");
});
