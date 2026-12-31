import { beforeAll, expect, it, vi } from "vitest";
import { IN_MEMORY_LIMIT_MS, runScenarioInMemory } from "../fixtures/in-memory";

let turns: { working: unknown; stopped: unknown };
beforeAll(async () => {
	vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["Date", "performance", "setTimeout", "clearTimeout"] });
	try {
		turns = await runScenarioInMemory("sleep") as typeof turns;
	} finally {
		vi.useRealTimers();
	}
}, IN_MEMORY_LIMIT_MS);

it("finishes after sleep without repeating the prompt or the command or losing its result", () => {
	// The second jump expires the SDK request. Only that request is retried, with the command's actual result.
	expect(turns.working).toEqual({
		starts: 1, requests: 3, users: 1, board: ["started", "ended"], ends: [{ outcome: "settled" }],
		ran: "ran\n", result: expect.stringContaining("receipt-over"), answers: ["finished"],
	});
});

it("does not revive a turn the user stopped before sleep", () => {
	expect(turns.stopped).toEqual({ resumed: false, starts: 1, requests: 1, board: ["started", "ended"], ends: [{ outcome: "aborted", stoppedBy: "user" }] });
});
