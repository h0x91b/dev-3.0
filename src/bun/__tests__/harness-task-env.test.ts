import { beforeEach, describe, expect, it, vi } from "vitest";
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

import { resolveOperationalProjectConfig } from "../repo-config";
import { dev3TaskEnv, forgetDev3TaskEnv, userShellEnv } from "../harness-task-env";

const project = { id: "p1", name: "App", path: "/repo" } as unknown as Project;
const task = { id: "task-1234-abcd", seq: 7, projectId: "p1", title: "Fix it", status: "in-progress" } as unknown as Task;

beforeEach(() => {
	vi.clearAllMocks();
	forgetDev3TaskEnv(task.id);
});

describe("dev3TaskEnv", () => {
	it("never lets foreign code supply its own env", async () => {
		await dev3TaskEnv(project, { ...task, foreignCode: true } as Task, "/wt", null);
		expect(resolveOperationalProjectConfig).toHaveBeenCalledWith(expect.anything(), "/wt", { foreignCode: true });
	});
});

describe("userShellEnv", () => {
	it("has the task's env without the agent's part: no kill guard on PATH, no agent defaults, no proof", async () => {
		const env = await userShellEnv(project, task, "/wt");
		expect(env).toMatchObject({ PROJECT_FLAG: "on", DEV3_TASK_ID: "task-1234-abcd", DEV3_PORT0: "4100" });
		for (const key of ["PATH", "FORCE_HYPERLINK", "DEV3_AGENT_PROOF"]) expect(env, key).not.toHaveProperty(key);
		expect((await dev3TaskEnv(project, task, "/wt")).PATH).toBeTruthy();
	});
});

