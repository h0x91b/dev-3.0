import { execFileSync, spawnSync as spawnSyncNode } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "../../shared/types";

// The switch preview and the add notice only read the env; a refused folder must not toast from them
// (the fallback toast belongs to the launch). Runs the real resolver over a repo that tracks the login.
const pushCliToast = vi.fn();
const loadSettings = vi.fn();
const loadProjects = vi.fn();
const loadTasks = vi.fn();
const realPlatform = process.platform;

describe("Claude folder reads raise no fallback toast", () => {
	let root = "";
	let board: Project;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "dev3-claude-notice-toast-"));
		const path = join(root, "web");
		mkdirSync(join(path, ".claude"), { recursive: true });
		writeFileSync(join(path, ".claude", ".credentials.json"), "{}");
		const git = (...args: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: path });
		git("init", "-q");
		git("add", ".claude/.credentials.json");
		git("commit", "-qm", "init");
		board = { id: "p1", name: "web", path } as Project;

		pushCliToast.mockReset();
		loadSettings.mockReset();
		loadProjects.mockReset().mockResolvedValue([board]);
		loadTasks.mockReset().mockResolvedValue([]);
		vi.resetModules();
		vi.doMock("../rpc-handlers/shared", () => ({ pushCliToast }));
		vi.doMock("../settings", () => ({ loadSettings }));
		vi.doMock("../data", () => ({ loadProjects, loadTasks }));
		vi.doMock("../agents", () => ({ getAllAgents: vi.fn(async () => []), findConfig: vi.fn(), isClaudeCommand: vi.fn(), resolveClaudePickLaunch: vi.fn() }));
		vi.doMock("../agent-accounts", () => ({ claudeAccountRegistered: vi.fn(() => true) }));
		// The suite's Bun.spawn stub never closes stdout; compare-ref detection is not under test.
		vi.doMock("../git", async (importOriginal) => ({
			...(await importOriginal<typeof import("../git")>()),
			detectDefaultCompareRef: vi.fn(async () => "origin/main"),
			resolveConfiguredCompareRef: vi.fn(async () => "origin/main"),
		}));
		vi.doMock("../logger", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
		vi.doMock("../spawn", async (importOriginal) => ({
			...(await importOriginal<typeof import("../spawn")>()),
			spawnSync: (cmd: string[], opts: { cwd: string; env?: Record<string, string> }) => {
				const res = spawnSyncNode(cmd[0], cmd.slice(1), { cwd: opts.cwd, env: { ...process.env, ...opts.env } });
				return { exitCode: res.status, stdout: res.stdout, stderr: res.stderr };
			},
		}));
		// The allow check keeps every folder on macOS; the refusal, and so the toast, happens elsewhere.
		Object.defineProperty(process, "platform", { value: "linux" });
	});

	afterEach(() => {
		Object.defineProperty(process, "platform", { value: realPlatform });
		for (const mod of ["../rpc-handlers/shared", "../settings", "../data", "../agents", "../agent-accounts", "../git", "../logger", "../spawn"]) vi.doUnmock(mod);
		rmSync(root, { recursive: true, force: true });
	});

	it("previews the folder switch without a toast", async () => {
		loadSettings.mockResolvedValue({});
		const { claudeFolderSwitchImpact } = await import("../claude-folder-notice");
		expect(await claudeFolderSwitchImpact(true)).toEqual({ taskCount: 0, projectNames: [] });
		await new Promise((r) => setTimeout(r, 20));
		expect(pushCliToast).not.toHaveBeenCalled();
	});

	it("reports a refused folder at add with its own notice only", async () => {
		loadSettings.mockResolvedValue({ agentEnvDefaults: { CLAUDE_CONFIG_DIR: "{projectPath}/.claude" } });
		const { claudeFolderNotice } = await import("../claude-folder-notice");
		expect(await claudeFolderNotice(board)).toEqual({ state: "refused", dir: join(board.path, ".claude"), reason: "exposed" });
		await new Promise((r) => setTimeout(r, 20));
		expect(pushCliToast).not.toHaveBeenCalled();
	});
});
