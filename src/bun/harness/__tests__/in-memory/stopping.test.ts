import { expect, it } from "vitest";
import { scenariosInMemory } from "../fixtures/in-memory";
import { FAKE_HOLD_MS } from "../fixtures/fake-openai";
import type { Turn } from "../fixtures/observed-turn";

const output = scenariosInMemory(["abort-tool"]);

it("aborts a running tool call: the turn settles as aborted long before the command would end, with no further model call", () => {
	const turn = output<Turn & { settledAfterAbortMs: number }>("abort-tool");
	expect(turn.result.outcome).toBe("aborted");
	expect(turn.requests.map((r) => r.model)).toEqual(["fake-hold"]);
	expect(turn.settledAfterAbortMs).toBeLessThan(FAKE_HOLD_MS / 4);
});

