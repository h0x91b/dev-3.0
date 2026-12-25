import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appendFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";

// A real filesystem, redirected: the point of these cases is that appends land as
// bytes and that pruning deletes files, neither of which a mocked fs can prove.
const home = vi.hoisted(() => require("node:fs").mkdtempSync(`${require("node:os").tmpdir()}/dev3-notiflog-`) as string);
vi.mock("../paths", () => ({ DEV3_HOME: home, OPS_DIR: `${home}/ops`, SANDBOX_DIR: `${home}/sandbox` }));
vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import { type NotificationLogInput } from "../../shared/notification-log";
import { DEFAULT_LOG_RETENTION_DAYS } from "../../shared/log-retention";
import { appendNotificationLog, notificationLogDir, pruneNotificationLog, resetNotificationLogPruneState } from "../notification-log";

function makeRow(overrides: Partial<NotificationLogInput> = {}): NotificationLogInput {
	return {
		at: "2026-09-07T10:00:00.000Z",
		mode: "toast",
		level: "info",
		message: "build green",
		taskId: "task-1",
		taskSeq: 1813,
		taskTitle: "Record notification history",
		projectId: "proj-1",
		projectName: "dev-3.0",
		sourceTaskId: "task-1",
		sourceSeq: 1813,
		outcome: "delivered",
		...overrides,
	};
}

function readDay(day: string): string[] {
	return readFileSync(`${notificationLogDir()}/${day}.jsonl`, "utf8").split("\n").filter(Boolean);
}

beforeEach(() => {
	resetNotificationLogPruneState();
	rmSync(notificationLogDir(), { recursive: true, force: true });
});

afterEach(() => {
	vi.useRealTimers();
});

describe("notification log on disk", () => {
	it("appends, never overwrites, into a 0600 day-file named for the local day", () => {
		const { statSync } = require("node:fs");
		appendNotificationLog(makeRow({ message: "first" }), new Date(2026, 8, 7, 23, 30));
		appendNotificationLog(makeRow({ message: "second" }), new Date(2026, 8, 7, 9, 0));
		expect(readdirSync(notificationLogDir())).toEqual(["2026-09-07.jsonl"]);
		expect(readDay("2026-09-07").map((line) => JSON.parse(line).message)).toEqual(["first", "second"]);
		expect(statSync(`${notificationLogDir()}/2026-09-07.jsonl`).mode & 0o777).toBe(0o600);
	});

	it("deletes day-files outside the retention window and keeps the edge", () => {
		const now = new Date(2026, 8, 7);
		mkdirSync(notificationLogDir(), { recursive: true });
		const dayMs = 24 * 60 * 60 * 1000;
		const oldest = new Date(now.getTime() - (DEFAULT_LOG_RETENTION_DAYS - 1) * dayMs);
		const expired = new Date(now.getTime() - DEFAULT_LOG_RETENTION_DAYS * dayMs);
		const stamp = (date: Date) =>
			`${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
		for (const date of [oldest, expired]) {
			appendFileSync(`${notificationLogDir()}/${stamp(date)}.jsonl`, "{}\n");
		}
		appendFileSync(`${notificationLogDir()}/notes.txt`, "not a day file\n");

		expect(pruneNotificationLog(DEFAULT_LOG_RETENTION_DAYS, now)).toBe(1);
		const left = readdirSync(notificationLogDir());
		expect(left).toContain(`${stamp(oldest)}.jsonl`);
		expect(left).not.toContain(`${stamp(expired)}.jsonl`);
		expect(left).toContain("notes.txt");
	});

	it("skips the whole day's prune while settings.json is unreadable and prunes on the next day once it is fixed", () => {
		mkdirSync(notificationLogDir(), { recursive: true });
		appendFileSync(`${notificationLogDir()}/2001-01-01.jsonl`, "{}\n");
		try {
			for (const broken of ["{ not json", JSON.stringify({ logRetentionDays: "abc" })]) {
				writeFileSync(`${home}/settings.json`, broken);
				appendNotificationLog(makeRow(), new Date(2026, 8, 7, 8, 0));
				expect(readdirSync(notificationLogDir())).toContain("2001-01-01.jsonl");
			}

			writeFileSync(`${home}/settings.json`, JSON.stringify({}));
			appendNotificationLog(makeRow(), new Date(2026, 8, 7, 9, 0));
			expect(readdirSync(notificationLogDir())).toContain("2001-01-01.jsonl");
			appendNotificationLog(makeRow(), new Date(2026, 8, 8, 9, 0));
			expect(readdirSync(notificationLogDir())).not.toContain("2001-01-01.jsonl");
		} finally {
			rmSync(`${home}/settings.json`, { force: true });
		}
	});
});
