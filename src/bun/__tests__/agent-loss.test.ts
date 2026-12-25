import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentLossNotice } from "../../shared/agent-loss";
import { createAgentLossTracker, type ObservedAgent } from "../agent-loss";

let now = 0;
let proxyDiedAt: number | null = null;
const publish = vi.fn<(notice: AgentLossNotice | null) => void>();
let tracker: ReturnType<typeof createAgentLossTracker>;

function seen(id: string, health: ObservedAgent["health"], over: Partial<ObservedAgent> = {}): ObservedAgent {
	return { agent: { taskId: id, projectId: "p", seqLabel: id.slice(1) }, coordinator: false, working: true, health, ...over };
}
const all = (ids: string[], health: ObservedAgent["health"], over: Partial<ObservedAgent> = {}) => ids.map((id) => seen(id, health, over));
const ids = (notice: AgentLossNotice | null) => notice?.agents.map((agent) => agent.taskId) ?? null;
const T = ["t1", "t2", "t3", "t4"];

beforeEach(() => {
	now = 1_000_000;
	proxyDiedAt = null;
	publish.mockClear();
	tracker = createAgentLossTracker({ now: () => now, proxyDiedAt: () => proxyDiedAt, publish });
});

describe("noticing", () => {
	it("raises one notice for agents that ended together, coordinators first", () => {
		tracker.observe(all(T, "alive"));
		now += 60_000;
		tracker.observe([...all(["t1", "t2"], "dead"), seen("t3", "dead", { coordinator: true }), seen("t4", "alive")]);
		expect(ids(tracker.notice())).toEqual(["t3", "t1", "t2"]);
		expect(publish).toHaveBeenCalledTimes(1);
	});

	it("stays silent for one or two, for agents the user quit, and for tasks never seen alive", () => {
		tracker.observe(all(T, "alive"));
		now += 60_000;
		tracker.observe([...all(["t1", "t2"], "dead"), ...all(["t3", "t4"], "dead", { exitCode: 0 }), ...all(["t5", "t6"], "dead")]);
		expect(tracker.notice()).toBeNull();
	});

	it("never counts an unknown state as a death", () => {
		tracker.observe(all(T, "alive"));
		now += 60_000;
		tracker.observe(all(T, "unknown"));
		expect(tracker.notice()).toBeNull();
	});
});

describe("dealing with it", () => {
	beforeEach(() => {
		tracker.observe([...all(["t1", "t2"], "alive"), seen("t3", "alive", { working: false })]);
		now += 60_000;
		// The exit report has already moved the cards: what counts is what they did when last seen alive.
		tracker.observe(all(["t1", "t2", "t3"], "dead", { working: false }));
	});

	it("hands the agents over once, and knows whose turn was cut off", () => {
		const id = tracker.notice()!.id;
		expect(tracker.beginResume(id)?.map((agent) => [agent.taskId, agent.midTurn])).toEqual([["t1", true], ["t2", true], ["t3", false]]);
		expect(tracker.beginResume(id)).toBeNull();
		expect(tracker.notice()?.resuming).toBe(true);
	});
});
