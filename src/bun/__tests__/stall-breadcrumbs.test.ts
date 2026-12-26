import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetCrumbs, programCrumb, stallCrumbs, traceBlocking, traceRequest } from "../stall-breadcrumbs";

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

	it("names a request once it is answered, not while it waits", async () => {
		const waiting = Promise.withResolvers<string>();
		const answer = traceRequest("rpc getTasks", () => waiting.promise);
		expect(stallCrumbs().answered).toBeUndefined();
		waiting.resolve("tasks");
		expect(await answer).toBe("tasks");
		expect(stallCrumbs().answered).toEqual(["rpc getTasks"]);
	});

	it("never names a path, an argument or the user's own program", () => {
		expect(programCrumb(["git", "-C", "/Users/me/secret", "-c", "a.b=c", "--no-optional-locks", "status", "secret.txt"])).toBe("git status");
		expect(programCrumb(["git", "secret-alias"])).toBe("git");
		expect(programCrumb(["/opt/homebrew/bin/tmux", "kill-session", "-t", "secret"])).toBe("tmux");
		expect(programCrumb(["/Users/me/secret-project/run"])).toBe("other");
		expect(programCrumb([])).toBe("other");
	});
});
