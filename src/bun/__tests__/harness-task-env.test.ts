import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Task } from "../../shared/types";

// The port count lives only in the resolved config: a raw project never carries `.dev3/config.json` values.
vi.mock("../repo-config", () => ({
	resolveOperationalProjectConfig: vi.fn(async (project: Project) => ({ ...project, portCount: 2, env: { PROJECT_FLAG: "on" } })),
	envOfResolvedProject: vi.fn(async (resolved: Project) => ({ ...resolved.env })),
}));
vi.mock("../port-pool", () => ({
	allocatePorts: vi.fn(async () => [4100, 4101]),
	buildPortEnv: (ports: number[]) => Object.fromEntries(ports.map((port, index) => [`DEV3_PORT${index}`, String(port)])),
}));
vi.mock("../artifact-template", () => ({
	ensureArtifactTemplateEnv: vi.fn(() => ({ DEV3_ARTIFACT_TEMPLATE_DIR: "/starter" })),
	artifactsOff: vi.fn(() => false),
}));

import { artifactsOff, ensureArtifactTemplateEnv } from "../artifact-template";
import { allocatePorts } from "../port-pool";
import { envOfResolvedProject, resolveOperationalProjectConfig } from "../repo-config";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dev3TaskEnv, forgetDev3TaskEnv, harnessClaudeDir, userShellEnv } from "../harness-task-env";
import { harnessSkillCatalog, turnSkills } from "../harness/skill-catalog";

const project = { id: "p1", name: "App", path: "/repo" } as unknown as Project;
const task = { id: "task-1234-abcd", seq: 7, projectId: "p1", title: "Fix it", status: "in-progress" } as unknown as Task;

beforeEach(() => {
	vi.clearAllMocks();
	forgetDev3TaskEnv(task.id);
});

describe("dev3TaskEnv", () => {
	it("gives a dev3 task's processes what a terminal launch gives its pane: project env, identity, starter, ports", async () => {
		const env = await dev3TaskEnv(project, task, "/wt", "feat/x");
		expect(env).toMatchObject({ PROJECT_FLAG: "on", DEV3_TASK_ID: "task-1234-abcd", DEV3_ARTIFACT_TEMPLATE_DIR: "/starter", DEV3_PORT0: "4100", DEV3_PORT1: "4101" });
		expect(allocatePorts).toHaveBeenCalledWith("task-1234-abcd", 2);
	});

	it("never lets foreign code supply its own env", async () => {
		await dev3TaskEnv(project, { ...task, foreignCode: true } as Task, "/wt", null);
		expect(resolveOperationalProjectConfig).toHaveBeenCalledWith(expect.anything(), "/wt", { foreignCode: true });
	});

	it("provisions the starter and the ports once per task, and again when preparation asks for it fresh", async () => {
		await dev3TaskEnv(project, task, "/wt", null);
		const second = await dev3TaskEnv(project, task, "/wt", null);
		expect(second.DEV3_PORT0).toBe("4100");
		expect(allocatePorts).toHaveBeenCalledTimes(1);
		expect(ensureArtifactTemplateEnv).toHaveBeenCalledTimes(1);
		await dev3TaskEnv(project, task, "/wt", null, { fresh: true });
		expect(allocatePorts).toHaveBeenCalledTimes(2);
	});

	it("reads the starter again once the user turns dev3 artifacts off, so the next turn has the new env", async () => {
		await dev3TaskEnv(project, task, "/wt", null);
		vi.mocked(artifactsOff).mockReturnValue(true);
		vi.mocked(ensureArtifactTemplateEnv).mockReturnValueOnce({ DEV3_ARTIFACTS: "off" });
		const env = await dev3TaskEnv(project, task, "/wt", null);
		expect(env.DEV3_ARTIFACTS).toBe("off");
		expect(env.DEV3_ARTIFACT_TEMPLATE_DIR).toBeUndefined();
		vi.mocked(artifactsOff).mockReturnValue(false);
	});

	it("starts without ports when they cannot be allocated", async () => {
		vi.mocked(allocatePorts).mockRejectedValueOnce(new Error("pool exhausted"));
		const env = await dev3TaskEnv(project, task, "/wt", null);
		expect(env.DEV3_PORT0).toBeUndefined();
		expect(env.PROJECT_FLAG).toBe("on");
		expect((await dev3TaskEnv(project, task, "/wt", null)).DEV3_PORT0).toBe("4100");
	});
});

describe("userShellEnv", () => {
	it("has the task's env without the agent's part: no kill guard on PATH, no agent defaults, no proof", async () => {
		const env = await userShellEnv(project, task, "/wt");
		expect(env).toMatchObject({ PROJECT_FLAG: "on", DEV3_TASK_ID: "task-1234-abcd", DEV3_PORT0: "4100" });
		for (const key of ["PATH", "FORCE_HYPERLINK", "DEV3_AGENT_PROOF"]) expect(env, key).not.toHaveProperty(key);
		expect((await dev3TaskEnv(project, task, "/wt")).PATH).toBeTruthy();
	});

	it("keeps a PATH the project itself sets, and never reads foreign code's env", async () => {
		vi.mocked(envOfResolvedProject).mockResolvedValue({ PATH: "/project/bin" });
		expect((await userShellEnv(project, { ...task, foreignCode: true } as Task, "/wt")).PATH).toBe("/project/bin");
		vi.mocked(envOfResolvedProject).mockImplementation(async (resolved: Project) => ({ ...resolved.env }));
		for (const call of vi.mocked(resolveOperationalProjectConfig).mock.calls) expect(call[2]).toEqual({ foreignCode: true });
	});
});

describe("harnessClaudeDir", () => {
	afterEach(() => vi.unstubAllEnvs());
	const skill = (dir: string, name: string) => {
		mkdirSync(join(dir, name), { recursive: true });
		writeFileSync(join(dir, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${name}\n---\nbody\n`);
	};

	it("takes a CLAUDE_CONFIG_DIR inherited from dev3's own env, and the turn and the /skill: list agree on it (review 2828)", async () => {
		const home = mkdtempSync(join(tmpdir(), "harness-claude-dir-"));
		skill(join(home, ".claude", "skills"), "home-skill");
		const pinned = join(home, "pinned");
		skill(join(pinned, "skills"), "pinned-skill");
		vi.stubEnv("CLAUDE_CONFIG_DIR", pinned);
		const dir = await harnessClaudeDir(project, task, "/wt", home);
		expect(dir).toBe(pinned);
		expect(harnessSkillCatalog({ home, worktree: null, foreignCode: false, claudeDir: dir }).skills.map((s) => s.name)).toEqual(["pinned-skill"]);
		expect(turnSkills({ cwd: "/wt", foreignCode: false }, [], home, dir).filter((s) => !("aliasOf" in s)).map((s) => s.name)).toEqual(["pinned-skill"]);
	});

	it("lets the project's env win over the inherited one, and is ~/.claude with neither", async () => {
		vi.stubEnv("CLAUDE_CONFIG_DIR", "/inherited");
		vi.mocked(resolveOperationalProjectConfig).mockResolvedValueOnce({ ...project, env: { CLAUDE_CONFIG_DIR: "/from-project" } } as Project);
		expect(await harnessClaudeDir(project, task, "/wt", "/home/u")).toBe("/from-project");
		vi.stubEnv("CLAUDE_CONFIG_DIR", undefined);
		expect(await harnessClaudeDir(project, task, "/wt", "/home/u")).toBe(join("/home/u", ".claude"));
	});
});
