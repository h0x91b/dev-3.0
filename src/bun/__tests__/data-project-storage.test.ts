import { beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import type { Project } from "../../shared/types";

const TEST_HOME = vi.hoisted(() => `${process.env.DEV3_TEST_ROOT}/data-project-storage`);

vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

vi.mock("../paths", () => ({
	DEV3_HOME: `${TEST_HOME}/home`,
	OPS_DIR: `${TEST_HOME}/home/ops`,
}));

const lockHooks = vi.hoisted(() => ({ beforeRun: null as null | (() => void), locked: [] as string[] }));

vi.mock("../file-lock", () => ({
	withFileLock: async <T>(filePath: string, fn: () => Promise<T>): Promise<T> => {
		lockHooks.locked.push(filePath);
		const hook = lockHooks.beforeRun;
		lockHooks.beforeRun = null;
		hook?.();
		return fn();
	},
}));

import { addTask } from "../data";
import { _resetStorageSwitches, recordStorageSwitch } from "../project-storage-live";
import { projectSlug } from "../git";

function project(id: string, name: string, storageRoot?: "project"): Project {
	return {
		id,
		name,
		path: `${TEST_HOME}/${name}`,
		setupScript: "",
		devScript: "",
		cleanupScript: "",
		defaultBaseBranch: "main",
		createdAt: "2025-01-01T00:00:00Z",
		...(storageRoot ? { storageRoot } : {}),
	};
}

const homeTasksFile = (p: Project) => `${TEST_HOME}/home/data/${projectSlug(p.path)}/tasks.json`;
const inProjectTasksFile = (p: Project) => `${p.path}/.dev3/data/tasks.json`;

beforeEach(() => {
	_resetStorageSwitches();
	lockHooks.beforeRun = null;
	lockHooks.locked = [];
	rmSync(TEST_HOME, { recursive: true, force: true });
	mkdirSync(`${TEST_HOME}/home`, { recursive: true });
});

describe("per-project storage root", () => {
	it("sends a write from a Project loaded before the switch to the new location", async () => {
		const stale = project("p-stale", "stale");
		mkdirSync(stale.path, { recursive: true });
		recordStorageSwitch(stale.id, "project");

		const task = await addTask(stale, "Written after the switch");

		expect(task.taskDirLocation).toBe("project");
		expect(existsSync(inProjectTasksFile(stale))).toBe(true);
		expect(existsSync(homeTasksFile(stale))).toBe(false);
	});

	it("retries on the new lock when the board moves while a writer waits on the old one", async () => {
		const moving = project("p-moving", "moving");
		mkdirSync(moving.path, { recursive: true });
		lockHooks.beforeRun = () => recordStorageSwitch(moving.id, "project");

		await addTask(moving, "Queued behind the switch");

		expect(lockHooks.locked).toEqual([homeTasksFile(moving), inProjectTasksFile(moving)]);
		expect(existsSync(inProjectTasksFile(moving))).toBe(true);
		expect(existsSync(homeTasksFile(moving))).toBe(false);
	});
});
