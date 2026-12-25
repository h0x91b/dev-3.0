import { beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";

const DEV3_HOME = vi.hoisted(() => `${process.env.DEV3_TEST_ROOT}/auto-hibernate-snoozes`);

vi.mock("../paths", () => ({ DEV3_HOME, OPS_DIR: `${DEV3_HOME}/ops` }));
vi.mock("../file-lock", () => ({
	withFileLock: async <T>(_filePath: string, fn: () => Promise<T>): Promise<T> => fn(),
}));

import { loadAutoHibernateSnoozes } from "../auto-hibernate-snoozes";

const FILE = `${DEV3_HOME}/auto-hibernate-snoozes.json`;

beforeEach(() => {
	rmSync(DEV3_HOME, { recursive: true, force: true });
	mkdirSync(DEV3_HOME, { recursive: true });
});

describe("auto-hibernate snoozes on disk", () => {
	it("ignores a torn file and skips invalid entries", async () => {
		writeFileSync(FILE, "{ not json");
		expect((await loadAutoHibernateSnoozes()).size).toBe(0);
		writeFileSync(FILE, JSON.stringify({ snoozes: { ok: { until: 2, activityAt: 1 }, bad: { until: "x" }, nul: null } }));
		expect(await loadAutoHibernateSnoozes()).toEqual(new Map([["ok", { until: 2, activityAt: 1 }]]));
	});
});
