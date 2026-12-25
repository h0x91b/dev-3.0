import { describe, it, expect, vi, beforeEach } from "vitest";
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import type { Project } from "../../shared/types";

const TEST_HOME = vi.hoisted(() => `${process.env.DEV3_TEST_ROOT}/data-projects-backup`);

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

import { addProject, backupProjectsHourly, updateProject } from "../data";

const PROJECTS_FILE = `${TEST_HOME}/projects.json`;

function todayBackupFile(): string {
	return `${TEST_HOME}/projects-${new Date().toISOString().slice(0, 10)}.json.bak`;
}

function seedProjects(projects: Partial<Project>[]): void {
	writeFileSync(PROJECTS_FILE, JSON.stringify(projects, null, 2));
}

describe("daily projects.json backups", () => {
	it("writes a daily .bak with the pre-save content on the first save of the day, and never overwrites it that day", async () => {
		seedProjects([{ id: "old", name: "Old", path: "/tmp/old" } as Project]);

		const added = await addProject("/tmp/new-repo", "New Repo");
		await updateProject(added.id, { devScript: "bun run dev" });

		const backup = todayBackupFile();
		expect(existsSync(backup)).toBe(true);
		const backedUp = JSON.parse(readFileSync(backup, "utf-8"));
		expect(backedUp).toHaveLength(1);
		expect(backedUp[0].id).toBe("old");
	});
});

describe("hourly projects.json backups", () => {
	const HOURLY_DIR = `${TEST_HOME}/projects-backups`;
	const LAST_GOOD = `${TEST_HOME}/projects-last-known-good.json`;

	it("keeps a good copy that no rotation can evict", async () => {
		seedProjects(Array.from({ length: 29 }, (_, i) => ({ id: `p${i}`, name: `P${i}`, path: `/tmp/p${i}` }) as Project));
		await backupProjectsHourly(new Date("2026-08-31T10:00:00.000Z"));
		expect(JSON.parse(readFileSync(LAST_GOOD, "utf-8"))).toHaveLength(29);

		// The wreck arrives as the next hour's pre-write content.
		seedProjects([{ id: "only", name: "dev-3.0", path: "/tmp/only" } as Project]);
		await backupProjectsHourly(new Date("2026-08-31T11:00:00.000Z"));

		// The hourly slot faithfully holds the wreck; the good copy is untouched.
		expect(JSON.parse(readFileSync(`${HOURLY_DIR}/2026-08-31T11Z.json`, "utf-8"))).toHaveLength(1);
		expect(JSON.parse(readFileSync(LAST_GOOD, "utf-8"))).toHaveLength(29);
	});

	it("never lets unreadable bytes become the good copy", async () => {
		seedProjects([{ id: "a", name: "A", path: "/tmp/a" } as Project]);
		await backupProjectsHourly(new Date("2026-08-31T10:00:00.000Z"));

		writeFileSync(PROJECTS_FILE, "{ truncated");
		await backupProjectsHourly(new Date("2026-08-31T11:00:00.000Z"));

		expect(JSON.parse(readFileSync(LAST_GOOD, "utf-8"))).toHaveLength(1);
	});
});
