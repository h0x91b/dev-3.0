import { describe, it, expect, vi, beforeEach } from "vitest";
import { mkdirSync, rmSync } from "node:fs";

const DEV3_HOME = vi.hoisted(() => `${process.env.DEV3_TEST_ROOT}/data-virtual-projects`);

vi.mock("../logger", () => ({
	createLogger: () => ({
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
	}),
}));

vi.mock("../paths", () => ({
	DEV3_HOME,
	OPS_DIR: `${DEV3_HOME}/ops`,
}));

vi.mock("../cow-clone", () => ({
	detectClonePaths: vi.fn(() => Promise.resolve([])),
}));

vi.mock("../file-lock", () => ({
	withFileLock: async <T>(_filePath: string, fn: () => Promise<T>): Promise<T> => fn(),
}));

beforeEach(async () => {
	rmSync(DEV3_HOME, { recursive: true, force: true });
	mkdirSync(DEV3_HOME, { recursive: true });
	const { _resetDataCaches } = await import("../data");
	_resetDataCaches();
});

import { addVirtualProject, ensureBuiltinOperationsBoard, loadVirtualProjects, removeProject } from "../data";

describe("addVirtualProject", () => {
	it("never reuses a slug while its data/ dir survives", async () => {
		// Simulate a deleted-then-recreated board: the munged data dir survives.
		const opsPath = `${DEV3_HOME}/ops/operations`;
		const survivingDataDir = `${DEV3_HOME}/data/${opsPath.replace(/^\//, "").replaceAll("/", "-")}`;
		mkdirSync(survivingDataDir, { recursive: true });
		const project = await addVirtualProject("Operations");
		expect(project.path).toBe(`${DEV3_HOME}/ops/operations-2`);
	});
});

describe("ensureBuiltinOperationsBoard", () => {
	it("refuses to delete the built-in Operations board (would dead-end ⌘0 + orphan tasks)", async () => {
		const board = await ensureBuiltinOperationsBoard("Operations");
		await removeProject(board.id);
		const all = await loadVirtualProjects();
		expect(all.find((p) => p.id === board.id)).toBeTruthy();
		expect(all.filter((p) => p.builtin)).toHaveLength(1);

		// A NON-builtin virtual board is still soft-deleted.
		const other = await addVirtualProject("Experiments");
		expect(other.builtin).toBeFalsy();
		await removeProject(other.id);
		expect((await loadVirtualProjects()).find((p) => p.id === other.id)).toBeFalsy();
	});
});

