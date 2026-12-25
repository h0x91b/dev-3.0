import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Task } from "../../../shared/types";

const runHeadlessScript = vi.fn();
vi.mock("../headless-script-run", () => ({
	headlessScriptFiles: (taskId: string, taskRoot: string, kind: string) => ({ body: `/tmp/${taskId}/b`, log: `${taskRoot}/logs/${kind}.log` }),
	runHeadlessScript: (...args: unknown[]) => runHeadlessScript(...args),
}));
const readCleanupLogTail = vi.fn(async () => "npm ERR! missing token");
vi.mock("../cleanup-script-run", () => ({ readCleanupLogTail: () => readCleanupLogTail() }));
vi.mock("../../git", () => ({ taskDir: () => "/home/.dev3.0/worktrees/app/task-1" }));
const preparationActive = vi.fn(() => true);
vi.mock("../../preparation-runtime", () => ({ isTaskPreparationActive: () => preparationActive() }));
vi.mock("../../harness-task-env", () => ({ dev3TaskEnv: vi.fn(async () => ({ DEV3_TASK_ID: "task-1" })) }));
const pushCliAttention = vi.fn();
vi.mock("../../rpc-handlers/shared", () => ({ log: { info: vi.fn(), warn: vi.fn() }, pushCliAttention: (...args: unknown[]) => pushCliAttention(...args) }));
const addNote = vi.fn();
vi.mock("../../board-operations/task-notes", () => ({ addNote: (...args: unknown[]) => addNote(...args) }));
vi.mock("../../board-operations/runtime", () => ({ boardPorts: {} }));
vi.mock("../../board-operations/types", () => ({ AGENT_ACTOR: "agent" }));

import { dev3TaskEnv } from "../../harness-task-env";
import { DEV3_SETUP_FAILED_ATTENTION, runDev3Setup } from "../dev3-setup";

const project = { id: "p1", setupScript: "bun install" } as unknown as Project;
const task = { id: "task-1" } as unknown as Task;

beforeEach(() => {
	vi.clearAllMocks();
	preparationActive.mockReturnValue(true);
});

describe("a dev3 task's headless setup", () => {
	it("runs the launch project's script in the worktree with the task env, quietly when it passes", async () => {
		runHeadlessScript.mockResolvedValue({ kind: "ok" });
		expect(await runDev3Setup(project, project, task, "/wt", "run-1", "feat/x")).toEqual({ kind: "ok" });
		expect(runHeadlessScript).toHaveBeenCalledWith(expect.objectContaining({ script: "bun install", cwd: "/wt", env: { DEV3_TASK_ID: "task-1" } }));
		// Preparation provisions the ports and the starter anew; the log goes to the task's folder, where it stays.
		expect(dev3TaskEnv).toHaveBeenCalledWith(project, task, "/wt", "feat/x", { fresh: true });
		expect(runHeadlessScript.mock.calls[0][0].files.log).toBe("/home/.dev3.0/worktrees/app/task-1/logs/setup.log");
		expect(addNote).not.toHaveBeenCalled();
		expect(pushCliAttention).not.toHaveBeenCalled();
	});

	it("tells the agent with a note and the user with a badge when it fails, and still lets the task start", async () => {
		runHeadlessScript.mockResolvedValue({ kind: "failed", exitCode: 2 });
		expect(await runDev3Setup(project, project, task, "/wt", "run-1")).toEqual({ kind: "failed", exitCode: 2 });
		const note = addNote.mock.calls[0][3] as string;
		expect(note).toContain("exited with code 2 while this task was being prepared");
		expect(note).toContain("npm ERR! missing token");
		expect(note).toContain("Full output: /home/.dev3.0/worktrees/app/task-1/logs/setup.log");
		expect(pushCliAttention).toHaveBeenCalledWith({ taskId: "task-1", projectId: "p1", reason: DEV3_SETUP_FAILED_ATTENTION });
	});
});

