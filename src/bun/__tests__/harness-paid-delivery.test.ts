import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Task } from "../../shared/types";

vi.mock("electrobun/bun", () => ({ Utils: {}, PATHS: {}, Updater: {}, BrowserWindow: class {}, default: {} }));
vi.mock("../data", () => ({ getProject: vi.fn(), getTask: vi.fn(), updateTask: vi.fn(), updateTaskWith: vi.fn(), loadProjects: vi.fn(async () => []), loadVirtualProjects: vi.fn(async () => []), loadTasks: vi.fn(async () => []) }));
vi.mock("../rpc-handlers", () => ({ getPushMessage: () => null, pushCliToast: vi.fn(), pushCliAttention: vi.fn(), pushAgentMessage: vi.fn() }));
vi.mock("../rpc-handlers/shared", () => ({ getPushMessage: () => null, pushCliToast: vi.fn() }));
vi.mock("../lifecycle/service", () => ({ dispatchLifecycleEvent: vi.fn(async () => ({})) }));
vi.mock("../cli-socket/task-resolution", () => ({ resolveTaskAcrossProjects: vi.fn(async () => null) }));

import { harnessTaskDataDir } from "../../shared/project-storage";
import * as data from "../data";
import type { HarnessAccountWorker } from "../harness/account-worker";
import { INBOX_DIR, INBOX_LOG_FILE } from "../harness/inbox";
import { markDev3HostThread } from "../harness/lock";
import type { HarnessTurnRequest } from "../harness/protocol";
import { setOwnHarnessEnabled } from "../harness-visibility";
import { _setHarnessConversationDeps } from "../rpc-handlers/harness-conversation";
import { fireScheduledMessage, sendMessageImmediately } from "../scheduled-message-scheduler";

markDev3HostThread();

const project = { id: "p1", path: "/projects/app" } as Project;
const task = {
	id: "t1", projectId: "p1", agentId: "builtin-dev3", status: "in-progress", worktreePath: "/wt/t1", accountId: "a1", accountLabel: "Work",
	configId: "dev3-never-ask|model=anthropic/opus", harnessPayment: { accountId: "a1", provider: "anthropic", kind: "subscription", at: "2026-12-01T00:00:00.000Z" },
} as Task;
const turnStatus = vi.fn(async () => {});
const runTurn = vi.fn(async ({ runId }: HarnessTurnRequest) => ({ runId, outcome: "settled", piVersion: "1.7.0" }));
let dev3Home: string;

function signedIn(type: "oauth" | "api_key"): void {
	_setHarnessConversationDeps({
		dev3Home,
		harnessAccounts: async () => ({ accounts: [{ id: "a1", label: "Work", signedIn: true, signIns: [{ provider: "anthropic", type }] }], activeId: "a1" }),
		account: async (id) => ({ id, agentDir: "/accounts/a1" }),
		worker: () => ({ piVersion: "1.7.0", runTurn, listModels: async () => [{ provider: "anthropic", id: "opus", name: "Opus" }] }) as unknown as HarnessAccountWorker,
		defaultModel: () => null, contextLimits: () => null, signIns: () => [], agentExtensions: async () => [], mcpServers: undefined, turnContext: async () => ({}),
		bundledPiVersion: () => null, push: () => {}, turnStatus, reconcile: async () => {}, liveTask: async () => task,
	});
}

afterAll(() => vi.dynamicImportSettled());
beforeEach(() => {
	vi.clearAllMocks();
	dev3Home = mkdtempSync(join(tmpdir(), "harness-paid-delivery-"));
	vi.mocked(data.getProject).mockResolvedValue(project as never);
	vi.mocked(data.getTask).mockResolvedValue(task as never);
	setOwnHarnessEnabled(true);
});
afterEach(() => setOwnHarnessEnabled(false));

/** Nobody looks at the chat when these arrive, so an unasked key would go unnoticed. */
describe.each([
	["another task's agent", () => sendMessageImmediately(task, "go on", null, { projectId: "p1", taskId: "t2", seq: 2, title: "Peer" } as never, { fromCli: true })],
	["the schedule", () => fireScheduledMessage(project, task, { id: "m1", text: "go on", at: "2026-12-01T00:00:00.000Z", target: { kind: "agent" } }, { late: false })],
])("a message from %s to a chat chosen on a subscription", (_from, deliver) => {
	it("runs a turn on the subscription, and on a key that replaced it waits in the queue with nothing sent", async () => {
		signedIn("api_key");
		await deliver();
		await vi.waitFor(() => expect(turnStatus).toHaveBeenCalledWith(expect.anything(), { kind: "payment" }));
		expect(runTurn).not.toHaveBeenCalled();
		expect(readdirSync(join(harnessTaskDataDir(dev3Home, project, "t1"), INBOX_DIR))).toHaveLength(1);

		signedIn("oauth");
		await deliver();
		await vi.waitFor(() => expect(runTurn).toHaveBeenCalled());
		expect(runTurn.mock.calls[0][0]).toMatchObject({ prompt: expect.stringContaining("go on"), keepSubscription: true });
	});
});

it("records only a message the user sent as the user's own words, never one without a sender", async () => {
	signedIn("api_key");
	await sendMessageImmediately(task, "rebase finished", null, null);
	await sendMessageImmediately(task, "look at the shard", null, null, { origin: "user" });
	const log = readFileSync(join(harnessTaskDataDir(dev3Home, project, "t1"), INBOX_LOG_FILE), "utf8").trim().split("\n").map((line) => JSON.parse(line) as { human?: true });
	expect(log.map(({ human }) => human ?? false)).toEqual([false, true]);
});
