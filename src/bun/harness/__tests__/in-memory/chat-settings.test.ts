import { describe, expect, it } from "vitest";
import { scenariosInMemory } from "../fixtures/in-memory";
import type { Turn } from "../fixtures/observed-turn";

const output = scenariosInMemory(["handled-prompt"]);

describe("the composer, the thinking level and an edited message", () => {
	it("resolves a prompt an extension command handles with no run and no model request", () => {
		const turn = output<Turn>("handled-prompt");
		expect(turn.result.outcome).toBe("settled");
		expect(turn.events).toEqual({});
		expect(turn.requests).toEqual([]);
	});
});
