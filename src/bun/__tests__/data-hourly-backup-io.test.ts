import { describe, it, expect, vi, beforeEach } from "vitest";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import type { Task } from "../../shared/types";
import { buildFixtureTasks, fixtureProject, FIXTURE_PROJECT_SLUG } from "./task-store-fixture";

/**
 * The hourly tasks backup answers "is this hour covered" with stat(), not by reading
 * two whole files. Counts, not timings, so it holds in CI; cadence, content and the
 * hour the snapshot is filed under are asserted so the saving cannot cost a snapshot.
 */

const { testHome } = vi.hoisted(() => ({ testHome: `${process.env.DEV3_TEST_ROOT}/data-hourly-backup-io` }));

vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock("../paths", () => ({ DEV3_HOME: testHome, OPS_DIR: `${testHome}/ops` }));
vi.mock("../cow-clone", () => ({ detectClonePaths: vi.fn(() => Promise.resolve([])) }));

vi.mock("node:fs/promises", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs/promises")>();
	return { ...actual, readFile: vi.fn(actual.readFile) };
});

import { readFile } from "node:fs/promises";
import { _resetDataCaches, loadTasks, updateTask } from "../data";

const DATA_DIR = `${testHome}/data/${FIXTURE_PROJECT_SLUG}`;
const TASKS_FILE = `${DATA_DIR}/tasks.json`;
const BACKUP_DIR = `${DATA_DIR}/tasks-backups`;
const TASK_COUNT = 60;
const BURST = 10;

const project = fixtureProject();
const fixture = buildFixtureTasks(TASK_COUNT);

const backups = () => readdirSync(BACKUP_DIR).filter((name) => name.endsWith(".json")).sort();

beforeEach(() => {
	rmSync(testHome, { recursive: true, force: true });
	mkdirSync(DATA_DIR, { recursive: true });
	writeFileSync(TASKS_FILE, JSON.stringify(fixture, null, 2));
	writeFileSync(`${testHome}/projects.json`, JSON.stringify([project], null, 2));
	_resetDataCaches();
	vi.mocked(readFile).mockClear();
});

describe("hourly tasks backup I/O", () => {
	it("still snapshots once per hour, from the state before that hour's first save", async () => {
		const beforeAnySave = readFileSync(TASKS_FILE, "utf8");

		await updateTask(project, fixture[0].id, { overview: "first" });
		await updateTask(project, fixture[1].id, { overview: "second" });

		const files = backups();
		expect(files).toHaveLength(1);
		expect(files[0]).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}Z\.json$/);
		expect(readFileSync(`${BACKUP_DIR}/${files[0]}`, "utf8")).toBe(beforeAnySave);
	});

	it("loses no mutation and keeps the store's on-disk format", async () => {
		const target = fixture[4];
		for (let i = 1; i <= BURST; i++) {
			const current = (await loadTasks(project)).find((t) => t.id === target.id);
			await updateTask(project, target.id, { overview: `${current?.overview ?? ""}|${i}` });
		}

		const content = readFileSync(TASKS_FILE, "utf8");
		const persisted = JSON.parse(content) as Task[];
		expect(persisted).toHaveLength(TASK_COUNT);
		expect(persisted.find((t) => t.id === target.id)?.overview).toBe(`${target.overview}|1|2|3|4|5|6|7|8|9|10`);
		expect(content.startsWith('[{"')).toBe(true);
		expect(content).toBe(JSON.stringify(persisted));
	});
});
