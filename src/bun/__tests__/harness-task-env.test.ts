import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Task } from "../../shared/types";

vi.mock("../repo-config", () => ({ resolveProjectEnv: vi.fn(async () => ({ PROJECT_FLAG: "on" })) }));
vi.mock("../port-pool", () => ({
	allocatePorts: vi.fn(async () => [4100, 4101]),
	buildPortEnv: (ports: number[]) => Object.fromEntries(ports.map((port, index) => [`DEV3_PORT${index}`, String(port)])),
}));
vi.mock("../artifact-template", () => ({ ensureArtifactTemplateEnv: () => ({ DEV3_ARTIFACT_TEMPLATE_DIR: "/starter" }) }));

import { allocatePorts } from "../port-pool";
import { resolveProjectEnv } from "../repo-config";
import { dev3TaskEnv } from "../harness-task-env";

const project = { id: "p1", name: "App", path: "/repo", portCount: 2 } as unknown as Project;
const task = { id: "task-1234-abcd", seq: 7, projectId: "p1", title: "Fix it", status: "in-progress" } as unknown as Task;

beforeEach(() => vi.clearAllMocks());

describe("dev3TaskEnv", () => {
	it("gives a dev3 task's processes what a terminal launch gives its pane: project env, identity, starter, ports", async () => {
		const env = await dev3TaskEnv(project, task, "/wt", "feat/x");
		expect(env).toMatchObject({ PROJECT_FLAG: "on", DEV3_TASK_ID: "task-1234-abcd", DEV3_ARTIFACT_TEMPLATE_DIR: "/starter", DEV3_PORT0: "4100", DEV3_PORT1: "4101" });
		expect(allocatePorts).toHaveBeenCalledWith("task-1234-abcd", 2);
	});

	it("never lets foreign code supply its own env", async () => {
		await dev3TaskEnv(project, { ...task, foreignCode: true } as Task, "/wt", null);
		expect(resolveProjectEnv).toHaveBeenCalledWith(expect.anything(), "/wt", { foreignCode: true });
	});

	it("starts without ports when they cannot be allocated", async () => {
		vi.mocked(allocatePorts).mockRejectedValueOnce(new Error("pool exhausted"));
		const env = await dev3TaskEnv(project, task, "/wt", null);
		expect(env.DEV3_PORT0).toBeUndefined();
		expect(env.PROJECT_FLAG).toBe("on");
	});
});
