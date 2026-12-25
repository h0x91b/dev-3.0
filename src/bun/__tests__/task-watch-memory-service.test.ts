import { beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, rmSync } from "node:fs";
import type { Project, Task } from "../../shared/types";

const DEV3_HOME = vi.hoisted(() => `${process.env.DEV3_TEST_ROOT}/task-watch-memory-service`);
vi.mock("../paths", () => ({ DEV3_HOME, OPS_DIR: `${DEV3_HOME}/ops` }));

const fixtures = vi.hoisted(() => ({
	tasks: new Map<string, { project: Project; task: Task }>(),
	events: new Map<string, Array<{ id: string; version: string }>>(),
}));

vi.mock("../cli-socket/task-resolution", () => {
	const find = (ref: string) => {
		for (const entry of fixtures.tasks.values()) {
			if (entry.task.id === ref || `seq:${entry.task.seq}` === ref) return entry;
		}
		return null;
	};
	return {
		resolveTaskAcrossProjects: vi.fn(async (ref: string) => find(ref)),
		resolveTaskFromParams: vi.fn(async (params: { taskId: string }) => {
			const found = find(params.taskId);
			if (!found) throw new Error(`Task not found: ${params.taskId}`);
			return found;
		}),
		taskNotFoundError: (ref: string) => new Error(`Task not found: ${ref}`),
	};
});

vi.mock("../task-watch-snapshot", async (importOriginal) => ({
	...(await importOriginal<typeof import("../task-watch-snapshot")>()),
	watchEventsFor: vi.fn(async (_project: Project, task: Task) => ({
		closed: task.status === "completed" || task.status === "cancelled",
		events: fixtures.events.get(task.id) ?? [],
	})),
}));

import { applyWatchMemory, readWatchMemoryTarget } from "../task-watch-memory-service";

const BOARD = { id: "proj-main", name: "main" } as Project;
const OTHER = { id: "proj-other", name: "other" } as Project;

function task(id: string, seq: number, status: Task["status"], parent?: string): Task {
	return {
		id, seq, status, title: `Task ${seq}`, description: "", projectId: BOARD.id,
		...(parent ? { origin: { kind: "task", taskId: parent, projectId: BOARD.id } } : {}),
	} as unknown as Task;
}

const COORD = "c0000000-0000-0000-0000-000000000001";
const CHILD = "c0000000-0000-0000-0000-000000000002";
const PEER = "c0000000-0000-0000-0000-000000000003";
const DONE = "c0000000-0000-0000-0000-000000000004";

beforeEach(() => {
	rmSync(DEV3_HOME, { recursive: true, force: true });
	mkdirSync(DEV3_HOME, { recursive: true });
	fixtures.tasks.clear();
	fixtures.events.clear();
	fixtures.tasks.set(COORD, { project: BOARD, task: task(COORD, 1, "in-progress") });
	fixtures.tasks.set(CHILD, { project: BOARD, task: task(CHILD, 2, "user-questions", COORD) });
	fixtures.tasks.set(PEER, { project: OTHER, task: task(PEER, 3, "in-progress") });
	fixtures.tasks.set(DONE, { project: BOARD, task: task(DONE, 4, "completed", COORD) });
});

describe("task watch memory service", () => {
	it("lets a task write only its own memory, but read another's", async () => {
		await applyWatchMemory({ parentRef: COORD, targetRef: "seq:3", requesterTaskId: COORD }, { kind: "follow" });
		await expect(applyWatchMemory({ parentRef: COORD, targetRef: "seq:3", requesterTaskId: PEER }, { kind: "forget" })).rejects.toThrow(/only its own watch memory/);
		await expect(applyWatchMemory({ parentRef: "seq:1", targetRef: "seq:2", requesterTaskId: CHILD }, { kind: "unfollow" })).rejects.toThrow(/only its own/);
		expect((await readWatchMemoryTarget({ parentRef: COORD, targetRef: "seq:3", requesterTaskId: PEER })).record).toMatchObject({ follow: "explicit" });
	});

	it("refuses to watch itself and an unknown parent", async () => {
		await expect(applyWatchMemory({ parentRef: COORD, targetRef: COORD }, { kind: "follow" })).rejects.toThrow(/cannot watch itself/);
		await expect(applyWatchMemory({ parentRef: "seq:99", targetRef: "seq:2" }, { kind: "follow" })).rejects.toThrow(/not found/);
		await expect(applyWatchMemory({ parentRef: "", targetRef: "seq:2" }, { kind: "follow" })).rejects.toThrow(/parent task is required/);
	});

	it("reading writes nothing", async () => {
		const view = await readWatchMemoryTarget({ parentRef: COORD, targetRef: CHILD });
		expect(view).toMatchObject({ record: null, rev: 0, relation: "child" });
		expect((await readWatchMemoryTarget({ parentRef: COORD, targetRef: CHILD })).rev).toBe(0);
	});
});

