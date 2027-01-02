import { beforeAll, describe, expect, it } from "vitest";
import { IN_MEMORY_LIMIT_MS, runBackgroundCommandsInMemory } from "../fixtures/in-memory";

let out: Record<string, any>;
beforeAll(async () => {
	out = (await runBackgroundCommandsInMemory()) as typeof out;
}, IN_MEMORY_LIMIT_MS);

describe("bash with background: true", () => {
	it("restarts only the live wait once, without waking the agent until its end", () => {
		expect(out.restartable).toMatchObject({ started: ["wait"], runs: 1, same: true, told: ["wait: exit code 0"] });
		expect(out.restartable.left).toBeLessThan(90_000);
	});

	it("lists a wait after switching accounts and defers the update until it exits", () => {
		expect(out.changedAccount).toMatchObject({ before: [], after: ["wait"], decision: { commands: 1 }, ended: 1 });
	});

	it("reports an interruption instead of repeating under Ask", () => {
		expect(out.changedPermission).toEqual({ started: 0, told: [expect.stringContaining("dev3 closed or restarted")] });
	});

	it("goes on after the turn, keeps the card working until its result is read, and wakes the agent with its exit code and output", () => {
		const { after } = out;
		expect(after.handed).toMatch(/^Running in the background as cmd-\w{8}\. /);
		expect(after.beside).toMatchObject({ active: ["serve:running"], card: { kind: "ended", beside: true }, working: 1 });
		// Nothing between the two turns: the card never leaves Agent is Working for a moment.
		expect(after.moves.slice(0, 4)).toEqual(["started", "ended+", "started", "ended"]);
		expect(after.soFar).toBe("so far\n");
		expect(after.told).toMatch(/ended: exit code 3 after 1 s\.\nCommand: serve\n[\s\S]*\noutput of serve\n<\/command-output>\nLog: /);
		expect(after).toMatchObject({ runs: 2, stored: ["serve: exit code 3"], active: [], results: [], working: 0, gone: null, parts: [{ command: "serve", exitCode: 3 }] });
		expect(after.spec).toMatchObject({ command: "serve", inWorktree: true, home: true });
	});
});

it("never holds the card for a service, for one silent too long, or for one the user stopped", () => {
	expect(out.waits).toEqual({
		served: ["started", "ended"], servedStill: ["dev:running"],
		held: ["started", "ended+"], silent: ["started", "ended+", "idle"], silentStill: ["quiet:running"], silentShown: "released",
		stopped: ["started", "ended+", "idle"], runs: 1,
	});
});

it("reminds of a command that hangs: an idle agent wakes with its card in place, a busy one reads only the newest, a restart repeats none", () => {
	expect(out.remind).toEqual({
		woken: { read: true, moves: ["started", "ended+", "started", "ended+"] },
		once: { seen: 1, runs: 1 },
		restarted: { runs: 2, ends: 1, old: false, filed: [] },
	});
});

describe("who ends a background command", () => {
	it("is not the user's Stop of the turn: the commands go on, and an end wakes nobody until the user speaks", () => {
		expect(out.stop).toEqual({
			left: { stopped: ["sleep 30"], active: ["serve:running", "test:running"] },
			quiet: { runs: 1, stored: [], results: ["test:exited"], active: ["serve:running"] },
			stored: ["test: exit code 0"], active: ["serve:running"],
		});
	});

	it("is dev3 when the task closes or the message that started it is edited", () => {
		expect(out.close).toEqual({ atClose: { running: [], ended: 1 }, runs: 1 });
		expect(out.edit).toEqual({ refused: { error: "RestartSealedError", stopped: [], active: ["serve:running"] }, stopped: ["serve"], stored: [], active: [], results: [], runs: 2 });
	});
});

it("asks before the start as for any command, and starts nothing the user refused", () => {
	expect(out.approve).toEqual({ before: [], summary: "bash in the background: yes", atSecond: ["yes"], ran: ["yes"] });
});

it("answers a short one in its call, wakes the agent once for ends that come close together, and loses none in a restart", () => {
	expect(out.together).toEqual({
		quick: 4, results: 5,
		early: { runs: 1, moves: ["started", "ended+"] },
		windowed: { calls: 3, stored: ["one: exit code 0", "two: exit code 0", "three: exit code 0"], moves: ["started", "ended+", "started", "ended+"] },
		atOnce: true,
		afterRestart: { waits: 1, runs: 2, stored: ["first", "still"] },
	});
});

it("keeps a PR notice out of a held call and its turn, and tells a collected end and the notice once each", () => {
	expect(out.noticed).toEqual({ held: true, taken: ["", "tool,tool", "notice 1", "one: exit code 0", "notice 2"], runs: 4, stored: ["one: exit code 0"], active: ["still:running"] });
});

describe("a bash call that takes long", () => {
	it("goes on in the background as the same command, beside its siblings, and its end comes once", () => {
		expect(out.moves).toMatchObject({ others: 1, beside: { active: ["long:running"], stopped: [] }, started: 2, stored: ["long: exit code 7"], runs: 2, active: [] });
		expect(out.moves.long).toMatch(/in the background as cmd-\w{8}\. It has no result yet/);
	});

	it("makes room for the user's message, and not for another agent's", () => {
		expect(out.speaks).toEqual({ afterAgent: [], moved: ["long"], stopped: [], heard: true, active: ["long:running"] });
	});

	it("holds a subagent's result back until the subagent has heard its end", () => {
		expect(out.child).toEqual({ early: 0, answered: "child heard tests: exit code 5", started: 1, ownNotices: 0 });
	});
});

describe("a restart of dev3", () => {
	it("tells the agent once that the command died with it, with the end of its log, and never that it finished", () => {
		expect(out.died).toEqual({ runs: 2, stored: ["serve: dev3 closed or restarted while it ran, and it was stopped; its exit code is unknown"], active: 0, ended: 1, output: true });
	});
});

