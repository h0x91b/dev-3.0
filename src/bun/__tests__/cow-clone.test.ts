import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Mock spawn before importing the module
const mockSpawn = vi.fn();
vi.mock("../spawn", () => ({
	spawn: (...args: unknown[]) => mockSpawn(...args),
}));

const mockCp = vi.fn(async () => undefined);
const mockRm = vi.fn(async () => undefined);
const mockMkdir = vi.fn(async () => undefined);
const mockRealpath = vi.fn(async (p: string) => p);
vi.mock("node:fs/promises", () => ({
	cp: (...args: unknown[]) => mockCp(...(args as [])),
	rm: (...args: unknown[]) => mockRm(...(args as [])),
	mkdir: (...args: unknown[]) => mockMkdir(...(args as [])),
	realpath: (p: string) => mockRealpath(p),
}));
vi.mock("node:fs", () => ({ existsSync: () => true }));

// Mock logger
vi.mock("../logger", () => ({
	createLogger: () => ({
		info: vi.fn(),
		debug: vi.fn(),
		error: vi.fn(),
		warn: vi.fn(),
	}),
}));

import { clonePaths } from "../cow-clone";

function makeProc(exitCode: number, stderr = "", stdout = "") {
	return {
		exited: Promise.resolve(exitCode),
		stderr: stderr ? new Response(stderr).body : undefined,
		stdout: stdout ? new Response(stdout).body : undefined,
	};
}

/** `git ls-files -z` answering with these tracked files for the given root. */
function lsFiles(cmd: string[], byRoot: Record<string, string[]>) {
	return makeProc(0, "", (byRoot[cmd[2]] ?? []).map((f) => `${f}\0`).join(""));
}

describe("cow-clone", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("returns nothing for no paths, and rejects absolute paths and traversal with or without glob characters", async () => {
		const results = await clonePaths("/src", "/dst", []);
		expect(results).toEqual([]);
		expect(mockSpawn).not.toHaveBeenCalled();
		{
		for (const [path, message] of [
			["/etc/passwd", "Absolute path not allowed"],
			["/*.cache", "Absolute path not allowed"],
			["../secret", "Path traversal not allowed"],
			["foo/../../secret", "Path traversal not allowed"],
			["../*.cache", "Path traversal not allowed"],
		]) {
			await expect(clonePaths("/src", "/dst", [path]), path).rejects.toThrow(message);
		}
		}
	});

	// The cascade's last step has nothing behind it: whatever it reports is the
	// truth about whether the path is in the worktree (issue #1728).
	describe("final cp -R fallback", () => {
		const origPlatform = process.platform;
		beforeEach(() => {
			Object.defineProperty(process, "platform", { value: "linux", writable: true });
		});
		afterEach(() => {
			Object.defineProperty(process, "platform", { value: origPlatform, writable: true });
		});

		it("never marks a failed path as copied, even alongside a successful one", async () => {
			mockSpawn.mockImplementation((cmd: string[]) => {
				if (cmd[0] !== "cp") return makeProc(0);
				if (cmd.includes("--reflink=always")) return makeProc(1);
				return cmd.includes("/src/.env")
					? makeProc(1, "cp: /src/.env: Permission denied")
					: makeProc(0);
			});

			const results = await clonePaths("/src", "/dst", ["node_modules", ".env"]);
			const ok = results.find((r) => r.path === "node_modules")!;
			const bad = results.find((r) => r.path === ".env")!;
			expect(ok.error).toBeUndefined();
			expect(bad.error).toBeDefined();
			// A summary that counted this as a copy is exactly the reported bug.
			expect(results.filter((r) => !r.error && !r.skipped)).toHaveLength(1);
		});
	});
});

describe("tracked destination guard (#2026)", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockRealpath.mockImplementation(async (p: string) => p);
	});

	function rig(byRoot: Record<string, string[]>, gitExit = 0) {
		mockSpawn.mockImplementation((cmd: string[]) => {
			if (cmd[0] === "git") return gitExit === 0 ? lsFiles(cmd, byRoot) : makeProc(gitExit, "fatal: boom");
			if (cmd[0] === "cp") return cmd.includes("-cR") || cmd.includes("--reflink=always") ? makeProc(1) : makeProc(0);
			return makeProc(0);
		});
	}

	it("checks the symlink-resolved path, refusing one that leaves the worktree", async () => {
		rig({});
		mockRealpath.mockImplementation(async (p: string) => (p === "/dst/link" ? "/elsewhere" : p));
		const [result] = await clonePaths("/src", "/dst", ["link/cache"]);
		expect(result.error).toContain("does not resolve to a path inside the task worktree");
		{
		rig({ "/dst": ["src/gen/a.ts"] });
		mockRealpath.mockImplementation(async (p: string) => (p === "/dst/link" ? "/dst/src" : p));
		const [result] = await clonePaths("/src", "/dst", ["link/gen"]);
		expect(result.error).toContain("src/gen/a.ts");
		}
	});
});

