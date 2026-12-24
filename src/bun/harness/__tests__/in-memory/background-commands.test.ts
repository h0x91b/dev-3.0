import { beforeAll, describe, expect, it } from "vitest";
import { IN_MEMORY_LIMIT_MS, runBackgroundCommandsInMemory } from "../fixtures/in-memory";

let out: Record<string, any>;
beforeAll(async () => {
	out = (await runBackgroundCommandsInMemory()) as typeof out;
}, IN_MEMORY_LIMIT_MS);

describe("bash with background: true", () => {
	it("is offered with its reader and the advice when to use it", () => {
		expect(out.schema).toEqual({ tool: true, flag: true, advice: true });
	});

	it("goes on after the turn, without the card, and wakes the agent with its exit code and output", () => {
		const { after } = out;
		expect(after.handed).toMatch(/^Running in the background as cmd-\w{8}\. /);
		expect(after.beside).toMatchObject({ active: ["serve:running"], card: { kind: "idle" }, working: 1 });
		expect(after.soFar).toBe("so far\n");
		expect(after.told).toMatch(/ended: exit code 3 after 1 s\.\nCommand: serve\n[\s\S]*\noutput of serve\n<\/command-output>\nLog: /);
		expect(after).toMatchObject({ runs: 2, stored: ["serve: exit code 3"], active: [], results: [], working: 0, gone: null, parts: [{ command: "serve", exitCode: 3 }] });
		expect(after.spec).toMatchObject({ command: "serve", inWorktree: true, home: true });
	});

	it("tells the running turn of an end, and the start before the end however fast it is", () => {
		expect(out.during).toEqual({ runs: 1, stored: ["test: exit code 0"] });
		expect(out.instant).toEqual({ order: ["handle", "end"], stored: ["true: exit code 0"], started: 1, ended: 1 });
	});

	it("wakes the agent once for commands that end together", () => {
		expect(out.together).toEqual({ runs: 2, stored: ["a: exit code 0", "b: exit code 0", "c: exit code 0"] });
	});

	it("refuses a start past the limit and says what runs", () => {
		expect(out.limit.refused).toMatch(/^not started: 2 background commands already run in this chat \(cmd a; cmd b\)/);
		expect(out.limit.ran).toEqual(["a", "b", "next"]);
	});

	it("lets the agent list, read and stop one, whose end then comes as the answer only", () => {
		const { said, ...rest } = out.agent;
		expect(said[0]).toBe("cmd is running, N s so far: serve");
		expect(said[1]).toContain("\nso far\n");
		expect(said[2]).toMatch(/^\[dev3\] Background command cmd ended: you stopped it/);
		expect(said.slice(3)).toEqual(["no background command cmd-nothere in this chat", "No background command is running."]);
		expect(rest).toEqual({ stored: [], runs: 1, results: [] });
	});
});

describe("who ends a background command", () => {
	it("is not the user's Stop of the turn: the commands go on, and an end wakes nobody until the user speaks", () => {
		expect(out.stop).toEqual({
			left: { stopped: [], active: ["serve:running", "test:running"] },
			quiet: { runs: 1, stored: [], results: ["test:exited"], active: ["serve:running"] },
			stored: ["test: exit code 0"], active: ["serve:running"],
		});
	});

	it("is the user's Stop in the panel, which wakes no idle agent", () => {
		expect(out["user-stop"]).toEqual({ stopped: { stopped: 1 }, late: { stopped: 0 }, quiet: { runs: 1, stored: [], results: ["serve:stopped"], active: [] }, stored: ["serve: the user stopped it"] });
	});

	it("is the command itself when a stop comes too late, and it ends once", () => {
		expect(out.race).toEqual({ ended: 1, stored: ["serve: exit code 7"] });
	});

	it("is dev3 when the task closes or the message that started it is edited", () => {
		expect(out.close).toEqual({ atClose: { running: [], ended: 1 }, runs: 1 });
		expect(out.edit).toEqual({ stopped: ["serve"], stored: [], active: [], results: [], runs: 2 });
	});
});

it("asks before the start as for any command, and starts nothing the user refused", () => {
	expect(out.approve).toEqual({ before: [], summary: "bash in the background: yes", atSecond: ["yes"], ran: ["yes"] });
});

it("outlives its chat's idle worker, and another worker hears its end, lists the rest and stops it", () => {
	expect(out["worker-gone"]).toEqual({
		beside: { workers: 2, neighbourAlive: true, running: ["serve", "test"], active: ["serve:running", "test:running"], stopped: [] },
		after: { mineAlive: false, runs: 2, stored: ["test: exit code 2"], listed: "cmd is running, N s so far: serve", stopped: ["serve"], active: [], outcomes: ["settled", "settled"] },
	});
});

describe("a restart of dev3", () => {
	it("waits a while for a running command when nobody asked for it, and not at all when a person did", () => {
		expect(out.restart).toEqual({ update: { waited: true, running: ["serve"] }, person: { waited: false, running: ["serve"] } });
	});

	it("tells the agent once that the command died with it, and never that it finished", () => {
		expect(out.died).toEqual({ runs: 2, stored: ["serve: dev3 closed or restarted while it ran, and it was stopped; its exit code is unknown"], active: 0, ended: 1 });
	});
});

it("brings a result again that only a failed request carried", () => {
	expect(out.lost).toEqual({ stored: ["test: exit code 0"] });
});
