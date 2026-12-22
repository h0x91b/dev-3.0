import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Task, TaskStatus } from "../../shared/types";

vi.mock("electrobun/bun", () => ({ Utils: {}, PATHS: {}, Updater: {}, BrowserWindow: class {}, default: {} }));
vi.mock("../data", () => ({ getProject: vi.fn(), getTask: vi.fn() }));
vi.mock("../rpc-handlers/shared", () => ({ getPushMessage: () => null }));
vi.mock("../lifecycle/service", () => ({ dispatchLifecycleEvent: vi.fn(async () => ({})) }));

import * as data from "../data";
import { dispatchLifecycleEvent } from "../lifecycle/service";
import { setOwnHarnessEnabled } from "../harness-visibility";
import { harnessTaskDataDir } from "../../shared/project-storage";
import { INBOX_DIR } from "../harness/inbox";
import { DEV3_MODE_ASK_CHANGES } from "../../shared/dev3-agent";
import { harnessConversationKey } from "../../shared/harness-chats";
import { appendLedger, harnessSessionId, readLedger } from "../harness/ledger";
import {
	_setHarnessConversationDeps,
	dev3LaunchModels,
	enqueueHarnessPrompt,
	harnessConversationHandlers,
	harnessTaskTakesMessages,
	HARNESS_TASK_HIBERNATED_ERROR,
	reopenHarnessTask,
	stopHarnessTaskTurn,
	wakeHarnessTask,
} from "../rpc-handlers/harness-conversation";
import type { HarnessAccountWorker } from "../harness/account-worker";
import type { HarnessTurnRequest } from "../harness/protocol";
import { markDev3HostThread } from "../harness/lock";

markDev3HostThread();

const project = { id: "p1", path: "/projects/app" };
const harness = (over: Partial<Task> = {}) =>
	({ id: "t1", projectId: "p1", agentId: "builtin-dev3", status: "in-progress", worktreePath: "/wt/t1", ...over }) as Task;
let dev3Home: string;

beforeEach(() => {
	dev3Home = mkdtempSync(join(tmpdir(), "harness-inbox-rpc-"));
	// Nothing drains here: only what gets queued is under test.
	_setHarnessConversationDeps({ dev3Home, liveTask: async () => null, push: () => {}, harnessAccounts: async () => ({ accounts: [], activeId: null }) });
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
		expect(harnessTaskTakesMessages(harness({ agentId: null }))).toBe(false);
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
		vi.mocked(data.getTask).mockResolvedValue(harness({ status: "completed", hibernated: true }) as never);
		await expect(enqueueHarnessPrompt(harness(), "finished and asleep")).rejects.toThrow(/completed takes no messages/);
		expect(inbox()).toEqual([]);
		vi.mocked(data.getTask).mockResolvedValue(harness() as never);
		await enqueueHarnessPrompt(harness(), "at work");
		expect(inbox()).toHaveLength(1);
	});
});

describe("a hibernated dev3 task is parked, not gone", () => {
	it("files what is sent to it, even after its teardown stopped the turn, and starts no turn", async () => {
		const liveTask = vi.fn(async () => harness());
		_setHarnessConversationDeps({ dev3Home, liveTask, push: () => {}, harnessAccounts: async () => ({ accounts: [], activeId: null }) });
		vi.mocked(data.getTask).mockResolvedValue(harness({ hibernated: true }) as never);
		await stopHarnessTaskTurn("t1");
		await expect(enqueueHarnessPrompt(harness(), "while parked")).resolves.toMatchObject({ id: expect.any(String) });
		expect(readdirSync(join(harnessTaskDataDir(dev3Home, project, "t1"), INBOX_DIR))).toHaveLength(1);
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(liveTask).not.toHaveBeenCalled();
		reopenHarnessTask("t1");
	});

	it("refuses the user's own message, answer and decision until it is woken", async () => {
		vi.mocked(data.getTask).mockResolvedValue(harness({ hibernated: true }) as never);
		await expect(harnessConversationHandlers.sendHarnessMessage({ projectId: "p1", taskId: "t1", text: "hi" })).rejects.toThrow(HARNESS_TASK_HIBERNATED_ERROR);
		await expect(harnessConversationHandlers.answerHarnessQuestion({ projectId: "p1", taskId: "t1", questionId: "q-1", option: 0 })).rejects.toThrow(HARNESS_TASK_HIBERNATED_ERROR);
		await expect(harnessConversationHandlers.decideHarnessApproval({ projectId: "p1", taskId: "t1", parkedAt: "x", argsHashes: ["h"], run: true })).rejects.toThrow(HARNESS_TASK_HIBERNATED_ERROR);
	});

	it("wakes through the lifecycle, which lifts the hold, and leaves an awake task alone", async () => {
		const worktree = mkdtempSync(join(tmpdir(), "harness-wake-wt-"));
		writeFileSync(join(worktree, ".git"), "gitdir: elsewhere\n");
		vi.mocked(data.getTask).mockResolvedValue(harness({ hibernated: true, worktreePath: worktree }) as never);
		await harnessConversationHandlers.wakeDev3Task({ projectId: "p1", taskId: "t1" });
		expect(dispatchLifecycleEvent).toHaveBeenCalledWith("p1", "t1", { type: "wakeRequested" }, expect.anything());
		vi.mocked(dispatchLifecycleEvent).mockClear();
		// Awake already: nothing to wake, so not even a gone worktree is an error.
		vi.mocked(data.getTask).mockResolvedValue(harness({ worktreePath: join(worktree, "gone") }) as never);
		await harnessConversationHandlers.wakeDev3Task({ projectId: "p1", taskId: "t1" });
		expect(dispatchLifecycleEvent).not.toHaveBeenCalled();
	});
});

describe("retrying only the requested harness run", () => {
	const ids = { projectId: "p1", taskId: "t1", runId: "follow" };

	it.each([false, true])("continues the addressed entry once, including after promotion (added tab %s)", async (added) => {
		const account = { accountId: "a1", accountLabel: "A" };
		const owner = harness(added ? {
			agentId: "builtin-claude", primaryChatId: "b",
			harnessChats: ["a", "b"].map((id) => ({ id, ...account, configId: DEV3_MODE_ASK_CHANGES })),
		} : account);
		const target = { ...ids, taskId: harnessConversationKey(ids.taskId, added ? "a" : undefined) };
		vi.mocked(data.getTask).mockResolvedValue(owner as never);
		const dir = harnessTaskDataDir(dev3Home, project, target.taskId);
		mkdirSync(dir, { recursive: true });
		const at = "2026-12-21T12:17:21.063Z";
		appendLedger(dir, { type: "run-start", runId: ids.runId, at, pid: 2147483640, instance: "old" });
		writeFileSync(join(dir, "fixture_" + harnessSessionId(target.taskId) + ".jsonl"), JSON.stringify({ type: "message", id: "entry", parentId: null, timestamp: at, message: { role: "user", content: "again" } }) + "\n");
		const runTurn = vi.fn(async ({ runId }: HarnessTurnRequest) => ({ runId, outcome: "settled", piVersion: "1.7.0" }));
		_setHarnessConversationDeps({
			dev3Home,
			harnessAccounts: async () => ({ accounts: [{ id: "a1", label: "A", email: null, signedIn: true }], activeId: "a1" }),
			account: async (id) => ({ id, agentDir: "/accounts/a1" }),
			defaultModel: () => null, contextLimits: () => null, signIns: () => [], agentExtensions: async () => [], turnContext: async () => ({}),
			worker: () => ({ piVersion: "1.7.0", runTurn } as unknown as HarnessAccountWorker),
			bundledPiVersion: () => null, push: () => {}, turnStatus: async () => {}, reconcile: async () => {},
		});
		if (added) {
			const primary = { ...ids, taskId: harnessConversationKey(ids.taskId, "b") };
			await expect(harnessConversationHandlers.retryHarnessTurn(primary)).resolves.toEqual({ retried: false });
			expect(runTurn).not.toHaveBeenCalled();
		}
		await expect(harnessConversationHandlers.retryHarnessTurn(target)).resolves.toEqual({ retried: true });
		await expect(harnessConversationHandlers.retryHarnessTurn(target)).resolves.toEqual({ retried: false });
		expect(runTurn).toHaveBeenCalledTimes(1);
		expect(runTurn.mock.calls[0][0]).toMatchObject({ taskId: target.taskId, sessionDir: dir, sessionId: harnessSessionId(target.taskId), resumeEntryId: "entry", prompt: "" });
		await vi.waitFor(() => expect(readLedger(dir).some((r) => r.type === "run-end" && r.outcome === "settled")).toBe(true));
	});

	it("rejects hibernated, missing and stale runs without starting a worker", async () => {
		for (const over of [{ hibernated: true }, { status: "completed" as const }, {}]) {
			vi.mocked(data.getTask).mockResolvedValue(harness(over) as never);
			await expect(harnessConversationHandlers.retryHarnessTurn(ids)).resolves.toEqual({ retried: false });
		}
		await expect(harnessConversationHandlers.retryHarnessTurn({ ...ids, runId: "" })).resolves.toEqual({ retried: false });
		await expect(harnessConversationHandlers.abortHarnessTurn(ids)).resolves.toEqual({ aborted: false });
	});
});

describe("restarting a dev3 task from the menu", () => {
	it("starts a fresh conversation from the brief only for an awake task at work with its worktree", async () => {
		const worktree = mkdtempSync(join(tmpdir(), "harness-restart-wt-"));
		writeFileSync(join(worktree, ".git"), "gitdir: elsewhere\n");
		const restart = () => harnessConversationHandlers.restartDev3Task({ projectId: "p1", taskId: "t1" });
		const ledger = () => readLedger(harnessTaskDataDir(dev3Home, project, "t1"));
		vi.mocked(data.getTask).mockResolvedValue(harness({ hibernated: true, worktreePath: worktree }) as never);
		await expect(restart()).rejects.toThrow(HARNESS_TASK_HIBERNATED_ERROR);
		vi.mocked(data.getTask).mockResolvedValue(harness({ status: "todo", worktreePath: worktree }) as never);
		await expect(restart()).rejects.toThrow(/todo cannot be restarted/);
		vi.mocked(data.getTask).mockResolvedValue(harness({ worktreePath: join(worktree, "gone") }) as never);
		await expect(restart()).rejects.toThrow();
		expect(ledger()).toEqual([]);
		vi.mocked(data.getTask).mockResolvedValue(harness({ worktreePath: worktree, description: "the brief" }) as never);
		await restart();
		expect(ledger()).toMatchObject([{ type: "new-conversation", generation: 1 }]);
		expect(readdirSync(join(harnessTaskDataDir(dev3Home, project, "t1"), INBOX_DIR))).toHaveLength(1);
	});

	it("restarts a scratch task empty, as it launched: its placeholder is no prompt (review 2585 W2)", async () => {
		const worktree = mkdtempSync(join(tmpdir(), "harness-restart-wt-"));
		writeFileSync(join(worktree, ".git"), "gitdir: elsewhere\n");
		vi.mocked(data.getTask).mockResolvedValue(harness({ worktreePath: worktree, description: "Scratch — 14:32" }) as never);
		await harnessConversationHandlers.restartDev3Task({ projectId: "p1", taskId: "t1" });
		expect(readLedger(harnessTaskDataDir(dev3Home, project, "t1"))).toMatchObject([{ type: "new-conversation" }]);
		const inbox = join(harnessTaskDataDir(dev3Home, project, "t1"), INBOX_DIR);
		expect(existsSync(inbox) ? readdirSync(inbox) : []).toEqual([]);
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

describe("waking a harness task (review 2575 W2)", () => {
	it("takes messages again and sends what its teardown left queued", async () => {
		const prompts: string[] = [];
		const worker = {
			piVersion: "1.7.0",
			abort: () => true,
			runTurn: async (request: HarnessTurnRequest) => {
				prompts.push(request.prompt);
				return { runId: request.runId, outcome: "settled", piVersion: "1.7.0" };
			},
		} as unknown as HarnessAccountWorker;
		let awake = false;
		_setHarnessConversationDeps({
			dev3Home,
			push: () => {},
			harnessAccounts: async () => ({ accounts: [{ id: "a1", label: "A", email: null, signedIn: true }], activeId: "a1" }),
			account: async (id) => ({ id, agentDir: "/accounts/a1" }),
			worker: () => worker,
			agentExtensions: async () => [],
			mcpServers: undefined,
			turnContext: async () => ({}),
			bundledPiVersion: () => null,
			turnStatus: async () => {},
			reconcile: async () => {},
			liveTask: async () => (awake ? harness() : null),
			saveAccount: async () => {},
		});
		vi.mocked(data.getTask).mockResolvedValue(harness() as never);
		await enqueueHarnessPrompt(harness(), "queued while it slept");
		await stopHarnessTaskTurn("t1");
		await expect(enqueueHarnessPrompt(harness(), "while asleep")).rejects.toThrow(/being stopped/);
		awake = true;
		wakeHarnessTask({ projectId: "p1", taskId: "t1" });
		await vi.waitFor(() => expect(prompts).toEqual(["queued while it slept"]));
		await expect(enqueueHarnessPrompt(harness(), "after the wake")).resolves.toMatchObject({ id: expect.any(String) });
	});
});

describe("the Launch dialog's dev3 Model column", () => {
	const models = [
		{ provider: "openai-codex", id: "gpt-6.1-sol", name: "GPT-6.1 Sol" },
		{ provider: "anthropic", id: "claude-opus-5-5", name: "Opus 5.5", thinkingLevels: ["off", "low", "high"] },
		{ provider: "openrouter", id: "meta/llama-5", name: "Llama 5" },
	];
	const listedFor: string[] = [];
	function setDeps(over: Parameters<typeof _setHarnessConversationDeps>[0] = {}) {
		listedFor.length = 0;
		_setHarnessConversationDeps({
			dev3Home,
			harnessAccounts: async () => ({ accounts: [{ id: "a0", label: "Off", email: null, signedIn: false }, { id: "a1", label: "A", email: null, signedIn: true }], activeId: null }),
			account: async (id) => ({ id, agentDir: `/accounts/${id}` }),
			worker: (account) => ({ models: async () => { listedFor.push(account.id); return models; } }) as unknown as HarnessAccountWorker,
			defaultModel: () => ({ provider: "anthropic", id: "claude-opus-5-5" }),
			...over,
		});
	}

	it("lists the picked account's models as provider/id selectors, its startup model first", async () => {
		setDeps();
		const result = await dev3LaunchModels("a9");
		expect(listedFor).toEqual(["a9"]);
		expect(result.status).toBe("resolved");
		const selectors = result.status === "resolved" ? result.models.map((model) => model.selector) : [];
		expect(selectors[0]).toBe("anthropic/claude-opus-5-5");
		expect(selectors).toContain("openrouter/meta/llama-5");
		// The Launch dialog's Effort row offers what a reasoning model takes.
		const listed = result.status === "resolved" ? result.models : [];
		expect(listed.find((model) => model.id === "claude-opus-5-5")?.thinkingLevels).toEqual(["off", "low", "high"]);
		expect(listed.find((model) => model.id === "meta/llama-5")).not.toHaveProperty("thinkingLevels");
	});

	it("reads the registry default with no account picked, else the first one signed in", async () => {
		setDeps({ harnessAccounts: async () => ({ accounts: [{ id: "a1", label: "A", email: null, signedIn: true }, { id: "a2", label: "B", email: null, signedIn: true }], activeId: "a2" }) });
		await dev3LaunchModels(undefined);
		expect(listedFor).toEqual(["a2"]);
		setDeps();
		await dev3LaunchModels(null);
		expect(listedFor).toEqual(["a1"]);
	});

	it("is unknown, never an empty list, when the worker fails or Own harness is off; empty with no account at all", async () => {
		setDeps({ worker: () => ({ models: async () => { throw new Error("worker died"); } }) as unknown as HarnessAccountWorker });
		expect(await dev3LaunchModels("a1")).toEqual({ status: "unknown" });
		setDeps({ harnessAccounts: async () => ({ accounts: [], activeId: null }) });
		expect(await dev3LaunchModels(undefined)).toEqual({ status: "resolved", models: [] });
		setOwnHarnessEnabled(false);
		setDeps();
		expect(await dev3LaunchModels("a1")).toEqual({ status: "unknown" });
		expect(listedFor).toEqual([]);
	});
});
