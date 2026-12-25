import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, win32 } from "node:path";

const tmp = vi.hoisted(() => {
	const { mkdtempSync } = require("node:fs") as typeof import("node:fs");
	const { tmpdir } = require("node:os") as typeof import("node:os");
	const { join } = require("node:path") as typeof import("node:path");
	return mkdtempSync(join(tmpdir(), "dev3-terminal-paths-"));
});
const worktree = join(tmp, "worktree");
const projectDir = join(tmp, "project");
const dev3Home = join(tmp, "dev3home");

vi.mock("../../paths", () => ({ DEV3_HOME: `${tmp}/dev3home` }));

vi.mock("../../data", () => ({
	getProject: vi.fn(async (projectId: string) => {
		if (projectId !== "proj-1") throw new Error("unknown project");
		return { id: "proj-1", kind: "git", path: projectDir };
	}),
	getTask: vi.fn(async (_project: unknown, taskId: string) => {
		if (taskId !== "task-1") throw new Error("unknown task");
		return { id: "task-1", worktreePath: worktree };
	}),
	// The whole temp dir is a registered project so preview/open scope checks
	// (home dir + project roots) pass for the fixtures created below.
	// The checkout itself is a second root outside the temp dir, where a missing
	// file reaches the stat instead of failing the temp dir's symlink check.
	loadProjects: vi.fn(async () => [{ id: "proj-1", kind: "git", path: tmp }, { id: "proj-2", kind: "git", path: process.cwd() }]),
}));

vi.mock("../shared", () => ({
	log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("../../electrobun-platform", () => ({
	Utils: { openPath: vi.fn() },
}));
vi.mock("../../spawn", () => ({
	spawn: vi.fn(),
}));

// The suffix fallback indexes a base with `git ls-files`; the fixtures below are
// plain temp dirs, so the listing is served from this fake instead of git.
const gitFiles: Record<string, string[]> = {};
const runGit = vi.fn(async (_cmd: string[], cwd: string) => {
	const files = gitFiles[cwd];
	if (!files) return { ok: false, stdout: "", stderr: "not a git repository" };
	return { ok: true, stdout: files.join("\0"), stderr: "" };
});
vi.mock("../../git", () => ({ run: (...args: unknown[]) => runGit(...(args as [string[], string])) }));

// Extra folders per project id; the real resolver would read this machine's Claude settings.
const extraFolders = vi.hoisted(() => ({} as Record<string, { path: string; exists: boolean }[]>));
vi.mock("../../project-folders", () => ({
	resolveProjectFolders: vi.fn(async (project: { id: string }) => extraFolders[project.id] ?? []),
}));

const wsl = vi.hoisted(() => ({ isWslHost: vi.fn(() => false), openOnWindowsHost: vi.fn(async (_path: string) => {}) }));
vi.mock("../../wsl-host", () => wsl);

import { isUnder, mintPreviewMediaLink, terminalPathHandlers as appHandlers } from "../terminal-paths";
import { resolveFileLinkPath } from "../../file-links";

beforeAll(() => {
	mkdirSync(join(worktree, "src"), { recursive: true });
	mkdirSync(join(worktree, "docs", "components"), { recursive: true });
	mkdirSync(join(worktree, "a"), { recursive: true });
	mkdirSync(join(worktree, "b"), { recursive: true });
	mkdirSync(projectDir, { recursive: true });
	writeFileSync(join(worktree, "src", "index.ts"), "export {};\n");
	writeFileSync(join(worktree, "docs", "architecture.md"), "# arch\n");
	writeFileSync(join(worktree, "docs", "components", "scout.md"), "# scout\n");
	writeFileSync(join(worktree, "a", "dup.md"), "a\n");
	writeFileSync(join(worktree, "b", "dup.md"), "b\n");
	writeFileSync(join(projectDir, "readme.md"), "# hi\n");
	writeFileSync(join(tmp, "notes.txt"), "hello\n");
	gitFiles[worktree] = [
		"src/index.ts",
		"docs/architecture.md",
		"docs/components/scout.md",
		"a/dup.md",
		"b/dup.md",
	];
});

afterAll(() => {
	rmSync(tmp, { recursive: true, force: true });
});

describe("resolveTerminalPaths", () => {
	it("does not resolve paths outside the home directory and project roots", async () => {
		const { resolved } = await appHandlers.resolveTerminalPaths({
			taskId: "task-1",
			projectId: "proj-1",
			// /etc/hosts exists everywhere, so null proves the scope gate rejected
			// it rather than stat() failing. `..` escapes the base the same way.
			paths: ["/etc/hosts", `${"../".repeat(12)}etc/hosts`],
		});
		expect(resolved["/etc/hosts"]).toBeNull();
		expect(resolved[`${"../".repeat(12)}etc/hosts`]).toBeNull();
	});

	// The temp dirs are world-writable, so this is the one place the string-prefix
	// gate is not enough: unfollowed, a planted link hands out a file no root covers.
	it.skipIf(process.platform === "win32")("refuses a temp-dir symlink pointing outside every allowed root", async () => {
		const scratch = mkdtempSync(join(tmpdir(), "dev3-terminal-paths-escape-"));
		const escape = join(scratch, "screenshot.png");
		symlinkSync("/etc/hosts", escape);
		const inward = join(scratch, "notes-link.txt");
		symlinkSync(join(tmp, "notes.txt"), inward);
		try {
			const { resolved } = await appHandlers.resolveTerminalPaths({
				taskId: "task-1",
				projectId: "proj-1",
				paths: [escape, inward],
			});
			expect(resolved[escape]).toBeNull();
			// Same answer as a dangling link, so the link cannot probe what exists outside the roots.
			expect(await appHandlers.readFilePreview({ path: escape })).toEqual({ kind: "not-found" });
			await expect(appHandlers.openTerminalPath({ path: escape, mode: "system" })).rejects.toThrow(
				/outside the allowed directories/,
			);
			// A link whose target is itself in scope still resolves — the check
			// follows the link, it does not ban links.
			expect(resolved[inward]).toEqual({ path: inward, kind: "file" });
		} finally {
			rmSync(scratch, { recursive: true, force: true });
		}
	});
});

describe("readFilePreview", () => {
	it("refuses paths outside the home dir and registered projects", async () => {
		expect(await appHandlers.readFilePreview({ path: "/etc/hosts" })).toEqual({
			kind: "outside-allowed",
		});
		await expect(
			appHandlers.openTerminalPath({ path: "/etc/hosts", mode: "system" }),
		).rejects.toThrow(/outside the allowed/);
	});
});

describe("audio and video previews", () => {
	it("mints a stream link for media under the preview's own gate, and for nothing else", async () => {
		const mp3 = join(tmp, "vodka.mp3");
		writeFileSync(mp3, "ID3");
		const link = await mintPreviewMediaLink(mp3);
		expect(link).toMatch(/^\/file\/[^/]+\/vodka\.mp3$/);
		expect(resolveFileLinkPath(link)).toBe(realpathSync(mp3));
		await expect(mintPreviewMediaLink(join(tmp, "notes.txt"))).rejects.toThrow("Not an audio or video file");
		await expect(mintPreviewMediaLink("/etc/hosts")).rejects.toThrow("outside the allowed");
		await expect(mintPreviewMediaLink("vodka.mp3")).rejects.toThrow("Invalid file path");
		// The name says audio, the real target is a text file: the link would serve that text.
		const disguised = join(tmp, "notes-link.mp3");
		symlinkSync(join(tmp, "notes.txt"), disguised);
		try {
			await expect(mintPreviewMediaLink(disguised)).rejects.toThrow("Not an audio or video file");
		} finally {
			unlinkSync(disguised);
		}
	});
});

describe("createFileLink", () => {
	function withCheckout(dir: string, run: () => Promise<void>): Promise<void> {
		mkdirSync(join(dir, ".git"), { recursive: true });
		return run().finally(() => rmSync(join(dir, ".git"), { recursive: true, force: true }));
	}

	it("never gives a page in dev3's own storage its folder — uploads, a task folder", async () => {
		const project = join(dev3Home, "worktrees", "proj");
		const uploads = join(project, "uploads");
		const taskDir = join(project, "task-1");
		mkdirSync(uploads, { recursive: true });
		mkdirSync(join(taskDir, "worktree", ".git"), { recursive: true });
		mkdirSync(join(taskDir, "conversations"), { recursive: true });
		writeFileSync(join(uploads, "upload-1-ab-pic.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
		writeFileSync(join(uploads, "upload-2-cd-shot.png"), "PNG");
		writeFileSync(join(taskDir, "report.html"), "<p>beside the checkout</p>");
		writeFileSync(join(taskDir, "conversations", "c.json"), "{}");
		const check = async () => {
			const svg = await appHandlers.createFileLink({ path: join(uploads, "upload-1-ab-pic.svg") });
			expect(resolveFileLinkPath(svg.url.replace(/[^/]+$/, "upload-2-cd-shot.png"))).toBeNull();
			const report = await appHandlers.createFileLink({ path: join(taskDir, "report.html") });
			expect(resolveFileLinkPath(report.url.replace(/[^/]+$/, "conversations/c.json"))).toBeNull();
		};
		// A checkout ABOVE dev3's storage (a dotfiles repo at ~) must not count; without
		// one, nearestCheckout finds nothing and the rule under test never runs.
		mkdirSync(join(tmp, ".git"), { recursive: true });
		try {
			await check();
		} finally {
			rmSync(join(tmp, ".git"), { recursive: true, force: true });
		}
	});

	it("decides on the real folder, so a symlinked folder cannot point a folder link outside the checkout", () => withCheckout(worktree, async () => {
		mkdirSync(join(tmp, "elsewhere"), { recursive: true });
		writeFileSync(join(tmp, "elsewhere", "index.html"), "<p>elsewhere</p>");
		writeFileSync(join(tmp, "elsewhere", "notes.txt"), "outside");
		symlinkSync(join(tmp, "elsewhere"), join(worktree, "linked-docs"));
		try {
			const { url } = await appHandlers.createFileLink({ path: join(worktree, "linked-docs", "index.html") });
			expect(resolveFileLinkPath(url.replace(/[^/]+$/, "notes.txt"))).toBeNull();
		} finally {
			unlinkSync(join(worktree, "linked-docs"));
		}
	}));
});

describe("isUnder", () => {
	it("never lets a dot-dot segment climb out of the root", () => {
		expect(isUnder("C:\\Users\\me\\..\\other\\a.md", "C:\\Users\\me", win32)).toBe(false);
		expect(isUnder("/home/me/../other/a.md", "/home/me", posix)).toBe(false);
	});
});

describe("openFileOnWindowsHost", () => {
	it("refuses scripts and programs, which Windows' default action would run", async () => {
		wsl.isWslHost.mockReturnValue(true);
		wsl.openOnWindowsHost.mockClear();
		await expect(appHandlers.openFileOnWindowsHost({ path: join(worktree, "src", "index.ts") })).rejects.toThrow("not opened on Windows");
		writeFileSync(join(tmp, "build.js"), "1");
		await expect(appHandlers.openFileOnWindowsHost({ path: join(tmp, "build.js") })).rejects.toThrow("not opened on Windows");
		expect(wsl.openOnWindowsHost).not.toHaveBeenCalled();
	});
});
