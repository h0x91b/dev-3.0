import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GIT_MISSING_ERROR } from "../../shared/types";
import { run } from "../git";
import { isApplePlaceholder } from "../git-binary";
import { livesOnGitHub } from "../github-project";
import { spawn } from "../spawn";

let root: string;
const PATH = process.env.PATH;

beforeEach(() => { root = mkdtempSync(join(tmpdir(), "dev3-git-binary-")); });
afterEach(() => {
	vi.restoreAllMocks();
	process.env.PATH = PATH;
	rmSync(root, { recursive: true, force: true });
});

describe("a computer without Git", () => {
	it("starts no git process, and sees Git once it is installed", async () => {
		process.env.PATH = root;
		const started = vi.spyOn((globalThis as unknown as { Bun: { spawn: () => unknown } }).Bun, "spawn");
		expect(() => spawn(["git", "status"])).toThrow(GIT_MISSING_ERROR);
		expect(await run(["git", "rev-parse"], root)).toEqual({ ok: false, stdout: "", stderr: GIT_MISSING_ERROR });
		expect(started).not.toHaveBeenCalled();

		const git = join(root, process.platform === "win32" ? "git.exe" : "git");
		writeFileSync(git, "#!/bin/sh\necho here\n");
		chmodSync(git, 0o755);
		started.mockReturnValue({ pid: 1, exited: Promise.resolve(0) });
		spawn(["git", "status"]);
		expect(started).toHaveBeenCalledTimes(1);
	});

	it("takes an Apple tool for a placeholder only when no developer tools have the real one", () => {
		vi.stubEnv("DEVELOPER_DIR", "");
		expect(isApplePlaceholder("/usr/bin/git", [root], "darwin")).toBe(true);
		expect(isApplePlaceholder("/opt/homebrew/bin/git", [root], "darwin")).toBe(false);
		expect(isApplePlaceholder("/usr/bin/git", [root], "linux")).toBe(false);
		expect(isApplePlaceholder("/usr/bin/log", [root], "darwin")).toBe(false);
		mkdirSync(join(root, "usr/bin"), { recursive: true });
		writeFileSync(join(root, "usr/bin/git"), "");
		expect(isApplePlaceholder("/usr/bin/git", [root], "darwin")).toBe(false);
		vi.unstubAllEnvs();
	});
});

it("knows a project on GitHub by its remote's host, not by its path", () => {
	const project = (url: string) => {
		mkdirSync(join(root, ".git"), { recursive: true });
		writeFileSync(join(root, ".git/config"), `[remote "origin"]\n\turl = ${url}\n`);
		return livesOnGitHub({ path: root });
	};
	expect(project("git@github.com-work:me/site.git")).toBe(true);
	expect(project("https://token@github.com/me/site.git")).toBe(true);
	expect(project("https://gitlab.com/github/site.git")).toBe(false);
	expect(livesOnGitHub({ path: join(root, "plain") })).toBe(false);
});
