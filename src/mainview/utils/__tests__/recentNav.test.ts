import { beforeEach, describe, expect, it } from "vitest";
import { navKey } from "../recentNav";
import { getRecentTaskIds, recordTaskVisit } from "../recentTasks";

beforeEach(() => {
	localStorage.clear();
});

describe("recentTasks", () => {
	it("records visits newest-first without duplicates", () => {
		recordTaskVisit("a");
		recordTaskVisit("b");
		recordTaskVisit("a");
		expect(getRecentTaskIds()).toEqual(["a", "b"]);
	});
});

describe("recentNav", () => {
	it("prefixes keys by kind so a project and a task with one id never collide", () => {
		expect(navKey("project", "x")).toBe("p:x");
		expect(navKey("task", "x")).toBe("t:x");
	});
});
