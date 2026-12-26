import { describe, expect, it } from "vitest";
import { scenariosInMemory } from "../fixtures/in-memory";

const output = scenariosInMemory(["steer", "recall-steer", "steer-interrupt"]);

describe("steering a running turn and queueing for after it", () => {
	type Request = { lastRole: string | null; lastText: string };
	interface SteerOut {
		between: { steered: string; pending: string[]; kinds: string[]; requests: Request[]; stored: { role: string; text: string; steered: boolean }[]; queueAfter: number };
		early: { steered: string; delivered: boolean; undelivered: number; requests: Request[] };
		final: { steered: string; runs: number; requests: Request[] };
		stopped: { steered: string; held: boolean; items: { kind: string; text: string }[]; undelivered: number; runs: number; flushedStored: string[] };
		queued: { order: string[]; runs: number; last: Request | null };
		single: { stored: string[] };
	}
	const out = () => output<SteerOut>("steer");

	it("lands a steer after the running tool call, before the next model request, in the same run", () => {
		const { between } = out();
		expect(between.steered).toBe("steered");
		expect(between.pending).toEqual(["steer"]);
		expect(between.requests).toEqual([
			{ lastRole: "user", lastText: "work on it" },
			{ lastRole: "user", lastText: "steer: skip windows" },
		]);
		const { kinds } = between;
		expect(kinds.indexOf("tool-ended")).toBeLessThan(kinds.indexOf("steer-delivered"));
		expect(kinds.indexOf("steer-delivered")).toBeLessThan(kinds.lastIndexOf("assistant-done"));
		expect(kinds.filter((kind) => kind === "turn-started")).toHaveLength(1);
		expect(between.queueAfter).toBe(0);
	});

	it("stores the steer where pi took it, marked as steered", () => {
		const users = out().between.stored.filter((message) => message.role === "user");
		expect(users).toEqual([
			{ role: "user", text: "work on it", steered: false },
			{ role: "user", text: "steer: skip windows", steered: true },
		]);
	});

	it("lands a steer sent while the session still loads in the same run, never handing it back (review 2735 n6)", () => {
		const { early } = out();
		expect(early.steered).toBe("steered");
		expect(early.delivered).toBe(true);
		expect(early.undelivered).toBe(0);
		expect(early.requests.some((request) => request.lastText === "steer: early")).toBe(true);
	});

	it("still lands a steer sent during the final reply in the same run", () => {
		const { final } = out();
		expect(final.steered).toBe("steered");
		expect(final.runs).toBe(1);
		expect(final.requests.map((request) => request.lastText)).toEqual(["final please", "steer: one more"]);
	});

	it("queues a steer pi never took again, held by the Stop, and sends it on Send now", () => {
		const { stopped } = out();
		expect(stopped.steered).toBe("steered");
		expect(stopped.undelivered).toBe(1);
		expect(stopped.held).toBe(true);
		expect(stopped.items).toEqual([{ kind: "you", text: "steer: never landed" }]);
		expect(stopped.runs).toBe(1);
		expect(stopped.flushedStored).toEqual(["final, then stop", "steer: never landed"]);
	});

	it("sends what was queued during the run as one turn after it, in the order the user set", () => {
		const { queued } = out();
		expect(queued.order).toEqual(["after: two", "after: one"]);
		expect(queued.runs).toBe(2);
		expect(queued.last).toEqual({ lastRole: "user", lastText: "after: two\n\nafter: one" });
	});

	it("sends one turn per queued message when the queue does not go together", () => {
		expect(out().single.stored).toEqual(["work on it", "after: a", "after: b"]);
	});
});

describe("taking a pending steer back against a real pi", () => {
	interface RecallOut {
		between: { steered: string; recall: { status: string; message?: { text: string; pastes: string[] } }; queueAfterRecall: number; reached: boolean; requests: number; delivered: string[]; undelivered: boolean; runs: number; stored: string[] };
		adjacent: { recall: string; delivered: string[]; keptReached: boolean; awayReached: boolean; peerReached: boolean; stored: string[] };
		late: { recall: { status: string }; reached: boolean; delivered: string[]; runs: number };
		early: { recall: string; reached: boolean; runs: number; delivered: string[] };
	}
	const out = () => output<RecallOut>("recall-steer");

	it("hands the steer back whole and the model never receives it, in this run or a later one", () => {
		const { between } = out();
		expect(between.steered).toBe("steered");
		expect(between.recall).toEqual({ status: "recalled", message: { text: "steer: recalled words\n  second line", pastes: [], images: [] } });
		expect(between.queueAfterRecall).toBe(0);
		// The run went on to its next request after the bash call: the steer would have ridden on it.
		expect(between.requests).toBeGreaterThanOrEqual(2);
		expect(between.reached).toBe(false);
		expect(between.delivered).toEqual([]);
		expect(between.undelivered).toBe(true);
		expect(between.runs).toBe(1);
		expect(between.stored).toEqual(["work on it"]);
	});

	it("keeps the other steer and the peer's message going in the order they came, only the recalled one stays away", () => {
		const { adjacent } = out();
		expect(adjacent.recall).toBe("recalled");
		expect(adjacent.delivered).toEqual(["after: from a peer", "steer: keep this one"]);
		expect(adjacent.keptReached).toBe(true);
		expect(adjacent.peerReached).toBe(true);
		expect(adjacent.awayReached).toBe(false);
		expect(adjacent.stored).not.toContain("steer: take this back");
	});

	it("says delivered once pi took the steer, and the agent got it exactly once", () => {
		// Asked once the steer landed: the run may already have ended, and the answer is the same.
		const { late } = out();
		expect(late.recall).toEqual({ status: "delivered" });
		expect(late.reached).toBe(true);
		expect(late.delivered).toEqual(["steer: already read"]);
		expect(late.runs).toBe(1);
	});

	it("takes back a steer buffered while the session loads before pi ever sees it", () => {
		const { early } = out();
		expect(early.recall).toBe("recalled");
		expect(early.reached).toBe(false);
		expect(early.delivered).toEqual([]);
		expect(early.runs).toBe(1);
	});
});

describe("the user's Escape with a steer pending", () => {
	interface Escape { outcome: string; requestMs: number; shown: string[] }
	interface Summary { runs: number; outcomes: string[]; delivered: string[]; requests: number }
	interface Out {
		streaming: Summary & { before: string[]; escape: Escape; repeated: string; users: string[][]; images: number[]; after: string[]; story: string[] };
		stop: { outcome: string; whileHeld: Summary & { held: boolean; items: string[] }; users: string[]; after: Summary };
		races: { outcome: string; delivered: number; answered: boolean; outcomes: string[] }[];
	}
	const out = () => output<Out>("steer-interrupt");

	it("cuts a streaming reply short and answers every steer of the user's in the same run, in order, once", () => {
		const { streaming } = out();
		expect(streaming.before).toEqual(["you:TAB words", "agent:PEER words~", "steer:STEER one", "steer:STEER two"]);
		expect(streaming.escape).toMatchObject({ outcome: "interrupting", shown: ["you:TAB words", "agent:PEER words~", "steer:STEER one!", "steer:STEER two!"] });
		expect(streaming.repeated).toBe("taken");
		const [first, second, third, fourth] = streaming.users;
		expect(first).toEqual(["first"]);
		expect(second).toEqual(["first", "STEER one", expect.stringMatching(/^STEER two\n\nPasted text[\s\S]*pasted text/)]);
		// The peer's message takes the next natural step, the Tab row the next run: neither was let in early.
		expect(third).toEqual([...second, "PEER words"]);
		expect(fourth).toEqual([...third, "TAB words"]);
		expect(streaming).toMatchObject({ requests: 4, runs: 2, outcomes: ["settled", "settled"], images: [0, 1, 0], after: [] });
		expect(streaming.story.slice(0, 5)).toEqual(["user:first", "agent:half a reply!", "user:STEER one~", "user:STEER two~", "agent:tool"]);
	});

	it("yields to the Stop button, which hands the steer back to the held queue", () => {
		const { stop } = out();
		expect(stop.outcome).toBe("interrupting");
		expect(stop.whileHeld).toMatchObject({ held: true, items: ["you:STEER stopped"], requests: 1, outcomes: ["aborted"], delivered: [] });
		expect(stop.users).toEqual(["work", "STEER stopped"]);
		expect(stop.after.outcomes).toEqual(["aborted", "settled"]);
	});

	it("delivers once and gets an answer whatever step boundary it races", () => {
		const { races } = out();
		expect(races).toHaveLength(36);
		for (const race of races) expect(race).toMatchObject({ delivered: 1, answered: true });
		expect(races.flatMap((race) => race.outcomes).filter((outcome) => outcome !== "settled")).toEqual([]);
	});
});
