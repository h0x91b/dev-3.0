import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NotificationLogPage, NotificationLogRow } from "../../shared/notification-log";

const readNotificationLog = vi.fn();
vi.mock("../rpc", () => ({ api: { request: { readNotificationLog: (...args: unknown[]) => readNotificationLog(...args) } } }));

import { getNotificationTrafficState, loadNotificationTraffic, resetNotificationTrafficStore } from "../notification-traffic";

function row(message: string): NotificationLogRow {
	return {
		v: 1, at: "2026-09-07T10:00:00.000Z", mode: "toast", level: "info", message,
		taskId: null, taskSeq: null, projectId: null, sourceTaskId: null, sourceSeq: null,
		outcome: "delivered",
	};
}

function page(rows: NotificationLogRow[], overrides: Partial<NotificationLogPage> = {}): NotificationLogPage {
	return {
		rows,
		oldestDay: rows.length ? "2026-09-07" : null,
		newestDay: rows.length ? "2026-09-07" : null,
		retentionDays: 30,
		hasMore: false,
		...overrides,
	};
}

beforeEach(() => {
	vi.useFakeTimers();
	readNotificationLog.mockReset();
	resetNotificationTrafficStore();
});
afterEach(() => vi.useRealTimers());

describe("notification traffic store", () => {
	it("ignores a slow reply that a newer load already superseded", async () => {
		let releaseFirst: (value: NotificationLogPage) => void = () => {};
		readNotificationLog.mockImplementationOnce(() => new Promise(resolve => { releaseFirst = resolve; }));
		readNotificationLog.mockResolvedValueOnce(page([row("second")]));
		const first = loadNotificationTraffic();
		const second = loadNotificationTraffic();
		await second;
		releaseFirst(page([row("first")]));
		await first;
		expect(getNotificationTrafficState().rows.map(item => item.message)).toEqual(["second"]);
	});

	it("keeps what is on screen when the read fails, and says so", async () => {
		readNotificationLog.mockResolvedValueOnce(page([row("kept")]));
		await loadNotificationTraffic();
		readNotificationLog.mockRejectedValueOnce(new Error("transport"));
		await loadNotificationTraffic();
		const state = getNotificationTrafficState();
		expect(state.rows.map(item => item.message)).toEqual(["kept"]);
		expect(state.error).toBe(true);
	});
});
