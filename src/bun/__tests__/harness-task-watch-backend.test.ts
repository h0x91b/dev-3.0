import { expect, it, vi } from "vitest";
import type { Project, Task } from "../../shared/types";
import type * as Data from "../data";
import type * as Snapshot from "../task-watch-snapshot";

const DEV3_HOME = vi.hoisted(() => `${process.env.DEV3_TEST_ROOT}/harness-task-watch-backend`);
vi.mock("../paths", () => ({ DEV3_HOME, OPS_DIR: `${DEV3_HOME}/ops` }));

const OWN = { id: "aaaaaaaa-0000-0000-0000-000000000001", name: "own" } as Project;
const OTHER = { id: "bbbbbbbb-0000-0000-0000-000000000002", name: "other" } as Project;
const task = (id: string, seq: number, project: Project) => ({ id, seq, projectId: project.id, status: "in-progress", title: id, description: "" }) as unknown as Task;
const COORDINATOR = task("c0000000-0000-0000-0000-000000000001", 1, OWN);
const OWN_7 = task("c0000000-0000-0000-0000-000000000007", 7, OWN);
const OTHER_7 = task("d0000000-0000-0000-0000-000000000007", 7, OTHER);
const OTHER_9 = task("d0000000-0000-0000-0000-000000000009", 9, OTHER);

vi.mock("../data", async (importOriginal) => ({
	...(await importOriginal<typeof Data>()),
	loadProjects: async () => [OTHER, OWN],
	loadVirtualProjects: async () => [],
	loadTasks: async (project: Project) => (project.id === OWN.id ? [COORDINATOR, OWN_7] : [OTHER_7, OTHER_9]),
	loadHiddenHarnessTasks: async () => [],
}));
vi.mock("../task-watch-snapshot", async (importOriginal) => ({
	...(await importOriginal<typeof Snapshot>()),
	watchEventsFor: async () => ({ closed: false, events: [] }),
	watchDependenciesFor: async () => [],
}));

import { harnessTaskWatchBackend } from "../harness-task-watch-backend";
import { loadWatchMemory } from "../task-watch-memory";

it("writes a colliding bare seq to the coordinator's own board, and another board's only when named", async () => {
	const follow = async (targetRef: string) => (await harnessTaskWatchBackend.apply({ parentRef: COORDINATOR.id, targetRef }, { kind: "follow" }, Date.now())).targetTaskId;

	expect(await follow("seq:7")).toBe(OWN_7.id);
	expect(await follow("seq:bbbbbbbb/7")).toBe(OTHER_7.id);
	expect(await follow(OTHER_9.id)).toBe(OTHER_9.id);
	await expect(follow("seq:9")).rejects.toThrow("seq:<project>/9");

	await harnessTaskWatchBackend.apply({ parentRef: COORDINATOR.id, targetRef: OTHER_9.id }, { kind: "set", dependsOn: ["seq:7"] }, Date.now());
	const records = Object.values((await loadWatchMemory(COORDINATOR.id))?.targets ?? {});
	expect(records.flatMap((record) => record.dependsOn ?? [])).toEqual([{ projectId: OWN.id, taskId: OWN_7.id }]);
});
