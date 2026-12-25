import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Project, Task } from "../../shared/types";
import { parseDeepLink } from "../../shared/deep-link";

vi.mock("../spaces-data", () => ({
	loadSpacesFile: vi.fn(() => Promise.resolve({ version: 1, spaces: [], order: [] })),
}));

vi.mock("../data", () => ({
	loadProjects: vi.fn(),
	loadVirtualProjects: vi.fn(() => Promise.resolve([])),
	loadTasks: vi.fn(),
}));

import * as data from "../data";
import { resolveDeepLink } from "../deep-link";

const project = (id: string): Project => ({ id } as Project);
const task = (id: string, status: Task["status"] = "in-progress", extra: Partial<Task> = {}): Task =>
	({ id, status, ...extra } as Task);

describe("parseDeepLink", () => {
	it("parses task, project and new-task links (host case-insensitive, trailing slash tolerated), rejects the rest", () => {
		expect(parseDeepLink("dev3://task/abc-123")).toEqual({ kind: "task", taskId: "abc-123" });
		expect(parseDeepLink("dev3://project/p1/")).toEqual({ kind: "project", projectId: "p1" });
		expect(parseDeepLink("dev3://TASK/AbC")).toEqual({ kind: "task", taskId: "AbC" });
		expect(parseDeepLink("dev3://new-task?project=p1&text=hello%20world")).toEqual({ kind: "new-task", projectId: "p1", text: "hello world" });
		expect(parseDeepLink("dev3://new-task")).toEqual({ kind: "new-task", projectId: undefined, text: undefined });
		// Rejects the wrong scheme, an unknown host, a missing id and a non-URL.
		for (const raw of ["https://task/abc", "dev3://bogus/abc", "dev3://task/", "not a url"]) {
			expect(parseDeepLink(raw), raw).toBeNull();
		}
	});
});

describe("resolveDeepLink", () => {
	beforeEach(() => {
		vi.mocked(data.loadProjects).mockResolvedValue([project("p1"), project("p2")]);
		vi.mocked(data.loadVirtualProjects).mockResolvedValue([project("ops")]);
		vi.mocked(data.loadTasks).mockImplementation(async (p: Project) =>
			p.id === "p2" ? [task("t-in-p2")] : [],
		);
	});

	it("resolves a task to its owning project, and an unknown task to null", async () => {
		expect(await resolveDeepLink({ kind: "task", taskId: "t-in-p2" })).toEqual({
			kind: "task",
			taskId: "t-in-p2",
			projectId: "p2",
		});
		expect(await resolveDeepLink({ kind: "task", taskId: "ghost" })).toBeNull();
	});
});

