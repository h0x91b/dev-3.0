import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Task } from "../../shared/types";
import { HARNESS_TASK_HIDDEN_PREFIX } from "../../shared/types";

vi.mock("../data", () => ({
	loadProjects: vi.fn(),
	loadVirtualProjects: vi.fn(async () => []),
	loadTasks: vi.fn(),
	loadHiddenHarnessTasks: vi.fn(),
	getProject: vi.fn(),
}));

import * as data from "../data";
import { resolveTaskFromParams } from "../cli-socket/task-resolution";
import { _resetHarnessVisibility, setOwnHarnessEnabled } from "../harness-visibility";

const project = { id: "p1aaaaaa-0000-0000-0000-000000000000", name: "Board" } as Project;
const board = { id: "b1000000-0000-0000-0000-000000000000", seq: 3, projectId: project.id, groupId: null } as Task;
const harness = { id: "h1000000-0000-0000-0000-000000000000", seq: 4, projectId: project.id, groupId: null, agentId: "builtin-dev3" } as Task;

beforeEach(() => {
	_resetHarnessVisibility();
	vi.mocked(data.loadProjects).mockResolvedValue([project]);
	vi.mocked(data.getProject).mockResolvedValue(project);
	vi.mocked(data.loadTasks).mockResolvedValue([board]);
	vi.mocked(data.loadHiddenHarnessTasks).mockResolvedValue([harness]);
});

describe("a ref to a harness task hidden by the setting", () => {
	it("is refused with the hidden-harness marker, scoped or not, by seq or by id", async () => {
		for (const params of [
			{ taskId: "seq:4" },
			{ taskId: harness.id },
			{ taskId: "seq:4", projectId: project.id },
			{ taskId: harness.id.slice(0, 8), projectId: project.id },
		]) {
			await expect(resolveTaskFromParams(params)).rejects.toThrow(HARNESS_TASK_HIDDEN_PREFIX);
		}
	});

	it("is an ordinary not-found once the setting is on, or for a task that does not exist", async () => {
		await expect(resolveTaskFromParams({ taskId: "seq:9" })).rejects.toThrow(/^Task not found/);
		setOwnHarnessEnabled(true);
		await expect(resolveTaskFromParams({ taskId: "seq:4" })).rejects.toThrow(/^Task not found/);
	});

	it("never stops a visible task from resolving", async () => {
		await expect(resolveTaskFromParams({ taskId: "seq:3" })).resolves.toMatchObject({ task: board });
	});
});
