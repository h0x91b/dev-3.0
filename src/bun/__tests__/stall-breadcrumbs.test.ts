import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetCrumbs, programCrumb, stallCrumbs, traceBlocking, traceJob } from "../stall-breadcrumbs";

describe("stall breadcrumbs", () => {
	beforeEach(() => { vi.useFakeTimers(); });
	afterEach(() => { forgetCrumbs(); vi.useRealTimers(); });

	const block = (name: string, ms: number) => traceBlocking(name, () => { vi.advanceTimersByTime(ms); });

	it("adds up repeated blocking work and leaves out what is too short to matter", () => {
		block("start git status", 30);
		block("start git status", 40);
		block("sync tmux", 900);
		block("log write", 1);
		expect(stallCrumbs().blocking).toEqual([{ name: "sync tmux", ms: 900 }, { name: "start git status", ms: 70, count: 2 }]);
	});

	it("still names blocking work that threw", () => {
		expect(() => traceBlocking("sync git", () => { vi.advanceTimersByTime(50); throw new Error("x"); })).toThrow("x");
		expect(stallCrumbs().blocking).toEqual([{ name: "sync git", ms: 50 }]);
	});

	it("names open jobs and those that ended since the last tick, the longest first", async () => {
		let end!: () => void;
		const clone = traceJob("worktree clone", () => new Promise<void>((resolve) => { end = resolve; }));
		vi.advanceTimersByTime(4_000);
		await traceJob("board write", async () => { vi.advanceTimersByTime(300); });
		expect(stallCrumbs().inFlight).toEqual([{ name: "worktree clone", ms: 4_300 }, { name: "board write", ms: 300 }]);

		forgetCrumbs();
		expect(stallCrumbs().inFlight, "an open job outlives the tick").toEqual([{ name: "worktree clone", ms: 4_300 }]);
		end();
		await clone;
		forgetCrumbs();
		expect(stallCrumbs()).toEqual({ blocking: undefined, inFlight: undefined });
	});

	it("forgets a job that failed and passes its error on", async () => {
		await expect(traceJob("port scan", async () => { throw new Error("lsof"); })).rejects.toThrow("lsof");
		forgetCrumbs();
		expect(stallCrumbs().inFlight).toBeUndefined();
	});

	it("never names a path, an argument or the user's own program", () => {
		expect(programCrumb(["git", "-C", "/Users/me/secret", "-c", "a.b=c", "--no-optional-locks", "status", "secret.txt"])).toBe("git status");
		expect(programCrumb(["git", "secret-alias"])).toBe("git");
		expect(programCrumb(["/opt/homebrew/bin/tmux", "kill-session", "-t", "secret"])).toBe("tmux");
		expect(programCrumb(["/Users/me/secret-project/run"])).toBe("other");
		expect(programCrumb([])).toBe("other");
	});
});
