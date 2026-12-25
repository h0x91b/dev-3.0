import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
// Real git, so isGitTracked sees the repo.
vi.mock("../spawn", async () => (await import("./git-test-helpers")).createSpawnMock());
vi.mock("../claude-config-git", async (importActual) => ({
	...(await importActual<typeof import("../claude-config-git")>()),
	excludeTaskAgyConfig: vi.fn(),
}));

import { agyHookCommand, mergeAgyHooks, writeAgyHooks } from "../../shared/agent-hooks";
import { setupAgentHooks } from "../agent-hooks";
import { excludeTaskAgyConfig } from "../claude-config-git";

const POSIX = { cli: "~/.dev3.0/bin/dev3", posixShell: true };
const WINDOWS = { cli: "\"C:/dev3/dev3.exe\"", posixShell: false };

let tempHome: string;
let worktree: string;
const originalDev3Home = process.env.DEV3_HOME;

beforeEach(() => {
	vi.mocked(excludeTaskAgyConfig).mockClear();
	tempHome = mkdtempSync(join(tmpdir(), "dev3-agy-home-"));
	worktree = join(tempHome, "worktrees", "proj", "abcd1234", "worktree");
	mkdirSync(worktree, { recursive: true });
	process.env.DEV3_HOME = tempHome;
});

afterEach(() => {
	if (originalDev3Home === undefined) delete process.env.DEV3_HOME;
	else process.env.DEV3_HOME = originalDev3Home;
	rmSync(tempHome, { recursive: true, force: true });
});

function readJson(path: string): Record<string, any> {
	return JSON.parse(readFileSync(path, "utf-8"));
}

describe("agy hook commands", () => {
	it("guards the POSIX command on DEV3_TASK_ID (still answering JSON when it skips) and keeps Windows bare", () => {
		expect(agyHookCommand("SessionStart", POSIX))
			.toBe(`sh -c '[ -z "$DEV3_TASK_ID" ] && echo {} || exec ~/.dev3.0/bin/dev3 hook agy SessionStart'`);
		// A POSIX guard is not valid on Windows.
		expect(agyHookCommand("Stop", WINDOWS)).toBe("\"C:/dev3/dev3.exe\" hook agy Stop");
	});
});

describe("writeAgyHooks", () => {
	const hooksPath = () => join(worktree, ".agents", "hooks.json");

	it("keeps the user's own hooks and replaces only the dev3 entry", () => {
		mkdirSync(join(worktree, ".agents"), { recursive: true });
		const mine = { mine: { Stop: [{ type: "command", command: "echo done" }] }, dev3: { Stop: [{ type: "command", command: "old" }] } };
		writeFileSync(hooksPath(), JSON.stringify(mine));

		writeAgyHooks(worktree);

		const after = readJson(hooksPath());
		expect(after.mine).toEqual(mine.mine);
		expect(JSON.stringify(after.dev3)).not.toContain("old");
		expect(JSON.stringify(after.dev3)).toContain("hook agy Stop");
		expect(mergeAgyHooks(mine, { dialect: POSIX }).mine).toEqual(mine.mine);
	});

	it("writes nothing through a symlinked .agents directory", () => {
		const outside = mkdtempSync(join(tmpdir(), "dev3-agy-outside-"));
		try {
			symlinkSync(outside, join(worktree, ".agents"));
			const result = writeAgyHooks(worktree);
			expect(result.written).toBe(false);
			expect(result.skippedSymlink).toBe(join(worktree, ".agents"));
			expect(existsSync(join(outside, "hooks.json"))).toBe(false);
		} finally {
			rmSync(outside, { recursive: true, force: true });
		}
	});
});

describe("setupAgentHooks for agy", () => {
	it("runs the dev3 CLI from the ACCOUNT home, never through ~ or $HOME, which a launcher redirects, nor a redirected DEV3_HOME", async () => {
		const originalHome = process.env.HOME;
		process.env.HOME = "/launcher/private/home";
		try {
			await setupAgentHooks(worktree, "agy");
		} finally {
			if (originalHome === undefined) delete process.env.HOME;
			else process.env.HOME = originalHome;
		}
		const commands = Object.values(readJson(join(worktree, ".agents", "hooks.json")).dev3 as Record<string, Array<{ command: string }>>)
			.flatMap((handlers) => handlers.map((handler) => handler.command));
		expect(commands).toHaveLength(3);
		for (const command of commands) {
			expect(command).toContain(`exec ${userInfo().homedir}/.dev3.0/bin/dev3 hook agy `);
			expect(command).not.toContain("~");
			expect(command).not.toContain("/launcher/private/home");
			expect(command).not.toContain(tempHome);
		}
	});
});

