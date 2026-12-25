import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Project } from "../../shared/types";

const runGit = vi.fn(async (_cmd: string[], cwd: string) =>
	cwd.endsWith("lib") ? { ok: true, stdout: "feature/x\n", stderr: "" } : { ok: false, stdout: "", stderr: "not a repo" },
);
vi.mock("../git", () => ({ run: (...args: unknown[]) => runGit(...(args as [string[], string])) }));
const launchEnv = vi.fn(async (): Promise<Record<string, string>> => ({}));
vi.mock("../repo-config", () => ({
	resolveProjectConfig: async (p: unknown) => p,
	resolveProjectEnv: () => launchEnv(),
}));

import { collectProjectFolders } from "../project-folders";

const tmp = mkdtempSync(join(tmpdir(), "dev3-project-folders-"));
const projectDir = join(tmp, "project");
const lib = join(tmp, "lib");
const docs = join(tmp, "docs");
const configDir = join(tmp, "claude-config");
const userDir = join(tmp, "user-claude");
// The machine's real ~/.claude must never leak into these lists.
process.env.CLAUDE_CONFIG_DIR = userDir;

function project(over: Partial<Project> = {}): Project {
	return { id: "p", name: "p", path: projectDir, kind: "git", ...over } as Project;
}

beforeAll(() => {
	for (const dir of [join(projectDir, ".claude"), lib, docs, configDir, userDir]) mkdirSync(dir, { recursive: true });
	writeFileSync(join(projectDir, ".claude", "settings.json"), JSON.stringify({ permissions: { additionalDirectories: [lib] } }));
	writeFileSync(join(projectDir, ".claude", "settings.local.json"), JSON.stringify({ permissions: { additionalDirectories: ["../docs", projectDir] } }));
	writeFileSync(join(configDir, "settings.json"), "{ not json");
});

afterAll(() => {
	rmSync(tmp, { recursive: true, force: true });
});

describe("collectProjectFolders", () => {
	it("merges the dev3 list with Claude's additionalDirectories, deduped, without the project itself", async () => {
		const folders = await collectProjectFolders(project({ extraFolders: [docs, join(tmp, "gone")] }));
		expect(folders.map((f) => [f.path, f.source, f.exists])).toEqual([
			[docs, "dev3", true],
			[join(tmp, "gone"), "dev3", false],
			[lib, "claude", true],
		]);
		expect(folders[0].name).toBe("docs");
	});

	it("fills the branch only when asked and only for git checkouts, running git with bare-repo discovery and fsmonitor off", async () => {
		const without = await collectProjectFolders(project());
		expect(without.every((f) => f.branch === undefined)).toBe(true);
		runGit.mockClear();
		const withBranch = await collectProjectFolders(project(), { withBranch: true });
		expect(withBranch.find((f) => f.path === lib)?.branch).toBe("feature/x");
		expect(withBranch.find((f) => f.path === docs)?.branch).toBeUndefined();
		for (const [cmd] of runGit.mock.calls) {
			expect(cmd.slice(0, 5)).toEqual(["git", "-c", "safe.bareRepository=explicit", "-c", "core.fsmonitor=false"]);
		}
		expect(runGit).toHaveBeenCalled();
	});
});

