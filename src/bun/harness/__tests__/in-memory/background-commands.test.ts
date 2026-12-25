import { beforeAll, describe, expect, it } from "vitest";
import { IN_MEMORY_LIMIT_MS, runBackgroundCommandsInMemory } from "../fixtures/in-memory";

let out: Record<string, any>;
beforeAll(async () => {
	out = (await runBackgroundCommandsInMemory()) as typeof out;
}, IN_MEMORY_LIMIT_MS);

describe("bash with background: true", () => {
	it("goes on after the turn, without the card, and wakes the agent with its exit code and output", () => {
		const { after } = out;
		expect(after.handed).toMatch(/^Running in the background as cmd-\w{8}\. /);
		expect(after.beside).toMatchObject({ active: ["serve:running"], card: { kind: "idle" }, working: 1 });
		expect(after.soFar).toBe("so far\n");
		expect(after.told).toMatch(/ended: exit code 3 after 1 s\.\nCommand: serve\n[\s\S]*\noutput of serve\n<\/command-output>\nLog: /);
		expect(after).toMatchObject({ runs: 2, stored: ["serve: exit code 3"], active: [], results: [], working: 0, gone: null, parts: [{ command: "serve", exitCode: 3 }] });
		expect(after.spec).toMatchObject({ command: "serve", inWorktree: true, home: true });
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

	it("is dev3 when the task closes or the message that started it is edited", () => {
		expect(out.close).toEqual({ atClose: { running: [], ended: 1 }, runs: 1 });
		expect(out.edit).toEqual({ stopped: ["serve"], stored: [], active: [], results: [], runs: 2 });
	});
});

it("asks before the start as for any command, and starts nothing the user refused", () => {
	expect(out.approve).toEqual({ before: [], summary: "bash in the background: yes", atSecond: ["yes"], ran: ["yes"] });
});

describe("a restart of dev3", () => {
	it("tells the agent once that the command died with it, and never that it finished", () => {
		expect(out.died).toEqual({ runs: 2, stored: ["serve: dev3 closed or restarted while it ran, and it was stopped; its exit code is unknown"], active: 0, ended: 1 });
	});
});

