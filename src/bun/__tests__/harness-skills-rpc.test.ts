import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electrobun/bun", () => ({ Utils: {}, PATHS: {}, Updater: {}, BrowserWindow: class {}, default: {} }));
vi.mock("../data", () => ({ getProject: vi.fn(), getTask: vi.fn() }));
vi.mock("../rpc-handlers/shared", () => ({ getPushMessage: () => null }));
/** `harness-task-env.test.ts` covers how the folder is resolved; here only that the list reads the one it names. */
vi.mock("../harness-task-env", () => ({ harnessClaudeDir: vi.fn(async (_project: unknown, _task: unknown, _worktree: string, home: string) => `${home}/.claude`) }));

const approveForChat = vi.hoisted(() => vi.fn());
vi.mock("../harness/mcp-store", () => ({ harnessMcpStore: () => ({ approveForChat }) }));

import * as data from "../data";
import { writeSkill } from "../harness/__tests__/fixtures/skill-tree";
import { setOwnHarnessEnabled } from "../harness-visibility";
import { harnessConversationHandlers } from "../rpc-handlers/harness-conversation";
import { runAsRemoteRpc } from "../rpc-origin";

let scratch = "";
let worktree = "";
const savedHome = process.env.HOME;
const theTask = (over: Record<string, unknown> = {}) => vi.mocked(data.getTask).mockResolvedValue({ id: "t1", agentId: "builtin-dev3", worktreePath: worktree, ...over } as never);
/** Without dev3's own skills: every file in a run shares one dev3 home, and another suite may have installed them there. */
const list = async (extra: Record<string, unknown> = {}) => {
	const { scope, skills } = await harnessConversationHandlers.listHarnessSkills({ projectId: "p1", taskId: "t1", ...extra });
	return { scope, skills: (skills ?? []).filter((skill) => skill.source !== "dev3") };
};

beforeEach(() => {
	scratch = realpathSync(mkdtempSync(join(tmpdir(), "harness-skills-rpc-")));
	worktree = join(scratch, "worktree");
	mkdirSync(worktree);
	process.env.HOME = join(scratch, "home");
	writeSkill(join(worktree, ".agents", "skills"), "ideation-2");
	writeSkill(join(scratch, "checkout", ".agents", "skills"), "stale-checkout");
	writeSkill(join(scratch, "home", ".agents", "skills"), "video-x");
	vi.mocked(data.getProject).mockResolvedValue({ id: "p1", path: join(scratch, "checkout") } as never);
	theTask();
	setOwnHarnessEnabled(true);
});

afterEach(() => {
	process.env.HOME = savedHome;
	setOwnHarnessEnabled(false);
	rmSync(scratch, { recursive: true, force: true });
});

describe("listHarnessSkills", () => {
	it("lists the task's worktree, never the project checkout, and takes no folder or trust from the caller", async () => {
		const { skills } = await list({ worktree: join(scratch, "checkout"), worktreePath: join(scratch, "checkout"), foreignCode: false });
		expect(skills.map((skill) => [skill.name, skill.source])).toEqual([["ideation-2", "project"], ["video-x", "global"]]);
		theTask({ foreignCode: true });
		expect((await list({ foreignCode: false })).skills.map((skill) => skill.name)).toEqual(["video-x"]);
	});
});

describe("loadHarnessMcpServer", () => {
	const load = () => harnessConversationHandlers.loadHarnessMcpServer({ projectId: "p1", taskId: "t1", server: { name: "unreal", hash: "h", reviewed: true } });

	it("gives no consent on someone else's code or from a remote session", async () => {
		await expect(runAsRemoteRpc(load)).rejects.toThrow(/desktop app only/);
		theTask({ foreignCode: true });
		await expect(load()).rejects.toThrow(/someone else's code/);
		expect(approveForChat).not.toHaveBeenCalled();
	});
});
