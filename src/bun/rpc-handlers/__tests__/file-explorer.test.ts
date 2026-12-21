import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tmp = mkdtempSync(join(tmpdir(), "dev3-file-explorer-"));
const worktree = join(tmp, "worktree");
const projectDir = join(tmp, "project");
const extraDir = join(tmp, "extra");

vi.mock("../../data", () => ({
	getProject: vi.fn(async (projectId: string) => {
		if (projectId === "virtual") return { id: "virtual", kind: "virtual", path: "" };
		return { id: "proj-1", kind: "git", path: projectDir };
	}),
	getTask: vi.fn(async (_project: unknown, taskId: string) => {
		if (taskId === "no-worktree") return { id: taskId, worktreePath: null };
		return { id: "task-1", worktreePath: worktree };
	}),
}));
vi.mock("../shared", () => ({
	log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

// The fixtures are plain temp dirs: `git ls-files --ignored` is served from here.
let ignoredOutput: string[] | null = [];
const runGit = vi.fn(async (_cmd: string[], _cwd: string) =>
	ignoredOutput === null
		? { ok: false, stdout: "", stderr: "not a git repository" }
		: { ok: true, stdout: ignoredOutput.join("\0"), stderr: "" },
);
vi.mock("../../git", () => ({ run: (...args: unknown[]) => runGit(...(args as [string[], string])) }));

vi.mock("../../project-folders", () => ({
	SAFE_GIT_ARGS: ["-c", "safe.bareRepository=explicit", "-c", "core.fsmonitor=false"],
	clearProjectFoldersCache: vi.fn(),
	resolveProjectFolders: vi.fn(async () => [
		{ path: extraDir, displayPath: extraDir, name: "extra", source: "claude", exists: true },
		{ path: join(tmp, "gone"), displayPath: join(tmp, "gone"), name: "gone", source: "dev3", exists: false },
	]),
}));

import { fileExplorerHandlers } from "../file-explorer";

const list = fileExplorerHandlers.listExplorerDirectory;

beforeAll(() => {
	mkdirSync(join(worktree, ".git"), { recursive: true });
	mkdirSync(join(worktree, "src", "deep"), { recursive: true });
	mkdirSync(join(worktree, "node_modules"), { recursive: true });
	mkdirSync(join(worktree, "Zeta"), { recursive: true });
	mkdirSync(join(worktree, "..cfg"), { recursive: true });
	writeFileSync(join(worktree, "README.md"), "# hi\n");
	writeFileSync(join(worktree, "a.log"), "log\n");
	writeFileSync(join(worktree, ".env.example"), "X=1\n");
	writeFileSync(join(worktree, "file10.ts"), "");
	writeFileSync(join(worktree, "file2.ts"), "");
	writeFileSync(join(worktree, "src", "index.ts"), "export {};\n");
	symlinkSync(join(worktree, "missing-target"), join(worktree, "broken-link"));
	symlinkSync("src", join(worktree, "src-link"));
	symlinkSync("README.md", join(worktree, "readme-link"));
	symlinkSync(join(worktree, "src"), join(worktree, "src-abs-link"));
	mkdirSync(projectDir, { recursive: true });
	writeFileSync(join(projectDir, "main.txt"), "main\n");
	mkdirSync(join(extraDir, "lib"), { recursive: true });
	writeFileSync(join(extraDir, "notes.md"), "");
});

afterAll(() => {
	rmSync(tmp, { recursive: true, force: true });
});

beforeEach(() => {
	ignoredOutput = [];
	runGit.mockClear();
});

describe("listExplorerDirectory", () => {
	it("lists the task worktree root (dirs first, natural order, .git hidden, dotfiles kept) and a '..'-prefixed folder", async () => {
		const listing = await list({ projectId: "proj-1", taskId: "task-1" });
		expect(listing.root).toBe(worktree);
		expect(listing.error).toBeUndefined();
		expect(listing.entries.map((e) => e.name)).toEqual([
			"..cfg", "node_modules", "src", "src-abs-link", "src-link", "Zeta",
			".env.example", "a.log", "file2.ts", "file10.ts", "readme-link", "README.md",
		]);
		const src = listing.entries.find((e) => e.name === "src");
		expect(src).toMatchObject({ kind: "directory", relPath: "src", path: join(worktree, "src") });
		{
			const listing = await list({ projectId: "proj-1", taskId: "task-1", relPath: "..cfg" });
			expect(listing.error).toBeUndefined();
			expect(listing.relPath).toBe("..cfg");
		}
	});

	it("marks symlinks with their stored target and keeps the target's kind", async () => {
		const listing = await list({ projectId: "proj-1", taskId: "task-1" });
		const byName = (name: string) => listing.entries.find((e) => e.name === name);
		expect(byName("src-link")).toMatchObject({ kind: "directory", linkTarget: "src" });
		expect(byName("readme-link")).toMatchObject({ kind: "file", linkTarget: "README.md" });
		expect(byName("src-abs-link")).toMatchObject({ kind: "directory", linkTarget: join(worktree, "src") });
		expect(byName("src")?.linkTarget).toBeUndefined();
	});

	it("marks direct children that git reports as ignored, not deeper ones", async () => {
		ignoredOutput = ["a.log", "node_modules/", "src/deep/", "src/deep/x.log"];
		const listing = await list({ projectId: "proj-1", taskId: "task-1" });
		const ignored = listing.entries.filter((e) => e.ignored).map((e) => e.name);
		expect(ignored).toEqual(["node_modules", "a.log"]);
		expect(runGit.mock.calls[0][0]).toContain("--ignored");
		expect(runGit.mock.calls[0][1]).toBe(worktree);
	});

	it("lists a nested directory by relative path and keys ignored names to it", async () => {
		ignoredOutput = ["src/deep/"];
		const listing = await list({ projectId: "proj-1", taskId: "task-1", relPath: "src/" });
		expect(listing.relPath).toBe("src");
		expect(listing.entries.map((e) => [e.relPath, e.ignored])).toEqual([
			["src/deep", true],
			["src/index.ts", false],
		]);
	});

	it("marks everything inside an ignored folder without asking git", async () => {
		const listing = await list({ projectId: "proj-1", taskId: "task-1", relPath: "src", insideIgnored: true });
		expect(listing.entries.every((e) => e.ignored)).toBe(true);
		expect(runGit).not.toHaveBeenCalled();
	});

	it("still lists, undimmed, when the root is not a git repo", async () => {
		ignoredOutput = null;
		const listing = await list({ projectId: "proj-1", taskId: "task-1" });
		expect(listing.entries.length).toBeGreaterThan(0);
		expect(listing.entries.every((e) => !e.ignored)).toBe(true);
	});

	it("uses the project checkout when no task is given", async () => {
		const listing = await list({ projectId: "proj-1" });
		expect(listing.root).toBe(projectDir);
		expect(listing.entries.map((e) => e.name)).toEqual(["main.txt"]);
	});

	it("refuses an escaping path, reports not-found for a missing dir or a file, and no-root without a root", async () => {
		for (const relPath of ["..", "../project", "src/../../project"]) {
			const listing = await list({ projectId: "proj-1", taskId: "task-1", relPath });
			expect(listing.error).toBe("outside-root");
			expect(listing.entries).toEqual([]);
		}
		{
			expect((await list({ projectId: "proj-1", taskId: "task-1", relPath: "nope" })).error).toBe("not-found");
			expect((await list({ projectId: "proj-1", taskId: "task-1", relPath: "README.md" })).error).toBe("not-found");
		}
		{
			expect((await list({ projectId: "virtual" })).error).toBe("no-root");
			expect((await list({ projectId: "proj-1", taskId: "no-worktree" })).error).toBe("no-root");
		}
	});

});

describe("listExplorerDirectory with an extra folder", () => {
	it("lists a folder the project declares, with paths relative to that folder", async () => {
		const listing = await list({ projectId: "proj-1", taskId: "task-1", folder: extraDir });
		expect(listing.root).toBe(extraDir);
		expect(listing.entries.map((e) => [e.name, e.relPath])).toEqual([["lib", "lib"], ["notes.md", "notes.md"]]);
	});

	it("refuses an undeclared or missing extra folder, and a path climbing out of a declared one", async () => {
		expect((await list({ projectId: "proj-1", folder: worktree })).error).toBe("no-root");
		expect((await list({ projectId: "proj-1", folder: join(tmp, "gone") })).error).toBe("no-root");
		{
			const listing = await list({ projectId: "proj-1", folder: extraDir, relPath: "../worktree" });
			expect(listing.error).toBe("outside-root");
		}
	});

});

describe("getProjectFolders", () => {
	it("returns the project's folders, keeping the short cache unless a fresh read is asked", async () => {
		const folders = await fileExplorerHandlers.getProjectFolders({ projectId: "proj-1" });
		expect(folders.map((f) => f.name)).toEqual(["extra", "gone"]);
		{
			const { clearProjectFoldersCache } = await import("../../project-folders");
			const clear = clearProjectFoldersCache as ReturnType<typeof vi.fn>;
			clear.mockClear();
			await fileExplorerHandlers.getProjectFolders({ projectId: "proj-1" });
			await fileExplorerHandlers.getProjectFolders({ projectId: "proj-1", withBranch: true });
			expect(clear).not.toHaveBeenCalled();
			await fileExplorerHandlers.getProjectFolders({ projectId: "proj-1", fresh: true });
			expect(clear).toHaveBeenCalledWith("proj-1");
		}
	});

});
