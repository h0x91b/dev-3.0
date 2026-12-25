import { describe, it, expect, vi, beforeEach } from "vitest";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import type { Automation, Project } from "../../shared/types";

const TEST_HOME = vi.hoisted(() => `${process.env.DEV3_TEST_ROOT}/automations-data`);

vi.mock("../logger", () => ({
	createLogger: () => ({
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
	}),
}));

vi.mock("../paths", () => ({
	DEV3_HOME: TEST_HOME,
	OPS_DIR: `${TEST_HOME}/ops`,
}));

vi.mock("../cow-clone", () => ({
	detectClonePaths: vi.fn(() => Promise.resolve([])),
}));

vi.mock("../file-lock", () => ({
	withFileLock: async <T>(_filePath: string, fn: () => Promise<T>): Promise<T> => fn(),
}));

beforeEach(() => {
	rmSync(TEST_HOME, { recursive: true, force: true });
	mkdirSync(TEST_HOME, { recursive: true });
});

import { addAutomation, automationsFile, recordAutomationRuns, updateAutomation } from "../automations-data";

const project: Project = {
	id: "proj-1",
	name: "Test Project",
	path: "/tmp/test-repo",
	setupScript: "",
	devScript: "",
	cleanupScript: "",
	defaultBaseBranch: "main",
	createdAt: "2026-01-01T00:00:00Z",
};

const draft = {
	name: "Nightly sweep",
	prompt: "Run the nightly dependency sweep.",
	rrule: "FREQ=DAILY;BYHOUR=9;BYMINUTE=0",
	timezone: "UTC",
};

describe("addAutomation", () => {
	it("creates and persists an automation with a computed nextRunAt", async () => {
		const a = await addAutomation(project, draft);
		expect(a.name).toBe("Nightly sweep");
		expect(a.enabled).toBe(true);
		expect(a.catchUp).toBe("skip");
		expect(a.nextRunAt).not.toBeNull();
		expect(new Date(a.nextRunAt!).getTime()).toBeGreaterThan(Date.now());

		const onDisk = JSON.parse(readFileSync(automationsFile(project), "utf8")) as Automation[];
		expect(onDisk).toHaveLength(1);
		expect(onDisk[0].id).toBe(a.id);
	});
});

describe("updateAutomation", () => {
	it("recomputes nextRunAt when the schedule changes", async () => {
		const a = await addAutomation(project, draft);
		const updated = await updateAutomation(project, a.id, { rrule: "FREQ=WEEKLY;BYDAY=MO;BYHOUR=8" });
		expect(updated.rrule).toBe("FREQ=WEEKLY;BYDAY=MO;BYHOUR=8");
		expect(updated.nextRunAt).not.toBe(a.nextRunAt);
		// Next Monday 08:00 UTC.
		expect(new Date(updated.nextRunAt!).getUTCDay()).toBe(1);
	});
});

describe("recordAutomationRuns", () => {
	it("prepends runs, caps history, and advances nextRunAt", async () => {
		const a = await addAutomation(project, draft);
		const mkRun = (i: number) => ({
			id: `run-${i}`,
			scheduledFor: new Date(Date.UTC(2026, 0, 1 + i, 9)).toISOString(),
			firedAt: new Date(Date.UTC(2026, 0, 1 + i, 9)).toISOString(),
			status: "created" as const,
			taskId: `task-${i}`,
		});
		for (let i = 0; i < 25; i++) {
			await recordAutomationRuns(project, a.id, [mkRun(i)]);
		}
		const updated = await recordAutomationRuns(project, a.id, [], { nextRunAt: "2026-12-31T09:00:00.000Z" });
		expect(updated.runs.length).toBe(20); // MAX_AUTOMATION_RUNS_KEPT
		expect(updated.runs[0].id).toBe("run-24"); // newest first
		expect(updated.nextRunAt).toBe("2026-12-31T09:00:00.000Z");
	});
});

