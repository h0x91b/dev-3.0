import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, rmSync } from "node:fs";

const home = vi.hoisted(() => require("node:fs").mkdtempSync(`${require("node:os").tmpdir()}/dev3-wake-live-`) as string);
vi.mock("../paths", () => ({ DEV3_HOME: home, OPS_DIR: `${home}/ops`, SANDBOX_DIR: `${home}/sandbox` }));
vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
const board = vi.hoisted(() => ({ project: null as unknown, task: null as unknown }));
vi.mock("../data", () => ({
	getProject: vi.fn(async () => board.project),
	getTask: vi.fn(async () => board.task),
	onBoardChanged: vi.fn(() => () => {}),
}));
const send = vi.hoisted(() => ({ calls: 0 }));
vi.mock("../scheduled-message-scheduler", () => ({
	sendMessageImmediately: vi.fn(async () => {
		send.calls++;
		return { status: "delivered", messageId: "m-1" };
	}),
}));

import type { Project, Task } from "../../shared/types";
import { harnessConversationKey } from "../../shared/harness-chats";
import { harnessTaskDataDir } from "../../shared/project-storage";
import { appendLedger, type LedgerRecord } from "../harness/ledger";
import { acquireRunLock, markDev3HostThread } from "../harness/lock";
import { forgetTaskExitState } from "../extra-agent-exit-state";
import { deliverWake, wakeParentLiveState, wakeReleaseRefusal } from "../task-watch-wake-live";
import { setWakeOptIn, taskWatchDir } from "../task-watch-wake-store";

const PROJECT_ID = "a1c9fe4e-8389-4214-9018-4a2580c261f0";
const ID = "9c9f7117-2222-4000-8000-000000000004";
const project = { id: PROJECT_ID, path: `${home}/repo` } as unknown as Project;
const ref = { parentTaskId: ID, projectId: PROJECT_ID };
const dev3Task = (overrides: Partial<Task> = {}) => ({ id: ID, seq: 2916, status: "in-progress", taskType: "coordinator", agentId: "builtin-dev3", ...overrides }) as unknown as Task;
const chatDir = () => harnessTaskDataDir(home, project, harnessConversationKey(ID, null));
const at = "2026-12-21T12:00:00.000Z";
const start = (runId: string, extra: object = {}): LedgerRecord => ({ type: "run-start", runId, at, pid: process.pid, instance: "x", ...extra }) as LedgerRecord;
const end = (runId: string, extra: object = {}): LedgerRecord => ({ type: "run-end", runId, at, outcome: "settled", piVersion: "0", ...extra }) as LedgerRecord;
const parked = { calls: [], head: null, worktree: "/w" };

beforeEach(() => {
	rmSync(`${home}/data`, { recursive: true, force: true });
	rmSync(taskWatchDir(), { recursive: true, force: true });
	mkdirSync(chatDir(), { recursive: true });
	forgetTaskExitState(ID);
	board.project = project;
	board.task = dev3Task();
	send.calls = 0;
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

describe("a dev3 conversation takes a wake while its turn runs, read from its real ledger and run lock", () => {
	it("is told during a run, and not while an approval waits with none", async () => {
		markDev3HostThread();
		appendLedger(chatDir(), start("r1"));
		appendLedger(chatDir(), end("r1", { parked }));
		expect(await wakeParentLiveState(project, dev3Task())).toBe("waiting-on-user");
		const taken = acquireRunLock(chatDir(), "r2");
		expect(taken.ok).toBe(true);
		try {
			expect(await wakeParentLiveState(project, dev3Task())).toBe("receivable");
		} finally {
			if (taken.ok) taken.lock.release();
		}
		expect(await wakeParentLiveState(project, dev3Task())).toBe("waiting-on-user");
	});
});

describe("nothing is queued for later, so an opt-out while the parent waits starts no paid turn", () => {
	const attempt = { wakeId: "w1", onDropped: vi.fn() };

	it("hands nothing over while an approval waits, and nothing after the user turns notices off", async () => {
		await setWakeOptIn(ID, PROJECT_ID, true, new Date(at));
		appendLedger(chatDir(), start("r1"));
		appendLedger(chatDir(), end("r1", { parked }));
		await expect(deliverWake(ref, "wake", "subject", attempt)).rejects.toThrow(/waiting-on-user/);

		await setWakeOptIn(ID, PROJECT_ID, false, new Date(at));
		appendLedger(chatDir(), start("r2"));
		appendLedger(chatDir(), end("r2"));
		await expect(deliverWake(ref, "wake", "subject", attempt)).rejects.toThrow(/turned off/);
		expect(await wakeReleaseRefusal(ref)).toMatch(/turned off/);
		expect(send.calls).toBe(0);
	});
});
