import { existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requireTestSandbox } from "../../../test-isolation";

const host = vi.hoisted(() => ({ fresh: false, off: null as string | null }));
vi.mock("../paths", () => ({ get freshDataHome() { return host.fresh; } }));
vi.mock("../analytics-identity", () => ({ telemetryOptOutSync: () => host.off }));

const root = requireTestSandbox();
let home: string;

/** One run of the app. */
async function launch() {
	vi.resetModules();
	return import("../work-history");
}

const at = (day: number, hour = 9) => new Date(2030, 0, day, hour);

beforeEach(() => {
	home = mkdtempSync(join(root, "work-"));
	vi.stubEnv("DEV3_HOME", home);
	host.fresh = false;
	host.off = null;
});
afterEach(() => { vi.unstubAllEnvs(); });

describe("work history", () => {
	it("reports each first of a new install once, across restarts", async () => {
		host.fresh = true;
		const first = await launch();
		first.initWorkHistory(at(1));
		expect(first.recordWorkHistory("project_added", "person", at(1))).toEqual([{ name: "first_project_added", params: { since_first_run: "under_10m" } }]);
		expect(first.recordWorkHistory("project_added", "person", at(1))).toEqual([]);
		host.fresh = false;
		const second = await launch();
		expect(second.recordWorkHistory("project_added", "person", at(3))).toEqual([]);
		expect(second.recordWorkHistory("task_completed", "person", at(3))).toEqual([{ name: "first_task_completed", params: { since_first_run: "1d_7d" } }]);
	});

	it("gives an existing install no firsts and counts a later person once, without waiting for a return visit", async () => {
		const app = await launch();
		expect(app.recordWorkHistory("task_created", "agent", at(1))).toEqual([]);
		expect(app.syncWorkHistory(at(1))).toEqual([]);
		expect(app.recordWorkHistory("agent_launched", "person", at(1, 23))).toEqual([]);
		expect(app.syncWorkHistory(at(1, 23))).toEqual([
			{ name: "work_day", params: { days_in_week: "1", user_state: "continuing", person_work: true } },
		]);
		// Recording never consumes a finished day, so a headless host loses none.
		expect(app.recordWorkHistory("agent_launched", "automation", at(2))).toEqual([]);
		expect(app.syncWorkHistory(at(3))).toEqual([
			{ name: "work_day", at: at(2, 12).getTime(), params: { days_in_week: "2-3", user_state: "continuing", person_work: false } },
		]);
		expect((await launch()).syncWorkHistory(at(3))).toEqual([]);
		// Completing is not a work day; a long gap is judged against the last one, however old.
		app.recordWorkHistory("task_completed", "person", at(10));
		app.recordWorkHistory("task_created", "person", at(16));
		expect(app.syncWorkHistory(at(17))).toMatchObject([{ params: { days_in_week: "1", user_state: "returned" } }]);
	});

	it("counts nothing while off, deletes only its own files on the user's choice, and does not turn new again", async () => {
		host.fresh = true;
		const app = await launch();
		app.recordWorkHistory("task_created", "person", at(1));
		const dir = join(home, "work-history");
		writeFileSync(join(dir, "foreign"), "");
		for (const off of ["dev", "qa"]) {
			host.off = off;
			app.initWorkHistory(at(2));
			expect(app.syncWorkHistory(at(2))).toEqual([]);
			expect(existsSync(join(dir, "since"))).toBe(true);
		}
		host.off = "setting";
		expect(app.recordWorkHistory("agent_launched", "person", at(2))).toBeNull();
		expect(readdirSync(dir)).toEqual(["foreign"]);
		host.off = null;
		expect(app.recordWorkHistory("agent_launched", "person", at(3))).toEqual([]);
	});
});
