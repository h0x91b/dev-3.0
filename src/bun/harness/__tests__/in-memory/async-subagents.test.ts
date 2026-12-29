import { beforeAll, describe, expect, it } from "vitest";
import { IN_MEMORY_LIMIT_MS, runAsyncSubagentsInMemory } from "../fixtures/in-memory";

let observed: unknown;
beforeAll(async () => {
	observed = await runAsyncSubagentsInMemory();
}, IN_MEMORY_LIMIT_MS);

// The scenarios run once, above: a retry would only read the same result again.
describe("subagents beside their parent (H13a)", { retry: 0 }, () => {
	interface Out {
		five: {
			independentAt: number; requests: { at: number; heard: string[] }[]; stored: string[]; endedAt: { at: number; id: string }[]; names: Record<string, string>; sizes: number[];
			beside: { active: string[]; running: string | null; card: unknown }; after: { active: number; results: number; card: unknown }; parts: string[]; childCalls: string[]; usage: { tokens: { output: number }; replies: number };
		};
		stop: { stoppedInMs: number; quiet: { card: unknown; runs: number; stored: string[]; active: number }; stored: string[]; outcomes: string[]; causes: string[] };
		"stop-idle": { stopped: unknown; runs: number; stored: string[]; card: unknown };
		race: { ended: number; stored: string[] }[];
		lost: { waited: number; runs: number; stored: string[]; lastHeard: string[] };
		follow: { ended: unknown[]; answers: string[]; wrote: unknown[]; same: boolean; turns: number[]; half: string };
		"follow-asks": unknown;
		choosing: unknown;
		inherit: unknown;
		restart: unknown;
		foreign: unknown;
	}
	const out = () => observed as Out;
	const order = ["e:settled", "b:settled", "d:error", "a:settled", "c:settled"];

	it("brings five results as each child ends, whatever the launch order, while the parent works on", () => {
		const { five } = out();
		expect(five.endedAt.map(({ id }) => five.names[id])).toEqual(["child e", "child b", "child d", "child a", "child c"]);
		expect(five.stored).toEqual(order);
		expect(five.parts).toEqual(["child e", "child b", "child d", "child a", "child c"]);
		// The first result reached the model before the second child ended, and the parent's own work came before the last.
		const first = five.requests.find((request) => request.heard.length === 1);
		expect(first?.heard).toEqual(["e:settled"]);
		expect(first!.at).toBeLessThan(five.endedAt[1].at);
		expect(five.independentAt).toBeLessThan(five.endedAt[4].at);
		expect(five.childCalls).toEqual(["a", "b", "c", "d", "e"]);
	});

	it("stops the children with the user's Stop, wakes nobody, and tells the agent with the next message", () => {
		const { stop } = out();
		// By the Stop itself, not by the 10 s after which a turn that ignores it is cut off.
		expect(stop.stoppedInMs).toBeLessThan(10_000);
		expect(stop.quiet).toMatchObject({ runs: 1, stored: [], active: 0 });
		// Whichever ended last, the turn or a child, the card no longer says the task works.
		expect(stop.quiet.card).not.toHaveProperty("children");
		expect(stop.outcomes).toEqual(["aborted", "settled"]);
		expect([...stop.stored].sort()).toEqual(["a:aborted", "b:aborted"]);
		expect(stop.causes).toEqual(["cancelled", "cancelled"]);
		expect(out()["stop-idle"]).toEqual({ stopped: { stopped: 2 }, runs: 1, stored: [], card: { kind: "idle", interrupted: false, everRan: true } });
	});

	it("holds a child on someone else's code to its chat's effective mode, and lets the user's switch reach it", () => {
		expect(out().foreign).toEqual({
			// The open card stays the user's to answer: the denied call never ran, the one after it did.
			switched: { open: true, ran: "" },
			old: { cards: 1, ran: "1\n" },
			launched: { cards: 0, ran: "0\n1\n" },
		});
	});

	it("goes on after a restart in the middle of a batch: no call, request or result twice, and the one in line starts", () => {
		expect(out().restart).toEqual({ before: { ended: 0, asked: 3 }, stored: ["a:settled", "b:settled"], ran: "a\nb\n", childCalls: ["a", "a", "b", "b"] });
	});

	it("ends each child once and tells of it once when a Stop meets its finish", () => {
		for (const round of out().race) expect(round).toMatchObject({ ended: 3, stored: ["a", "b", "c"] });
	});

	it("loses no result to a failed request, and repeats none", () => {
		expect(out().lost).toEqual({ waited: 2, runs: 3, stored: ["a:settled"], lastHeard: ["a:settled"] });
	});

	it("lets the parent correct a child at work, ask it again with its memory, and stop another in the middle", () => {
		const { follow } = out();
		expect(follow.answers).toEqual(["port 4242", "host for 4242", ""]);
		// The second run reports its own spend, not the session's.
		expect(follow.ended).toEqual([
			{ label: "child a", outcome: "settled", output: 10 },
			{ label: "child a", outcome: "settled", run: 2, output: 5 },
			{ label: "child b", outcome: "aborted", stopCause: "agent-stopped", output: 5 },
		]);
		expect(follow).toMatchObject({ same: true, turns: [2, 1], half: "half\n", wrote: [["the port is 4242"], null, null] });
	});

	it("lets no message stand in for the user's permission, and goes on with it once nobody answered", () => {
		expect(out()["follow-asks"]).toEqual({ ran: false, ended: [{ goesOn: true, notRun: 1, answer: expect.any(String) }, { notRun: 0, answer: "done without it" }] });
	});

	it("hands a subagent the account and model of the turn that calls it, not the ones the chat moved to meanwhile", () => {
		expect(out().inherit).toEqual({ seen: [{ accountId: "contract", model: { provider: "fake", id: "fake-bash" }, thinkingLevel: null, payment: "api" }], moved: "second" });
	});

	it("tells an agent whose subagent waits for the user's choice, wakes it when that lasts, and lets it stop the wait", () => {
		expect(out().choosing).toEqual({ closed: true, atOnce: true, woken: true, childCalls: 0 });
	});
});
