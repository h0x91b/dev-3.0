import { describe, it, expect } from "vitest";
import { parseEventCursor, selectEvents, type BoardEvent } from "../../shared/board-events";

const NOW = Date.parse("2026-08-29T12:00:00.000Z");

function event(at: string, id: string, overrides?: Partial<BoardEvent>): BoardEvent {
	return {
		kind: "note",
		at,
		id,
		projectId: "proj-1",
		projectName: "dev-3.0",
		taskId: `task-${id}`,
		seq: 1,
		taskTitle: "Some task",
		taskStatus: "completed",
		source: "ai",
		text: `note ${id}`,
		...overrides,
	};
}

describe("parseEventCursor", () => {
	it("accepts the printed cursor (ms instant, no Z), a Z or second-precision form, a plain date, and a duration back from now", () => {
		expect(parseEventCursor("2026-08-29T10:12:03.114")).toBe("2026-08-29T10:12:03.114Z");
		// The same instant with a Z or without milliseconds, and a plain date as the wider sweep form.
		expect(parseEventCursor("2026-08-29T10:12:03.114Z")).toBe("2026-08-29T10:12:03.114Z");
		expect(parseEventCursor("2026-08-29T10:12:03")).toBe("2026-08-29T10:12:03.000Z");
		expect(parseEventCursor("2026-08-01")).toBe("2026-08-01T00:00:00.000Z");
		expect(parseEventCursor("2h", NOW)).toBe("2026-08-29T10:00:00.000Z");
		expect(parseEventCursor("30m", NOW)).toBe("2026-08-29T11:30:00.000Z");
		expect(parseEventCursor("3d", NOW)).toBe("2026-08-26T12:00:00.000Z");
		expect(parseEventCursor("1w", NOW)).toBe("2026-08-22T12:00:00.000Z");
	});
});

describe("selectEvents — the cursor advances", () => {
	const all = [
		event("2026-08-29T09:00:00.000Z", "aaaaaaaa"),
		event("2026-08-29T10:00:00.000Z", "bbbbbbbb"),
		event("2026-08-29T11:00:00.000Z", "cccccccc"),
	];

	it("returns the window oldest first, then NOTHING from the printed cursor, then exactly a new event", () => {
		const first = selectEvents(all, { cursor: null, limit: 100, now: NOW });
		expect(first.events.map((e) => e.id)).toEqual(["aaaaaaaa", "bbbbbbbb", "cccccccc"]);
		expect(first.cursor).toBe("2026-08-29T11:00:00.000");

		const second = selectEvents(all, { cursor: parseEventCursor(first.cursor!), limit: 100, now: NOW });
		expect(second.events).toEqual([]);
		expect(second.matched).toBe(0);
		expect(second.cursor).toBeNull();

		const fresh = event("2026-08-29T11:30:00.000Z", "dddddddd");
		const third = selectEvents([...all, fresh], { cursor: parseEventCursor(first.cursor!), limit: 100, now: NOW });
		expect(third.events.map((e) => e.id)).toEqual(["dddddddd"]);
		expect(third.cursor).toBe("2026-08-29T11:30:00.000");
	});

	it("never splits a group sharing one instant, because a cursor cannot address half of it", () => {
		const tied = [
			event("2026-08-29T10:00:00.000Z", "11111111"),
			event("2026-08-29T10:00:00.000Z", "22222222"),
		];
		const first = selectEvents(tied, { cursor: null, limit: 1, now: NOW });
		expect(first.events.map((e) => e.id)).toEqual(["11111111", "22222222"]);
		expect(first.droppedNewer).toBe(0);
		const second = selectEvents(tied, { cursor: parseEventCursor(first.cursor!), limit: 10, now: NOW });
		expect(second.events).toEqual([]);
	});
});

describe("selectEvents — the cap is counted, never silent", () => {
	const many = Array.from({ length: 25 }, (_, i) =>
		event(`2026-08-29T${String(i).padStart(2, "0")}:00:00.000Z`, `e${String(i).padStart(7, "0")}`));

	it("keeps the OLDEST matches so continuing from the cursor leaves no hole", () => {
		const capped = selectEvents(many, { cursor: null, limit: 10, now: NOW });
		expect(capped.events).toHaveLength(10);
		expect(capped.events[0].id).toBe("e0000000");
		expect(capped.droppedNewer).toBe(15);
		expect(capped.matched).toBe(25);

		const rest = selectEvents(many, { cursor: parseEventCursor(capped.cursor!), limit: 100, now: NOW });
		expect(rest.events).toHaveLength(15);
		expect(rest.events[0].id).toBe("e0000010");
	});
});

