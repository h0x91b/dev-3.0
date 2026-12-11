import { describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HOME = "/home/u/.dev3.0";

vi.mock("../paths", () => ({ DEV3_HOME: "/home/u/.dev3.0" }));
vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock("../backup-exclusion", () => ({
	excludeFromBackups: vi.fn(() => Promise.resolve()),
	HARNESS_WORKTREES_ROOT: "/home/u/.dev3.0/harness-worktrees",
}));

import { taskShortIdFromWorktreePath } from "../worktree-reaper";
import { isDev3OwnedFolder } from "../../shared/agent-hooks";
import { isDev3TrustPath } from "../codex-config";
import { isInProjectStatePath } from "../cow-clone";
import { taskContainerDir } from "../conversation-parse";
import { ensureInProjectStorageDirs, IN_PROJECT_GITIGNORE } from "../in-project-storage";
import { excludeFromBackups } from "../backup-exclusion";

const HARNESS_TASK = `${HOME}/harness-worktrees/proj/abcd1234/worktree`;

/** Every place that knows where task dirs live must know the harness root too (review W4 of <pr:2563>). */
describe("the harness-worktrees root", () => {
	it("is a task root to the worktree reaper", () => {
		expect(taskShortIdFromWorktreePath(`${HARNESS_TASK}/src`)).toBe("abcd1234");
	});

	it("is a dev3-owned folder for hook injection and codex trust", () => {
		expect(isDev3OwnedFolder(HARNESS_TASK, { DEV3_HOME: HOME })).toBe(true);
		expect(isDev3TrustPath(HARNESS_TASK, HOME)).toBe(true);
	});

	it("is never cloned into a task's worktree from the project", () => {
		expect(isInProjectStatePath(".dev3/harness-worktrees/abcd1234/worktree")).toBe(true);
	});

	it("holds a harness task's conversation dumps", () => {
		expect(taskContainerDir(HOME, "proj", "abcd1234", "harness-worktrees")).toBe(`${HOME}/harness-worktrees/proj/abcd1234`);
	});

	it("ignores itself in the project's git and stays out of backups, only once a harness task needs it", async () => {
		const project = mkdtempSync(join(tmpdir(), "dev3-harness-root-"));
		try {
			await ensureInProjectStorageDirs(project);
			expect(existsSync(join(project, ".dev3", "harness-worktrees"))).toBe(false);

			await ensureInProjectStorageDirs(project, { harness: true });
			expect(readFileSync(join(project, ".dev3", "harness-worktrees", ".gitignore"), "utf8")).toBe(IN_PROJECT_GITIGNORE);
			expect(excludeFromBackups).toHaveBeenCalledWith(join(project, ".dev3", "harness-worktrees"));
		} finally {
			rmSync(project, { recursive: true, force: true });
		}
	});
});
