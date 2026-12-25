import { describe, expect, it, vi } from "vitest";

const HOME = "/home/u/.dev3.0";

vi.mock("../paths", () => ({ DEV3_HOME: "/home/u/.dev3.0" }));
vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock("../backup-exclusion", () => ({
	excludeFromBackups: vi.fn(() => Promise.resolve()),
}));

import { taskShortIdFromWorktreePath } from "../worktree-reaper";

const HARNESS_TASK = `${HOME}/harness-worktrees/proj/abcd1234/worktree`;

/** Imported dev3 tasks still live under the legacy harness root, so every place that knows task dirs keeps knowing it. */
describe("the legacy harness-worktrees root", () => {
	it("is a task root to the worktree reaper", () => {
		expect(taskShortIdFromWorktreePath(`${HARNESS_TASK}/src`)).toBe("abcd1234");
	});
});
