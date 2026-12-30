import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { existsSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import type { Project, Task } from "../../shared/types";

const TEST_HOME = vi.hoisted(() => `${process.env.DEV3_TEST_ROOT}/worktree-parallel-checkout`);

vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock("../paths", () => ({ DEV3_HOME: TEST_HOME }));
vi.mock("../backup-exclusion", () => ({ excludeFromBackups: vi.fn(async () => {}) }));
vi.mock("../spawn", async () => (await import("./git-test-helpers")).createSpawnMock());

import { _resetFetchState, createWorktree } from "../git";
import { cleanup, createTestRepo, g, spawnedCommands, type TestRepo } from "./git-test-helpers";

// Above git's checkout.thresholdForParallelism (100), or no worker ever starts.
const FILES = 150;

function project(path: string): Project {
	return { id: "p", name: "T", path, setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" };
}
function task(id: string): Task {
	return {
		id: `${id}-0000-0000-0000-000000000000`, seq: 1, projectId: "p", title: "t", description: "",
		status: "in-progress", baseBranch: "main", worktreePath: null, branchName: null, groupId: null,
		variantIndex: null, agentId: null, configId: null, createdAt: "", updatedAt: "",
		// Under DEV3_HOME the sandbox path appears twice, past the 220 characters git on Windows allows for a worktree.
		taskDirLocation: "project",
	};
}

let repo: TestRepo;
let before: number;
const adds = () => spawnedCommands.slice(before).map((cmd) => cmd.join(" ")).filter((cmd) => cmd.includes("worktree add"));

beforeEach(() => {
	_resetFetchState();
	repo = createTestRepo();
	for (let i = 0; i < FILES; i++) writeFileSync(join(repo.local, `f${i}.txt`), `${i}\n`);
	g("git add .", repo.local);
	g("git commit -q -m files", repo.local);
	g("git push -q origin main", repo.local);
	before = spawnedCommands.length;
});
afterEach(() => cleanup(repo));

it("writes the files with 4 workers for that command only, and leaves a value the user set alone", async () => {
	const config = () => readFileSync(join(repo.local, ".git", "config"), "utf-8");

	const parallel = await createWorktree(project(repo.local), task("e1e1e1e1"));

	expect(adds()).toEqual([expect.stringContaining("-c checkout.workers=4 worktree add")]);
	expect(g("git status --porcelain", parallel.worktreePath)).toBe("");
	expect(config()).not.toContain("workers");

	g("git config checkout.workers 2", repo.local);
	before = spawnedCommands.length;
	await createWorktree(project(repo.local), task("e2e2e2e2"));

	expect(adds()).toHaveLength(1);
	expect(adds()[0]).not.toContain("checkout.workers");
});

it.each([
	{ filter: "off", rules: null, worktreeAdds: 2 },
	{ filter: "on", rules: { cone: false, patterns: ["/*", "!/f0.txt"] }, worktreeAdds: 1 },
])("a parallel checkout that fails is done again the ordinary way, on the same variant branch (file filter $filter)", async ({ rules, worktreeAdds }) => {
	g("git branch feat/x", repo.local);
	// A real failure in the middle of the checkout, only while the worker setting is in force.
	const smudge = `case "$GIT_CONFIG_PARAMETERS" in *checkout.workers*) exit 1;; esac; cat`;
	writeFileSync(join(repo.local, ".git", "config"), `${readFileSync(join(repo.local, ".git", "config"), "utf-8")}\n[filter "x"]\n\tsmudge = "${smudge.replaceAll('"', '\\"')}"\n\tclean = cat\n\trequired = true\n`);
	writeFileSync(join(repo.local, ".git", "info", "attributes"), "f149.txt filter=x\n");

	const created = await createWorktree(project(repo.local), task("e3e3e3e3"), "feat/x", "feat/x-v1", { filterRulesAt: async () => rules });

	const withWorkers = spawnedCommands.slice(before).filter((cmd) => cmd.includes("checkout.workers=4"));
	expect(withWorkers).toHaveLength(1);
	expect(adds()).toHaveLength(worktreeAdds);
	expect(existsSync(join(created.worktreePath, "f149.txt"))).toBe(true);
	expect(existsSync(join(created.worktreePath, "f0.txt"))).toBe(rules === null);
	expect(created).toMatchObject({ branchName: "feat/x-v1" });
	expect(created.variantBranchesKept).toBeUndefined();
	expect(g("git status --porcelain", created.worktreePath)).toBe("");
});
