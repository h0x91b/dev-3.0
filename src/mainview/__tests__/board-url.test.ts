import { afterEach, describe, expect, it, vi } from "vitest";
import { boardUrlView, clearBoardUrlView, isPageReload, leaveBoardUrl, parseBoardUrl, resetBoardUrlForTests, takeBoardUrlProject } from "../board-url";

function open(search: string): void {
	window.history.replaceState(null, "", `/${search}`);
	resetBoardUrlForTests();
}

afterEach(() => {
	open("");
	vi.restoreAllMocks();
});

describe("?project=…&view=…", () => {
	it("reads both, and treats blanks as absent", () => {
		expect(parseBoardUrl("?project=p1&view=demo%3Amain")).toEqual({ projectId: "p1", viewId: "demo:main" });
		expect(parseBoardUrl("?project=&view=%20")).toEqual({ projectId: null, viewId: null });
	});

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

	it("without a project the view applies to whichever board opens", () => {
		open("?view=builtin%3Atable");
		expect(boardUrlView({ kind: "space", id: "s1" })).toBe("builtin:table");
		clearBoardUrlView();
		expect(boardUrlView({ kind: "space", id: "s1" })).toBeNull();
	});

	it("tells a reload from a visit", () => {
		vi.spyOn(performance, "getEntriesByType").mockReturnValue([{ type: "reload" }] as never);
		expect(isPageReload()).toBe(true);
		vi.spyOn(performance, "getEntriesByType").mockReturnValue([{ type: "navigate" }] as never);
		expect(isPageReload()).toBe(false);
	});
});
