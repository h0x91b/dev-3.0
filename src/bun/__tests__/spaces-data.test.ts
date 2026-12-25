import { describe, it, expect, vi, beforeEach } from "vitest";
import { mkdirSync, readFileSync, rmSync } from "node:fs";

const DEV3_HOME = vi.hoisted(() => `${process.env.DEV3_TEST_ROOT}/spaces-data`);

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

const SPACES_FILE = `${DEV3_HOME}/spaces.json`;

beforeEach(async () => {
	rmSync(DEV3_HOME, { recursive: true, force: true });
	mkdirSync(DEV3_HOME, { recursive: true });
	const { _resetSpacesCache } = await import("../spaces-data");
	_resetSpacesCache();
});

import { SpaceValidationError, createSpace, deleteSpace, loadSpacesFile, renameSpace, reorderMixed, setDigitSlots, setProjectSpaces, unpinRemovedProject } from "../spaces-data";
import type { SpacesFile } from "../../shared/types";

describe("createSpace", () => {
	it("persists, appends to order, dedupes ids in order, and rejects empty name or membership", async () => {
		await expect(createSpace("X", [])).rejects.toBeInstanceOf(SpaceValidationError);
		await expect(createSpace("  ", ["p1"])).rejects.toBeInstanceOf(SpaceValidationError);
		const s = await createSpace("Client X", ["p1"]);
		expect(s.id).toMatch(/^sp_/);
		expect(s.parentId).toBeNull();
		const file = await loadSpacesFile();
		expect(file.spaces[0].projectIds).toEqual(["p1"]);
		expect(file.order).toEqual([s.id]);
		const deduped = await createSpace("A", ["p1", "p2", "p1"]);
		expect(deduped.projectIds).toEqual(["p1", "p2"]);
	});
});

describe("setProjectSpaces", () => {
	it("adds and removes edges, appending on add", async () => {
		const a = await createSpace("A", ["p0"]);
		const b = await createSpace("B", ["p0"]);
		await setProjectSpaces("p1", [a.id]);
		expect((await loadSpacesFile()).spaces.find((s) => s.id === a.id)!.projectIds).toEqual(["p0", "p1"]);
		await setProjectSpaces("p1", [b.id]);
		const file = await loadSpacesFile();
		expect(file.spaces.find((s) => s.id === a.id)!.projectIds).toEqual(["p0"]);
		expect(file.spaces.find((s) => s.id === b.id)!.projectIds).toEqual(["p0", "p1"]);
	});

	it("auto-soft-deletes a space when its last member leaves and reports it", async () => {
		const a = await createSpace("A", ["p1"]);
		const { autoDeleted, file } = await setProjectSpaces("p1", []);
		expect(autoDeleted.map((s) => s.id)).toEqual([a.id]);
		expect(file.spaces.find((s) => s.id === a.id)!.deleted).toBe(true);
		expect(file.order).toEqual([]);
	});
});

describe("deleteSpace", () => {
	it("soft-deletes, keeps the record on disk, and is idempotent", async () => {
		const a = await createSpace("A", ["p1"]);
		await deleteSpace(a.id);
		const raw = JSON.parse(readFileSync(SPACES_FILE, "utf8")) as SpacesFile;
		expect(raw.spaces[0].deleted).toBe(true);
		expect(raw.order).toEqual([]);
		await expect(deleteSpace(a.id)).resolves.toBeUndefined();
	});
});

describe("reordering", () => {
	it("later space edits keep digitSlots, which older builds never write", async () => {
		const a = await createSpace("A", ["p1"]);
		await setDigitSlots([null, a.id]);
		await renameSpace(a.id, "A2");
		await reorderMixed([a.id]);
		expect((await loadSpacesFile()).digitSlots).toEqual([null, a.id]);
	});

	it("deleting a space or removing a project takes it off its key, so neither comes back pinned", async () => {
		const a = await createSpace("A", ["p1"]);
		await setDigitSlots(["p2", a.id, "p3"]);
		await deleteSpace(a.id);
		expect((await loadSpacesFile()).digitSlots).toEqual(["p2", null, "p3"]);
		expect(await unpinRemovedProject("p3")).toBe(true);
		expect(await unpinRemovedProject("p9")).toBe(false);
		expect((await loadSpacesFile()).digitSlots).toEqual(["p2"]);
	});
});

