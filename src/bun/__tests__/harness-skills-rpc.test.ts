import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electrobun/bun", () => ({ Utils: {}, PATHS: {}, Updater: {}, BrowserWindow: class {}, default: {} }));
vi.mock("../data", () => ({ getProject: vi.fn(), getTask: vi.fn() }));
vi.mock("../rpc-handlers/shared", () => ({ getPushMessage: () => null }));
/** `harness-task-env.test.ts` covers how the folder is resolved; here only that the list reads the one it names. */
vi.mock("../harness-task-env", () => ({ harnessClaudeDir: vi.fn(async (_project: unknown, _task: unknown, _worktree: string, home: string) => `${home}/.claude`) }));

import * as data from "../data";
import { harnessClaudeDir } from "../harness-task-env";
import { writeSkill } from "../harness/__tests__/fixtures/skill-tree";
import { setOwnHarnessEnabled } from "../harness-visibility";
import { harnessConversationHandlers } from "../rpc-handlers/harness-conversation";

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

	it("adds the Claude folder the task's turn reads, and names it in the scope", async () => {
		const before = await list();
		const pinned = join(scratch, "pinned-claude");
		writeSkill(join(pinned, "skills"), "pinned-skill");
		vi.mocked(harnessClaudeDir).mockResolvedValueOnce(pinned);
		const after = await list();
		expect(after.skills.map((skill) => skill.name)).toEqual(["ideation-2", "pinned-skill", "video-x"]);
		expect(after.scope).not.toBe(before.scope);
	});

	it("changes the scope with the trust and the worktree, and keeps it otherwise", async () => {
		const own = await list();
		expect((await list()).scope).toBe(own.scope);
		theTask({ foreignCode: true });
		const foreign = await list();
		theTask({ worktreePath: null });
		const none = await list();
		expect(new Set([own.scope, foreign.scope, none.scope]).size).toBe(3);
		expect(none.skills.map((skill) => skill.name)).toEqual(["video-x"]);
	});

	it("marks a replaced global skill, and offers it plainly once the project's own is deleted", async () => {
		const shown = async () => (await list()).skills.filter((skill) => skill.name === "research").map((skill) => [skill.source, skill.shadowed]);
		writeSkill(join(scratch, "home", ".agents", "skills"), "research");
		writeSkill(join(worktree, ".agents", "skills"), "research");
		expect(await shown()).toEqual([["project", undefined], ["global", true]]);
		rmSync(join(worktree, ".agents", "skills", "research"), { recursive: true });
		expect(await shown()).toEqual([["global", undefined]]);
	});

	it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("names the scope and no skills when a folder cannot be read, never a shorter list", async () => {
		const { scope } = await list();
		const folder = join(worktree, ".agents", "skills");
		chmodSync(folder, 0);
		try {
			expect(await harnessConversationHandlers.listHarnessSkills({ projectId: "p1", taskId: "t1" })).toEqual({ scope, skills: null, error: "EACCES" });
		} finally {
			chmodSync(folder, 0o755);
		}
	});

	it("answers nothing while the setting is off, and refuses a terminal task", async () => {
		setOwnHarnessEnabled(false);
		expect((await list()).skills).toEqual([]);
		setOwnHarnessEnabled(true);
		theTask({ agentId: "builtin-claude" });
		await expect(list()).rejects.toThrow(/Only a harness task/);
	});
});
