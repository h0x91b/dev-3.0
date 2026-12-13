import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Project } from "../../shared/types";

const ROOT = join(tmpdir(), `dev3-project-config-dir-${process.pid}`);
const WT = join(ROOT, "real", "worktree");
const LINKED = join(ROOT, "linked");

vi.mock("../data", () => ({ loadTasks: vi.fn(async () => [{ id: "t1", worktreePath: WT }]) }));

const { projectConfigDir } = await import("../project-config-dir");
const project = { id: "p1", path: join(ROOT, "project") } as Project;

beforeEach(() => {
	mkdirSync(WT, { recursive: true });
	symlinkSync(join(ROOT, "real"), LINKED);
});
afterEach(() => rmSync(ROOT, { recursive: true, force: true }));

describe("projectConfigDir", () => {
	// The CLI derives the worktree from its cwd, which may reach it through a symlinked home.
	it("matches a task's worktree reached through a symlink and returns the stored path", async () => {
		await expect(projectConfigDir(project, join(LINKED, "worktree"))).resolves.toBe(WT);
	});

	it("refuses a folder that is no task's worktree", async () => {
		await expect(projectConfigDir(project, join(ROOT, "real"))).rejects.toThrow("Not a worktree of this project");
	});
});
