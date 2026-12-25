import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";

// A real filesystem, redirected: what is under test is reading day-files off disk,
// including a torn line and a day the retention prune already deleted.
const home = vi.hoisted(() => require("node:fs").mkdtempSync(`${require("node:os").tmpdir()}/dev3-notifread-`) as string);
vi.mock("../paths", () => ({ DEV3_HOME: home, OPS_DIR: `${home}/ops`, SANDBOX_DIR: `${home}/sandbox` }));
vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock("../rpc-handlers/shared-pure", () => ({ getPushMessage: () => null }));

import { type NotificationLogInput, serializeNotificationLogRow } from "../../shared/notification-log";
import { notificationLogDir, readNotificationLog } from "../notification-log";

const dir = () => notificationLogDir();

function row(overrides: Partial<NotificationLogInput> = {}): string {
	return serializeNotificationLogRow({
		at: "2026-09-07T10:00:00.000Z",
		mode: "toast",
		level: "info",
		message: "build green",
		taskId: "task-1",
		taskSeq: 11,
		projectId: "proj-1",
		sourceTaskId: "task-1",
		sourceSeq: 11,
		outcome: "delivered",
		...overrides,
	});
}

function writeDay(day: string, lines: string[]): void {
	mkdirSync(dir(), { recursive: true });
	writeFileSync(`${dir()}/${day}.jsonl`, lines.join(""));
}

beforeEach(() => rmSync(dir(), { recursive: true, force: true }));
afterEach(() => rmSync(dir(), { recursive: true, force: true }));

describe("readNotificationLog", () => {
	it("skips a torn line instead of losing the day it lives in", () => {
		writeDay("2026-09-07", [row({ message: "before" }), '{"v":1,"at":"2026-09-0', "\n", row({ message: "after" })]);
		expect(readNotificationLog().rows.map(item => item.message)).toEqual(["after", "before"]);
	});

	describe("project filtering", () => {
		beforeEach(() => {
			writeDay("2026-09-07", [
				row({ message: "visible project", projectId: "proj-1" }),
				row({ message: "sensitive project", projectId: "proj-secret" }),
				row({ message: "no project at all", projectId: null, taskId: null, taskSeq: null, sourceTaskId: null, sourceSeq: null }),
			]);
		});

		it("keeps allowed projects and always the rows with no project; an empty allowlist keeps only those, none filters nothing", () => {
			expect(readNotificationLog({ projectIds: ["proj-1"] }).rows.map(item => item.message)).toEqual(["no project at all", "visible project"]);
			expect(readNotificationLog({ projectIds: [] }).rows.map(item => item.message)).toEqual(["no project at all"]);
			expect(readNotificationLog().rows).toHaveLength(3);
		});
	});
});
