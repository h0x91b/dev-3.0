import type { AgentMessageLogRow } from "../../shared/agent-message-log";
import { derivePairs, resetTrafficSeen, trafficSeenAt, unreadRows } from "../agent-traffic";

const NOW = Date.parse("2026-08-25T12:00:00.000Z");

function row(over: Partial<AgentMessageLogRow> = {}): AgentMessageLogRow {
	return {
		v: 1,
		at: new Date(NOW).toISOString(),
		fromTaskId: "task-a",
		fromSeq: 11,
		fromTitle: "Coordinator",
		toTaskId: "task-b",
		toSeq: 22,
		toTitle: "Worker",
		toProjectId: "proj-1",
		kind: "immediate",
		body: "hello",
		bodyKind: "text",
		status: "delivered",
		...over,
	};
}

describe("derivePairs", () => {
	// A pair is a channel, not a direction: the same two tasks answering each other
	// must stay ONE row, otherwise the header counts every conversation twice.
	it("folds both directions into a single pair", () => {
		const pairs = derivePairs([
			row({ at: new Date(NOW).toISOString() }),
			row({
				at: new Date(NOW - 60_000).toISOString(),
				fromTaskId: "task-b",
				fromSeq: 22,
				toTaskId: "task-a",
				toSeq: 11,
			}),
		]);
		expect(pairs).toHaveLength(1);
		expect(pairs[0].count).toBe(2);
	});

	it("does not merge equal task ids from different projects", () => {
		const pairs = derivePairs([row(), row({ fromProjectId: "other", toProjectId: "other" })]);
		expect(pairs).toHaveLength(2);
	});
});

describe("unreadRows", () => {
	beforeEach(() => {
		resetTrafficSeen();
	});

	it("counts only what landed after the last look", () => {
		const rows = [row({ at: new Date(NOW).toISOString() }), row({ at: new Date(NOW - 60_000).toISOString() })];
		expect(unreadRows(rows, NOW - 30_000)).toHaveLength(1);
	});

	// A fresh install has no "last time you clicked", so 30 days of history must
	// not open on a badge of 400: the first look stamps itself.
	it("treats a first-ever look as having seen everything", () => {
		const before = Date.now();
		const seen = trafficSeenAt();
		expect(seen).toBeGreaterThanOrEqual(before);
		expect(unreadRows([row({ at: new Date(NOW - 60_000).toISOString() })], seen)).toHaveLength(0);
	});
});

