import { describe, expect, it } from "vitest";
import { assertLiveName, emptyLiveState, LIVE_REV_CONFLICT_PREFIX, liveSetDoc, LiveStoreError } from "../../shared/live-artifact";

const at = (by: "agent" | "user", extra: Record<string, unknown> = {}) => ({ collection: "cards", id: "c1", by, now: 1000, ...extra });

describe("live artifact names", () => {
	it("accepts short slug-like names and rejects traversal, separators, dot-names, long and non-strings", () => {
		expect(assertLiveName("collection", "plan:status-2")).toBe("plan:status-2");
		for (const name of ["", "../etc", "a/b", ".hidden", "x".repeat(65), 42]) {
			expect(() => assertLiveName("collection", name), JSON.stringify(name)).toThrow(LiveStoreError);
		}
	});
});

describe("document writes", () => {
	it("treats ifRev 0 as 'must not exist yet', then refuses it as stale and leaves the state untouched", () => {
		const state = emptyLiveState();
		expect(() => liveSetDoc(state, { ...at("agent", { ifRev: 0 }), data: { v: 1 } })).not.toThrow();
		const before = structuredClone(state);
		expect(() => liveSetDoc(state, { ...at("agent", { ifRev: 0 }), data: { v: 2 } })).toThrow(LIVE_REV_CONFLICT_PREFIX);
		expect(state).toEqual(before);
	});
});

