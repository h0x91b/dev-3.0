import { expect, it } from "vitest";
import { scenariosInMemory } from "../fixtures/in-memory";
import { FAKE_HOLD_MS, FAKE_SLOW_MS } from "../fixtures/fake-openai";
import type { Turn } from "../fixtures/observed-turn";

const output = scenariosInMemory(["abort-hung-setup", "deadlines"]);

it.each([
	["session_start/cancel", undefined],
	["input/cancel", undefined],
	["session_start/idle", "idle-deadline"],
	["input/wall", "wall-deadline"],
])("ends a turn whose setup handler never settles: %s", (name, stopCause) => {
	const out = output<
		Record<string, { outcome: string; stopCause?: string; error?: string; elapsedMs: number; requests: number; toolStarts: number; recycled: boolean }>
	>("abort-hung-setup");
	const turn = out[name];
	expect(turn).toMatchObject({ outcome: "interrupted", requests: 0, toolStarts: 0, recycled: true });
	expect(turn.stopCause).toBe(stopCause);
	expect(turn.error).toBe("the turn did not stop within 1000 ms of its cancel");
	expect(turn.elapsedMs).toBeLessThan(20_000);
});

it("ends a turn whose model says nothing past the idle deadline", () => {
	const { idle } = output<{ idle: Turn }>("deadlines");
	expect(idle.result.outcome).toBe("aborted");
	expect(idle.result.stopCause).toBe("idle-deadline");
	// Before the model would have answered; on a loaded box the deadline may even beat the request, which is fine too.
	expect(Math.max(0, ...idle.requests.map((r) => r.settledAfterMs))).toBeLessThan(FAKE_SLOW_MS);
});

it("never counts a running tool as idle, and ends it at the wall deadline", () => {
	const { wall, wallDeadlines, after } = output<{ wall: Turn; wallDeadlines: { idleMs: number; wallMs: number }; after: Turn }>("deadlines");
	// Together, so a turn the idle deadline ended before its tool started says so in the diff.
	const { outcome, stopCause } = wall.result;
	expect({ outcome, stopCause, toolStarts: wall.events.tool_execution_start }).toEqual({ outcome: "aborted", stopCause: "wall-deadline", toolStarts: 1 });
	// The proof itself: the tool ran longer than the idle deadline, which never fired.
	expect(wall.hostElapsedMs - wall.firstEventAtMs.tool_execution_start).toBeGreaterThan(wallDeadlines.idleMs);
	// The host arms the deadline before the worker picks the turn up and starts durationMs, so only the
	// host's clock is held to it: on a loaded box durationMs runs short by that hand-over.
	expect(wall.hostElapsedMs).toBeGreaterThanOrEqual(wallDeadlines.wallMs);
	expect(wall.result.durationMs).toBeLessThan(FAKE_HOLD_MS);
	expect(after.result.outcome).toBe("settled");
});
