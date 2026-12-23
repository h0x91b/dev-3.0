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
import { rememberTurn, exitKey, forgetTaskExitState } from "../extra-agent-exit-state";
import { deliverWake, harnessWakeState, wakeParentLiveState, wakeReleaseRefusal } from "../task-watch-wake-live";
import { setWakeOptIn, taskWatchDir } from "../task-watch-wake-store";

const PROJECT_ID = "a1c9fe4e-8389-4214-9018-4a2580c261f0";
const ID = "9c9f7117-2222-4000-8000-000000000004";
const project = { id: PROJECT_ID, path: `${home}/repo` } as unknown as Project;
const ref = { parentTaskId: ID, projectId: PROJECT_ID };
const dev3Task = (overrides: Partial<Task> = {}) => ({ id: ID, seq: 2916, status: "in-progress", taskType: "coordinator", agentId: "builtin-dev3", ...overrides }) as unknown as Task;
const terminalTask = () => dev3Task({ agentId: "claude", sessionState: { panes: [{ paneId: "%1", main: true }] } } as unknown as Partial<Task>);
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

describe("a dev3 conversation takes a wake only while idle, read from its real ledger and run lock", () => {
	it("is idle with an empty ledger and after a settled turn", () => {
		expect(harnessWakeState(project, dev3Task())).toBe("idle");
		appendLedger(chatDir(), start("r1"));
		appendLedger(chatDir(), end("r1"));
		expect(wakeParentLiveState(project, dev3Task())).toBe("receivable");
	});

	it("takes a wake beside the agent's open question, which holds nothing back", () => {
		appendLedger(chatDir(), start("r1"));
		appendLedger(chatDir(), { type: "question-asked", at, id: "q-1", toolCallId: "t1", question: "Ship it?", options: ["yes", "no"] });
		appendLedger(chatDir(), end("r1"));
		expect(harnessWakeState(project, { ...dev3Task(), status: "user-questions" })).toBe("idle");
		expect(wakeParentLiveState(project, { ...dev3Task(), status: "user-questions" })).toBe("receivable");
	});

	it("waits while a parked approval or a stopped queue waits", () => {
		const cases: Array<[string, LedgerRecord[]]> = [
			["approval", [start("r1"), end("r1", { parked })]],
			["stopped by the user", [start("r1"), end("r1", { outcome: "interrupted", stoppedBy: "user" })]],
		];
		for (const [name, records] of cases) {
			rmSync(chatDir(), { recursive: true, force: true });
			mkdirSync(chatDir(), { recursive: true });
			for (const record of records) appendLedger(chatDir(), record);
			expect(wakeParentLiveState(project, dev3Task()), name).toBe("waiting-on-user");
		}
	});

	it("is busy while a live dev3 holds the run lock, and never interrupts that turn", () => {
		markDev3HostThread();
		const taken = acquireRunLock(chatDir(), "r2");
		expect(taken.ok).toBe(true);
		try {
			expect(wakeParentLiveState(project, dev3Task())).toBe("busy");
		} finally {
			if (taken.ok) taken.lock.release();
		}
		expect(wakeParentLiveState(project, dev3Task())).toBe("receivable");
	});
});

describe("a terminal coordinator in the middle of a turn is busy", () => {
	it("follows the main pane's last turn hook", () => {
		expect(wakeParentLiveState(project, terminalTask())).toBe("receivable");
		rememberTurn(exitKey(ID, "%1"), "UserPromptSubmit");
		expect(wakeParentLiveState(project, terminalTask())).toBe("busy");
		rememberTurn(exitKey(ID, "%1"), "Stop");
		expect(wakeParentLiveState(project, terminalTask())).toBe("receivable");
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

	it("hands it over once the conversation is idle and still opted in", async () => {
		await setWakeOptIn(ID, PROJECT_ID, true, new Date(at));
		await expect(deliverWake(ref, "wake", "subject", attempt)).resolves.toMatchObject({ status: "delivered", durable: true });
		expect(send.calls).toBe(1);
	});
});
