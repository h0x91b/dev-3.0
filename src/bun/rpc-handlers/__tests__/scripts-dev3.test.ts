import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	getProject: vi.fn(),
	getTask: vi.fn(),
	updateTaskWith: vi.fn(),
	runScriptInTmux: vi.fn(async () => {}),
	startDev3Run: vi.fn(async () => ({})),
	dev3TaskEnv: vi.fn(async () => ({ DEV3_TASK_ID: "t", DEV3_PORT0: "4100" })),
}));

vi.mock("../../data", () => ({ getProject: mocks.getProject, getTask: mocks.getTask, updateTaskWith: mocks.updateTaskWith }));
vi.mock("../../task-workspace-guard", () => ({ assertTaskWorkspacePresent: () => {} }));
vi.mock("../../package-scripts", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../package-scripts")>()),
	parsePackageScripts: () => ({ runner: "bun", scripts: [{ name: "test", command: "vitest" }] }),
}));
vi.mock("../../makefile", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../makefile")>()),
	parseMakefile: () => ({ targets: [{ name: "test" }] }),
}));
vi.mock("../../script-runner", () => ({ runScript: mocks.runScriptInTmux }));
vi.mock("../../harness-task-env", () => ({ dev3TaskEnv: mocks.dev3TaskEnv }));
vi.mock("../../dev3-task-runs", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../dev3-task-runs")>()),
	startDev3Run: mocks.startDev3Run,
}));

import { scriptsHandlers } from "../scripts";

const project = { id: "p1", name: "p", path: "/repo" };
const base = { id: "abcdef12-0000-0000-0000-000000000001", projectId: "p1", worktreePath: "/repo/wt", branchName: "feat/x" };

beforeEach(() => {
	vi.clearAllMocks();
	mocks.getProject.mockResolvedValue(project);
	mocks.updateTaskWith.mockImplementation(async (_p: unknown, _id: string, fn: (t: unknown) => { updates: object }) => ({ task: { ...base, ...fn(base).updates } }));
});

describe("runScript on a dev3 task", () => {
	it("runs the script headless with the task's env, never in a tmux pane", async () => {
		mocks.getTask.mockResolvedValue({ ...base, agentId: "builtin-dev3" });

		await scriptsHandlers.runScript({ taskId: base.id, projectId: "p1", scriptName: "test", placement: "right", source: "package" });

		expect(mocks.runScriptInTmux).not.toHaveBeenCalled();
		expect(mocks.startDev3Run).toHaveBeenCalledWith(expect.objectContaining({
			kind: "script",
			name: "test",
			command: "bun run test",
			cwd: "/repo/wt",
			env: expect.objectContaining({ DEV3_PORT0: "4100" }),
		}));
	});

	it("keeps a make target apart from a package script of the same name", async () => {
		mocks.getTask.mockResolvedValue({ ...base, agentId: "builtin-dev3" });

		await scriptsHandlers.runScript({ taskId: base.id, projectId: "p1", scriptName: "test", placement: "right", source: "make" });

		expect(mocks.startDev3Run).toHaveBeenCalledWith(expect.objectContaining({ name: "make test", command: expect.stringContaining("make") }));
	});

	it("still opens a pane for a terminal task", async () => {
		mocks.getTask.mockResolvedValue({ ...base, agentId: "builtin-claude" });

		await scriptsHandlers.runScript({ taskId: base.id, projectId: "p1", scriptName: "test", placement: "right", source: "package" });

		expect(mocks.startDev3Run).not.toHaveBeenCalled();
		expect(mocks.runScriptInTmux).toHaveBeenCalledWith(expect.objectContaining({ placement: "right" }));
	});
});
