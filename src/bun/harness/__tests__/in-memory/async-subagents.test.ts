import { beforeAll, describe, expect, it } from "vitest";
import { IN_MEMORY_LIMIT_MS, runAsyncSubagentsInMemory } from "../fixtures/in-memory";

let observed: unknown;
beforeAll(async () => {
	observed = await runAsyncSubagentsInMemory();
}, IN_MEMORY_LIMIT_MS);

describe("subagents beside their parent (H13a)", () => {
	interface Out {
		five: {
			independentAt: number; requests: { at: number; heard: string[] }[]; stored: string[]; endedAt: { at: number; id: string }[]; names: Record<string, string>; sizes: number[];
			beside: { active: string[]; running: string | null; card: unknown }; after: { active: number; results: number; card: unknown }; parts: string[]; childCalls: string[]; usage: { tokens: { output: number }; replies: number };
		};
		own: { stored: string[]; toldOf: number[]; started: unknown[]; refused: boolean; children: { tools: string[]; instructed: boolean }[]; parentReadsInstructions: boolean };
		instant: { stored: string[]; runs: number };
		queue: { most: number; stored: string[]; started: number };
		stop: { stoppedInMs: number; quiet: { card: unknown; runs: number; stored: string[]; active: number }; stored: string[]; outcomes: string[]; causes: string[] };
		one: { left: string[]; stored: string[]; causes: (string | null)[] };
		"stop-idle": { stopped: unknown; runs: number; stored: string[]; card: unknown };
		race: { ended: number; stored: string[] }[];
		isolation: { left: number; main: string[]; extra: string[] };
		update: { asked: { card: unknown; active: string[] }; decision: string; early: boolean; restartedAfterMs: number; atRestart: string[]; stored: string[]; ran: boolean; causes: string[] };
		"asks-early": { running: boolean; changes: string[] };
		approve: { who: string; wrong: unknown; right: unknown; ran: string; stored: string[] };
		confirms: { asked: string[]; ran: string; stored: string[] };
		"confirms-stop": { cards: number; ran: boolean; open: unknown };
		lost: { waited: number; runs: number; stored: string[]; lastHeard: string[] };
		edit: { stored: string[]; active: number; results: number };
		follow: { ended: unknown[]; answers: string[]; wrote: unknown[]; same: boolean; turns: number[]; half: string };
		"follow-asks": unknown;
		foreign: unknown;
		workers: number;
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

	it("lets the parent end its turn beside running children, keeps the task at work, and wakes it for each result left", () => {
		const { five } = out();
		expect(five.beside).toEqual({ active: ["child a", "child c"], running: null, card: { kind: "ended", outcome: "settled", children: true } });
		expect(five.after).toMatchObject({ active: 0, results: 0 });
		expect(five.after.card).not.toHaveProperty("children");
		expect(five.sizes.filter((size, index) => size !== five.sizes[index - 1])).toEqual([1, 2, 3, 4, 5, 4, 3, 2, 1, 0]);
	});

	it("counts what the children spent once, in the parent's usage", () => {
		const { usage, requests } = out().five;
		// 5 output tokens a reply: the parent's, and the four children's that answered.
		expect(usage).toMatchObject({ replies: requests.length, tokens: { output: 5 * (requests.length + 4) } });
	});

	it("runs the user's own subagent by its name, read-only and on their instructions, and still goes on with it once deleted", () => {
		const { own } = out();
		expect(own.refused).toBe(true);
		expect(own.stored).toEqual(["r:error", "r:settled"]);
		expect(own.started).toEqual([{ role: "scout", own: "Reviewer", goesOn: false }, { role: "scout", own: "Reviewer", goesOn: true }]);
		expect(own.children.length).toBeGreaterThanOrEqual(2);
		for (const child of own.children) expect(child).toEqual({ tools: ["find", "grep", "ls", "read"], instructed: true });
		expect(own.parentReadsInstructions).toBe(false);
		expect(own.toldOf).toContain(1);
	});

	it("delivers children as fast as their own launch, together, once each", () => {
		expect(out().instant.stored).toEqual(["a:settled", "b:settled", "c:settled"]);
	});

	it("queues past the running limit, starts the next as a slot frees, and refuses past the outstanding one", () => {
		expect(out().queue).toMatchObject({ most: 2, started: 4 });
		expect([...out().queue.stored].sort()).toEqual(["a:settled", "b:settled", "c:settled", "d:settled"]);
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

	it("stops one child alone and tells the agent at once", () => {
		const { one } = out();
		expect(one.left).toEqual(["child a", "child c"]);
		expect(one.stored[0]).toBe("b:aborted");
		expect([...one.stored].sort()).toEqual(["a:settled", "b:aborted", "c:settled"]);
		expect(one.causes).toEqual(["user-aborted", null, null]);
	});

	it("holds a child on someone else's code to its chat's effective mode, and lets the user's switch reach it", () => {
		expect(out().foreign).toEqual({
			// The open card stays the user's to answer: the denied call never ran, the one after it did.
			switched: { open: true, ran: "" },
			old: { cards: 1, ran: "1\n" },
			launched: { cards: 0, ran: "0\n1\n" },
		});
	});

	it("ends each child once and tells of it once when a Stop meets its finish", () => {
		for (const round of out().race) expect(round).toMatchObject({ ended: 3, stored: ["a", "b", "c"] });
	});

	it("keeps two chats of a task apart", () => {
		expect(out().isolation).toMatchObject({ left: 1, main: [], extra: ["a:settled"] });
	});

	it("holds an app update for a child that waits for the user or hangs only up to its own limits", () => {
		const { update } = out();
		expect(update.asked.active).toEqual(["child asks:approval", "child hangs:running"]);
		// The board names the subagent that asks, so its question never reads as the agent's own (review 2674 N3).
		// It may ask before or after its parent's turn ends, and the end must not take the question off the card.
		expect(update.asked.card).toMatchObject({ approval: "subagent “child asks”: bash: echo never >> asked.txt" });
		expect(update.decision).toBe("deferred");
		expect(update.early).toBe(false);
		expect(update.restartedAfterMs).toBeLessThan(15_000);
		// A person asked for it: no turn tells the parent before the restart is over, then each is told once.
		expect(update.atRestart).toEqual([]);
		expect([...update.stored].sort()).toEqual(["asks:settled", "hangs:aborted"]);
		expect([...update.causes].sort()).toEqual(["child asks:settled:-:1", "child hangs:aborted:idle-deadline:0"]);
		expect(update.ran).toBe(false);
	});

	it("asks for each child by name, one card at a time, also after the parent's turn, and runs only what was approved", () => {
		expect(out().approve).toEqual({ who: "child asks", wrong: { decided: false }, right: { decided: true }, ran: "approved\n", stored: ["asks:settled"] });
		expect(out().confirms.asked).toHaveLength(4);
		expect(out().confirms).toMatchObject({ ran: "a0\n", stored: ["a:settled", "b:settled"] });
		expect(out()["confirms-stop"]).toEqual({ cards: 1, ran: false, open: null });
	});

	it("keeps the card on the user while a child asks, through its parent's end and the next turn", () => {
		expect(out()["asks-early"]).toEqual({ running: true, changes: ["confirm:user-questions", "ended:user-questions", "started:user-questions", "ended:user-questions"] });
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

	it("leaves nothing of an edited message's children on the new branch", () => {
		expect(out().edit).toMatchObject({ stored: [], active: 0, results: 0 });
	});

	it("gives two chats at once a worker each, and a chat's children none of their own", () => {
		expect(out().workers).toBe(2);
	});
});
