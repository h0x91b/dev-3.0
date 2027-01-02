import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "../../shared/types";

vi.mock("electrobun/bun", () => ({ Utils: {}, PATHS: {}, Updater: {}, BrowserWindow: class {}, default: {} }));
vi.mock("../data", () => ({ getProject: vi.fn(), getTask: vi.fn() }));
vi.mock("../extensions", async (original) => {
	const extension = (id: string, status: string) => ({ id, status, manifest: { id, name: id, contributes: { boardViews: [], harnessMarkdownBlocks: [{ id: "choices" }] } } });
	return { ...(await original<typeof import("../extensions")>()), getExtensionsOverview: async () => ({ enabled: true, extensions: [extension("pick-one", "active"), extension("switched-off", "disabled")] }) };
});
vi.mock("../rpc-handlers/shared", () => ({ getPushMessage: () => null }));
vi.mock("../lifecycle/service", () => ({ dispatchLifecycleEvent: vi.fn(async () => ({})) }));

import * as data from "../data";
import { setOwnHarnessEnabled } from "../harness-visibility";
import { harnessTaskDataDir } from "../../shared/project-storage";
import { INBOX_DIR } from "../harness/inbox";
import { DEV3_MODE_ASK_CHANGES } from "../../shared/dev3-agent";
import { harnessConversationKey } from "../../shared/harness-chats";
import { appendLedger, harnessSessionId, readLedger } from "../harness/ledger";
import { _setHarnessConversationDeps, enqueueHarnessPrompt, harnessConversationHandlers, reopenHarnessTask, stopHarnessTaskTurn, wakeHarnessTask } from "../rpc-handlers/harness-conversation";
import type { HarnessAccountWorker } from "../harness/account-worker";
import type { HarnessTurnRequest } from "../harness/protocol";
import { markDev3HostThread } from "../harness/lock";

markDev3HostThread();

const project = { id: "p1", path: "/projects/app" };
const harness = (over: Partial<Task> = {}) =>
	({ id: "t1", projectId: "p1", agentId: "builtin-dev3", accountId: "a1", status: "in-progress", worktreePath: "/wt/t1", ...over }) as Task;
let dev3Home: string;

// Sending loads the subagent routing without waiting for it: a file that ends first tears that import down half way.
afterAll(() => vi.dynamicImportSettled());

beforeEach(() => {
	dev3Home = mkdtempSync(join(tmpdir(), "harness-inbox-rpc-"));
	// Nothing drains here: only what gets queued is under test.
	_setHarnessConversationDeps({ dev3Home, liveTask: async () => null, push: () => {}, harnessAccounts: async () => ({ accounts: [], activeId: null }) });
	vi.mocked(data.getProject).mockResolvedValue(project as never);
	setOwnHarnessEnabled(true);
});

afterEach(() => setOwnHarnessEnabled(false));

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
});

describe("a button an extension drew", () => {
	const press = (text: string, over: object = {}) => harnessConversationHandlers.sendHarnessButtonReply({ projectId: "p1", taskId: "t1", itemId: "pick-one:choices", text, ...over });
	const queued = () => {
		try {
			return readdirSync(join(harnessTaskDataDir(dev3Home, project, "t1"), INBOX_DIR)).length;
		} catch {
			return 0;
		}
	};

	it("sends a double press once, stops a flood, and names only a running extension's own item", async () => {
		vi.mocked(data.getTask).mockResolvedValue(harness() as never);
		await expect(Promise.all([press("one"), press("one")])).resolves.toEqual([{ sent: true }, { sent: true }]);
		expect(queued()).toBe(1);
		await expect(press("one", { itemId: "pick-one:undeclared" })).resolves.toEqual({ sent: false, reason: "failed" });
		await expect(press("one", { itemId: "switched-off:choices" })).resolves.toEqual({ sent: false, reason: "failed" });
		await expect(press("x".repeat(4_001))).resolves.toEqual({ sent: false, reason: "bad-text" });
		for (let n = 2; n <= 10; n++) await expect(press(`pick ${n}`)).resolves.toEqual({ sent: true });
		await expect(press("pick 11")).resolves.toEqual({ sent: false, reason: "too-many" });
		expect(queued()).toBe(10);
	});

	it.each([[{ foreignCode: true }, "foreign-code"], [{ hibernated: true }, "asleep"], [{ status: "completed" }, "closed"]] as const)("reaches no agent of a task that is %j", async (over, reason) => {
		vi.mocked(data.getTask).mockResolvedValue(harness(over as Partial<Task>) as never);
		await expect(press("one")).resolves.toEqual({ sent: false, reason });
		expect(queued()).toBe(0);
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
			harnessAccounts: async () => ({ accounts: [{ id: "a1", label: "A", signedIn: true }], activeId: "a1" }),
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
			harnessAccounts: async () => ({ accounts: [{ id: "a1", label: "A", signedIn: true }], activeId: "a1" }),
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
