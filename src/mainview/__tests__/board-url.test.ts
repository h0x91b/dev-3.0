import { afterEach, describe, expect, it, vi } from "vitest";
import { boardUrlView, leaveBoardUrl, resetBoardUrlForTests, takeBoardUrlProject } from "../board-url";

function open(search: string): void {
	window.history.replaceState(null, "", `/${search}`);
	resetBoardUrlForTests();
}

afterEach(() => {
	open("");
	vi.restoreAllMocks();
});

describe("?project=…&view=…", () => {
	it("keeps the board across a task opened on it, and drops both once the user leaves the project", () => {
		open("?project=p1&view=demo%3Amain&streamer=on#x");
		// The dashboard shown while the projects load is not the user leaving.
		leaveBoardUrl(null);
		expect(takeBoardUrlProject()).toBe("p1");
		leaveBoardUrl("p1");
		expect(boardUrlView({ kind: "project", id: "p1" })).toBe("demo:main");
		leaveBoardUrl("p2");
		expect(boardUrlView({ kind: "project", id: "p1" })).toBeNull();
		expect(window.location.search + window.location.hash).toBe("?streamer=on#x");
	});
});
