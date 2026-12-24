import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentLossNotice } from "../../shared/agent-loss";
import { AGENT_LOSS_WINDOW_MS, createAgentLossTracker, type ObservedAgent } from "../agent-loss";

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

	it("joins deaths seen by two neighbouring passes into the same incident", () => {
		tracker.observe(all(T, "alive"));
		now += 60_000;
		tracker.observe([...all(["t1", "t2"], "dead"), ...all(["t3", "t4"], "alive")]);
		expect(tracker.notice()).toBeNull();
		now += 60_000;
		tracker.observe(all(T, "dead"));
		const first = tracker.notice()!;
		expect(ids(first)).toEqual(T);
	});

	it("stays silent for one or two, for agents the user quit, and for tasks never seen alive", () => {
		tracker.observe(all(T, "alive"));
		now += 60_000;
		tracker.observe([...all(["t1", "t2"], "dead"), ...all(["t3", "t4"], "dead", { exitCode: 0 }), ...all(["t5", "t6"], "dead")]);
		expect(tracker.notice()).toBeNull();
	});

	it("does not add up deaths that are far apart", () => {
		tracker.observe(all(T, "alive"));
		for (const id of ["t1", "t2", "t3"]) {
			now += AGENT_LOSS_WINDOW_MS + 1;
			tracker.observe(T.map((task) => seen(task, task <= id ? "dead" : "alive")));
		}
		expect(tracker.notice()).toBeNull();
	});

	it("never counts an unknown state as a death", () => {
		tracker.observe(all(T, "alive"));
		now += 60_000;
		tracker.observe(all(T, "unknown"));
		expect(tracker.notice()).toBeNull();
	});
});

describe("cause", () => {
	const die = (over: Partial<ObservedAgent>) => {
		tracker.observe(all(T, "alive"));
		now += 60_000;
		tracker.observe([seen("t1", "dead", over), ...all(["t2", "t3"], "dead", { terminalGone: true })]);
		return tracker.notice()?.cause;
	};
	it("names a signal when one of them reported it", () => expect(die({ exitCode: 143 })).toBe("signal"));
	it("names a signal when the model proxy went down with them", () => {
		proxyDiedAt = now + 30_000;
		expect(die({})).toBe("signal");
	});
	it("names the terminals when all of them are gone", () => expect(die({ terminalGone: true })).toBe("terminals"));
	it("admits it does not know otherwise", () => expect(die({ exitCode: 1 })).toBe("unknown"));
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

	it("keeps the count while a resume runs, then goes away", () => {
		tracker.beginResume(tracker.notice()!.id);
		now += 60_000;
		tracker.observe(all(["t1", "t2", "t3"], "alive"));
		expect(tracker.notice()?.agents).toHaveLength(3);
		tracker.finishResume();
		expect(publish).toHaveBeenLastCalledWith(null);
	});

	it("drops a task that runs again or left the board, and the notice with the last one", () => {
		now += 60_000;
		tracker.observe([seen("t1", "alive"), seen("t2", "dead")]);
		expect(ids(tracker.notice())).toEqual(["t2"]);
		tracker.observe([]);
		expect(tracker.notice()).toBeNull();
	});

	it("ignores a dismiss or a resume meant for another notice, and obeys its own", () => {
		tracker.dismiss("other");
		expect(tracker.beginResume("other")).toBeNull();
		expect(tracker.notice()).not.toBeNull();
		tracker.dismiss(tracker.notice()!.id);
		expect(tracker.notice()).toBeNull();
	});

	it("counts a later incident even while an old notice is open", () => {
		now += AGENT_LOSS_WINDOW_MS + 1;
		const late = ["t5", "t6", "t7"];
		tracker.observe([...all(["t1", "t2", "t3"], "dead"), ...all(late, "alive")]);
		now += 60_000;
		tracker.observe([...all(["t1", "t2", "t3", "t5", "t6"], "dead"), seen("t7", "alive")]);
		now += 60_000;
		tracker.observe(all(["t1", "t2", "t3", ...late], "dead"));
		expect(ids(tracker.notice())).toEqual(["t1", "t2", "t3", ...late]);
	});
});
