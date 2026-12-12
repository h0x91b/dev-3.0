import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Task, TaskStatus } from "../../shared/types";

vi.mock("electrobun/bun", () => ({ Utils: {}, PATHS: {}, Updater: {}, BrowserWindow: class {}, default: {} }));
vi.mock("../data", () => ({ getProject: vi.fn(), getTask: vi.fn() }));
vi.mock("../rpc-handlers/shared", () => ({ getPushMessage: () => null }));

import * as data from "../data";
import { setOwnHarnessEnabled } from "../harness-visibility";
import { harnessTaskDataDir } from "../../shared/project-storage";
import { INBOX_DIR } from "../harness/inbox";
import {
	_setHarnessConversationDeps,
	enqueueHarnessPrompt,
	harnessConversationHandlers,
	harnessTaskTakesMessages,
	reopenHarnessTask,
	stopHarnessTaskTurn,
} from "../rpc-handlers/harness-conversation";

const project = { id: "p1", path: "/projects/app" };
const harness = (over: Partial<Task> = {}) =>
	({ id: "t1", projectId: "p1", agentHost: "harness", status: "in-progress", worktreePath: "/wt/t1", ...over }) as Task;
let dev3Home: string;

beforeEach(() => {
	dev3Home = mkdtempSync(join(tmpdir(), "harness-inbox-rpc-"));
	// Nothing drains here: only what gets queued is under test.
	_setHarnessConversationDeps({ dev3Home, liveTask: async () => null, push: () => {}, piAccounts: async () => ({ accounts: [], activeId: null }) });
	vi.mocked(data.getProject).mockResolvedValue(project as never);
	setOwnHarnessEnabled(true);
});

afterEach(() => setOwnHarnessEnabled(false));

describe("which harness tasks take a queued message (review 2574 W2)", () => {
	it("takes one only while the task works: not To Do or finished, hibernated, or being torn down", () => {
		const active: TaskStatus[] = ["in-progress", "user-questions", "review-by-ai", "review-by-user", "review-by-colleague"];
		for (const status of active) expect(harnessTaskTakesMessages(harness({ status }))).toBe(true);
		for (const status of ["todo", "completed", "cancelled"] as TaskStatus[]) expect(harnessTaskTakesMessages(harness({ status }))).toBe(false);
		expect(harnessTaskTakesMessages(harness({ hibernated: true }))).toBe(false);
		expect(harnessTaskTakesMessages(harness({ runtimeState: { runtime: "tearing-down", updatedAt: 1 } } as Partial<Task>))).toBe(false);
		expect(harnessTaskTakesMessages(harness({ agentHost: undefined }))).toBe(false);
	});

	it("refuses to queue for a task that takes none, and queues for one at work", async () => {
		const inbox = () => {
			try {
				return readdirSync(join(harnessTaskDataDir(dev3Home, project, "t1"), INBOX_DIR));
			} catch {
				return [];
			}
		};
		vi.mocked(data.getTask).mockResolvedValue(harness({ status: "todo" }) as never);
		await expect(enqueueHarnessPrompt(harness(), "too early")).rejects.toThrow(/todo takes no messages/);
		vi.mocked(data.getTask).mockResolvedValue(harness({ hibernated: true }) as never);
		await expect(enqueueHarnessPrompt(harness(), "asleep")).rejects.toThrow(/hibernated/);
		expect(inbox()).toEqual([]);
		vi.mocked(data.getTask).mockResolvedValue(harness() as never);
		await enqueueHarnessPrompt(harness(), "at work");
		expect(inbox()).toHaveLength(1);
	});
});

describe("a harness task's queue across its teardown (review 2574 B1)", () => {
	it("takes nothing once its turn is stopped for teardown, until it is started again or the user writes to it", async () => {
		vi.mocked(data.getTask).mockResolvedValue(harness() as never);
		await stopHarnessTaskTurn("t1");
		await expect(enqueueHarnessPrompt(harness(), "during teardown")).rejects.toThrow(/being stopped/);
		reopenHarnessTask("t1");
		await expect(enqueueHarnessPrompt(harness(), "started again")).resolves.toMatchObject({ id: expect.any(String) });
		await stopHarnessTaskTurn("t1");
		// No account, so the send itself fails; the user's own message still lifts the hold.
		await expect(harnessConversationHandlers.sendHarnessMessage({ projectId: "p1", taskId: "t1", text: "hi" })).rejects.toThrow();
		await expect(enqueueHarnessPrompt(harness(), "after the user wrote")).resolves.toMatchObject({ id: expect.any(String) });
	});
});
