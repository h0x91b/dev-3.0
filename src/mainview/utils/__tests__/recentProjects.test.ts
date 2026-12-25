import { beforeEach, describe, expect, it } from "vitest";
import { getRecentProjectIds, recordProjectJump } from "../recentProjects";

beforeEach(() => {
	localStorage.clear();
});

describe("recentProjects storage", () => {
	it("moves a re-jumped project back to the front without duplicating", () => {
		recordProjectJump("a");
		recordProjectJump("b");
		recordProjectJump("a");
		expect(getRecentProjectIds()).toEqual(["a", "b"]);
	});

	it("tolerates corrupt storage", () => {
		localStorage.setItem("dev3-recent-projects-v1", "{not json");
		expect(getRecentProjectIds()).toEqual([]);
	});
});

