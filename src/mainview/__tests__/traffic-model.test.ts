import { describe, expect, it } from "vitest";
import type { AgentMessageLogRow } from "../../shared/agent-message-log";
import type { Task } from "../../shared/types";
import { trafficNodes, trafficRecords } from "../components/agent-traffic/traffic-model";

const row = (overrides: Partial<AgentMessageLogRow> = {}): AgentMessageLogRow => ({
	v: 1, at: "2026-09-05T10:00:00.000Z", fromTaskId: "sender", fromSeq: 11,
	fromProjectId: "first", toProjectId: "second", toTaskId: "receiver", toSeq: 22,
	kind: "immediate", body: "message", bodyKind: "text", status: "held", ...overrides,
});
const task = (overrides: Partial<Task> = {}): Task => ({ id: "sender", projectId: "first", seq: 11, title: "Current title", description: "", status: "in-progress", ...overrides } as Task);

describe("traffic model", () => {
	it("preserves identical attempts and existing occurrence keys on prepend", () => {
		const original = trafficRecords([row(), row()]);
		const newer = trafficRecords([row({ at: "2026-09-05T10:01:00.000Z" }), row(), row()]);
		expect(new Set(original.map(item => item.key)).size).toBe(2);
		expect(newer.slice(1).map(item => item.key)).toEqual(original.map(item => item.key));
	});

	it("does not merge equal ids across projects or invent human nodes", () => {
		expect(trafficNodes([task(), task({ projectId: "second" })], [])).toHaveLength(2);
		expect(trafficNodes([], [row({ fromTaskId: null, fromSeq: null })])).toHaveLength(1);
	});
});
