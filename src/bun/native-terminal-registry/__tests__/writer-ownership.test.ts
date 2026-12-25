import { describe, expect, it } from "vitest";
import { WriterOwnership } from "../writer-ownership";

describe("native-session writer ownership", () => {
	it("leaves observers unpromoted after writer disconnect until one explicitly claims", () => {
		const ownership = new WriterOwnership<object>();
		const writer = {};
		const observer = {};
		const reconnect = {};
		ownership.attach(writer);
		ownership.attach(observer);

		ownership.detach(writer);

		expect(ownership.hasWriter()).toBe(false);
		expect(ownership.roleOf(observer)).toBe("observer");
		expect(ownership.attach(reconnect)).toBe("observer");
		expect(ownership.request(reconnect, "claim")).toEqual({
			ok: true,
			role: "writer",
			writerAttached: true,
			generation: 3,
		});
	});

	// ── explicit takeover ─────────────────────────────────────────────
	// `claim` must stay non-stealing — that is what keeps ordinary attachment safe —
	// so transferring a LIVE lease needs its own action.
	it("moves a live lease on takeover, demoting the previous writer", () => {
		const ownership = new WriterOwnership<object>();
		const first = {};
		const second = {};
		ownership.attach(first);
		ownership.attach(second);

		expect(ownership.request(second, "takeover")).toEqual({
			ok: true,
			role: "writer",
			writerAttached: true,
			generation: 2,
		});
		// One pointer, swapped in one call: never two writers, never none.
		expect(ownership.canMutatePty(second)).toBe(true);
		expect(ownership.canMutatePty(first)).toBe(false);
		expect(ownership.roleOf(first)).toBe("observer");
		expect(ownership.hasWriter()).toBe(true);
		expect(ownership.writerClient()).toBe(second);
	});

	it("refuses a takeover from a client that never attached", () => {
		const ownership = new WriterOwnership<object>();
		const writer = {};
		ownership.attach(writer);

		expect(ownership.request({}, "takeover")).toEqual({
			ok: false,
			reason: "not-attached",
			role: null,
			writerAttached: true,
			generation: 1,
		});
		expect(ownership.canMutatePty(writer)).toBe(true);
	});

	it("starts a new host with no stale writer lease", () => {
		const oldHost = new WriterOwnership<object>();
		oldHost.attach({});

		const restartedHost = new WriterOwnership<object>();
		expect(restartedHost.attach({})).toBe("writer");
	});
});
