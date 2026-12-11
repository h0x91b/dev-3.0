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
import { findTaskByRef, resolveTaskFromParams } from "../cli-socket/task-resolution";
import { _resetHarnessVisibility, setOwnHarnessEnabled } from "../harness-visibility";

const project = { id: "p1aaaaaa-0000-0000-0000-000000000000", name: "Board" } as Project;
const board = { id: "b1000000-0000-0000-0000-000000000000", seq: 3, projectId: project.id, groupId: null } as Task;
const harness = { id: "h1000000-0000-0000-0000-000000000000", seq: 4, projectId: project.id, groupId: null, agentHost: "harness" } as Task;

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

describe("seq aliases left by a collision repair", () => {
	const renumbered = { ...harness, seq: 9, seqAliases: [3] } as Task;

	it("gives a seq to the task holding it now, not to the alias", () => {
		expect(findTaskByRef([board, renumbered], "seq:3")).toBe(board);
	});

	it("refuses an alias two renumbered tasks share", () => {
		const other = { ...renumbered, id: "h2000000-0000-0000-0000-000000000000", seq: 10 } as Task;
		expect(() => findTaskByRef([renumbered, other], "seq:3")).toThrow(/ambiguous.*now seq:10/);
	});

	it("follows an alias nobody else holds", () => {
		expect(findTaskByRef([renumbered], "seq:3")).toBe(renumbered);
		expect(findTaskByRef([board, renumbered], "seq:9")).toBe(renumbered);
	});
});
