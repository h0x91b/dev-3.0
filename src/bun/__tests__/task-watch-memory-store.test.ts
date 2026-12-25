import { beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const DEV3_HOME = vi.hoisted(() => `${process.env.DEV3_TEST_ROOT}/task-watch-memory-store`);
vi.mock("../paths", () => ({ DEV3_HOME, OPS_DIR: `${DEV3_HOME}/ops` }));

import { loadWatchMemory, mutateWatchMemory, watchMemoryPath } from "../task-watch-memory";

const PARENT = "11111111-2222-3333-4444-555555555555";
const A = { projectId: "proj-a", taskId: "task-a" };
const B = { projectId: "proj-b", taskId: "task-b" };
const FILE = `${DEV3_HOME}/task-watch/${PARENT}.json`;

beforeEach(() => {
	rmSync(DEV3_HOME, { recursive: true, force: true });
	mkdirSync(DEV3_HOME, { recursive: true });
});

describe("task watch memory on disk", () => {
	it("keeps concurrent writes to different fields and targets of one parent", async () => {
		await Promise.all([
			mutateWatchMemory(PARENT, A, { kind: "set", expectation: "x" }),
			mutateWatchMemory(PARENT, A, { kind: "set", nextAction: "y" }),
			mutateWatchMemory(PARENT, B, { kind: "follow", isChild: false }),
			mutateWatchMemory(PARENT, A, { kind: "ack", events: [{ id: "needs-input", version: "1" }] }),
			mutateWatchMemory(PARENT, A, { kind: "ack", events: [{ id: "needs-input", version: "1" }] }),
		]);
		const memory = await loadWatchMemory(PARENT);
		expect(memory?.targets["proj-a:task-a"]).toMatchObject({ expectation: "x", nextAction: "y", acked: { "needs-input": { version: "1" } } });
		expect(memory?.targets["proj-b:task-b"]).toMatchObject({ follow: "explicit" });
		expect(memory?.rev).toBe(4);
	});

	it("never overwrites a file it cannot read", async () => {
		mkdirSync(`${DEV3_HOME}/task-watch`, { recursive: true });
		writeFileSync(FILE, "{ torn");
		await expect(mutateWatchMemory(PARENT, A, { kind: "set", expectation: "x" })).rejects.toThrow(/Nothing was changed/);
		await expect(loadWatchMemory(PARENT)).rejects.toThrow(/not valid JSON/);
		expect(readFileSync(FILE, "utf8")).toBe("{ torn");
	});

	it("refuses a parent id that could escape its directory", () => {
		expect(() => watchMemoryPath("../../etc/passwd")).toThrow(/Invalid parent task id/);
	});
});
