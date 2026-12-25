import { describe, expect, it } from "vitest";
import { inProjectDataDir, inProjectRoot, projectDataDir, projectTasksFile, taskDirFor } from "../../shared/project-storage";

const HOME = "/home/u/.dev3.0";
const HOME_PROJECT = { path: "/src/repo" };
const IN_PROJECT = { path: "/src/repo", storageRoot: "project" as const };
const TASK_ID = "abcd1234-0000-0000-0000-000000000000";

describe("data dirs", () => {
	it("resolves the project folder when the project stores in-project", () => {
		expect(inProjectRoot("/src/repo/")).toBe("/src/repo/.dev3");
		expect(inProjectDataDir("/src/repo")).toBe("/src/repo/.dev3/data");
		expect(projectDataDir(HOME, IN_PROJECT)).toBe("/src/repo/.dev3/data");
		expect(projectTasksFile(HOME, IN_PROJECT)).toBe("/src/repo/.dev3/data/tasks.json");
	});
});

describe("taskDirFor", () => {
	it("follows the task's stamp, not the project's current setting", () => {
		expect(taskDirFor(HOME, IN_PROJECT, { id: TASK_ID })).toBe(`${HOME}/worktrees/src-repo/abcd1234`);
		expect(taskDirFor(HOME, HOME_PROJECT, { id: TASK_ID, taskDirLocation: "project" })).toBe("/src/repo/.dev3/worktrees/abcd1234");
	});

	it("prefers a stored worktreePath under either root, ignoring one under neither", () => {
		const inProjectStored = "/src/repo/.dev3/worktrees/abcd1234/worktree";
		expect(taskDirFor(HOME, HOME_PROJECT, { id: TASK_ID, worktreePath: inProjectStored })).toBe("/src/repo/.dev3/worktrees/abcd1234");
		const homeStored = `${HOME}/worktrees/src-repo/abcd1234/worktree`;
		expect(taskDirFor(HOME, IN_PROJECT, { id: TASK_ID, taskDirLocation: "project", worktreePath: homeStored })).toBe(
			`${HOME}/worktrees/src-repo/abcd1234`,
		);
		// A stored worktreePath under neither root is ignored.
		expect(taskDirFor(HOME, HOME_PROJECT, { id: TASK_ID, worktreePath: "/elsewhere/abcd1234/worktree" })).toBe(
			`${HOME}/worktrees/src-repo/abcd1234`,
		);
	});
});

