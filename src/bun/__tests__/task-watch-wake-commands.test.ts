import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { rmSync } from "node:fs";

const home = vi.hoisted(() => require("node:fs").mkdtempSync(`${require("node:os").tmpdir()}/dev3-wake-cmd-`) as string);
vi.mock("../paths", () => ({ DEV3_HOME: home, OPS_DIR: `${home}/ops`, SANDBOX_DIR: `${home}/sandbox` }));
vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
const current = vi.hoisted(() => ({ task: null as unknown }));
vi.mock("../cli-socket/task-resolution", () => ({
	resolveTaskFromParams: vi.fn(async () => ({ project: { id: "a1c9fe4e-8389-4214-9018-4a2580c261f0", path: "/tmp/wake-cmd-project" }, task: current.task })),
}));

import type { Task } from "../../shared/types";
import { taskWatchWakeHandlers } from "../cli-socket/task-watch-wake-commands";
import { readWakeFile, taskWatchDir } from "../task-watch-wake-store";
import { formatNotifyStatus } from "../../cli/commands/task-watch-notify";

const ID = "9c9f7117-2222-4000-8000-000000000003";
const task = (overrides: Partial<Task> = {}) => ({ id: ID, seq: 2916, status: "in-progress", taskType: "coordinator", agentId: "builtin-dev3", ...overrides }) as unknown as Task;

beforeEach(() => rmSync(taskWatchDir(), { recursive: true, force: true }));
afterAll(() => rmSync(home, { recursive: true, force: true }));

describe("dev3 task watch notify", () => {
	it("is off by default, turns on and off, and writes nothing but the wake file", async () => {
		current.task = task();
		const off = await taskWatchWakeHandlers["taskWatch.notify.get"]({ taskId: ID });
		expect(off).toMatchObject({ enabled: false, running: false, delivered: 0 });
		expect((await readWakeFile(ID)).kind).toBe("missing");

		const on = await taskWatchWakeHandlers["taskWatch.notify.set"]({ taskId: ID, enabled: true });
		expect(on).toMatchObject({ enabled: true, parent: "receivable" });
		const read = await readWakeFile(ID);
		expect(read.kind === "ok" && read.file.optIn?.enabled).toBe(true);

		const again = await taskWatchWakeHandlers["taskWatch.notify.set"]({ taskId: ID, enabled: true });
		expect((again as { since: string }).since).toBe((on as { since: string }).since);

		await taskWatchWakeHandlers["taskWatch.notify.set"]({ taskId: ID, enabled: false });
		expect(await taskWatchWakeHandlers["taskWatch.notify.get"]({ taskId: ID })).toMatchObject({ enabled: false });
	});

	it("refuses to turn on for a task that is not a coordinator, but always lets it turn off", async () => {
		current.task = task({ taskType: null });
		await expect(taskWatchWakeHandlers["taskWatch.notify.set"]({ taskId: ID, enabled: true })).rejects.toThrow(/Only a coordinator/);
		expect((await readWakeFile(ID)).kind).toBe("missing");
		await expect(taskWatchWakeHandlers["taskWatch.notify.set"]({ taskId: ID, enabled: false })).resolves.toMatchObject({ enabled: false });
	});

	it("says plainly when the engine is not running and when the parent cannot be told", () => {
		const text = formatNotifyStatus({
			seq: 2916, enabled: true, since: "2026-12-21T12:00:00.000Z", running: false, parent: "hibernated",
			lastDeliveryAt: null, delivered: 0, blocked: null, pending: 0, nextDueAt: null, lastError: null,
		});
		expect(text).toContain("hibernated, notices wait (nothing wakes it)");
		expect(text).toContain("The wake engine is not running in this app yet");
	});
});
