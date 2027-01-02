import { beforeEach, describe, expect, it, vi } from "vitest";
import { appendFileSync, mkdirSync, rmSync } from "node:fs";
import type { AutomationAgentChoice, AutomationDraft, Project, Task } from "../../shared/types";
import type { HarnessComposerAccount, HarnessModelOption } from "../../shared/harness-conversation";

const TEST_HOME = vi.hoisted(() => `${process.env.DEV3_TEST_ROOT}/automations-dev3`);
const world = vi.hoisted(() => ({
	on: true,
	settings: {} as Record<string, unknown>,
	accounts: [] as unknown[],
	activeId: null as string | null,
	models: [] as unknown[] | null,
	spentUntil: null as number | null,
	auto: null as unknown,
	tasks: [] as unknown[],
	asksWhoPays: false,
	push: null as unknown as ReturnType<typeof import("vitest").vi.fn>,
}));

vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("../paths", () => ({ DEV3_HOME: TEST_HOME, OPS_DIR: `${TEST_HOME}/ops` }));
vi.mock("../harness-visibility", () => ({ isOwnHarnessEnabled: () => world.on }));
vi.mock("../settings", () => ({ loadSettingsSync: () => world.settings }));
vi.mock("../harness/accounts", () => ({ harnessComposerAccounts: () => ({ accounts: world.accounts, activeId: world.activeId }) }));
vi.mock("../coordinator-dev3-readiness", () => ({ accountModels: async () => world.models }));
vi.mock("../subscription-usage", () => ({ harnessAccountSpentUntil: () => world.spentUntil }));
vi.mock("../harness/auto-account", () => ({
	previewHarnessAutoAccount: async () => world.auto,
	pickHarnessAutoAccount: async () => world.auto,
	releaseHarnessAutoReservation: vi.fn(),
}));
vi.mock("../data", () => ({ loadProjects: async () => [project], loadVirtualProjects: async () => [], loadTasks: async () => world.tasks }));
vi.mock("../rpc-handlers/shared", () => ({ getPushMessage: () => world.push }));
vi.mock("../rpc-handlers/shared-pure", () => ({ getPushMessage: () => world.push }));
vi.mock("../rpc-handlers/harness-conversation", () => ({ harnessPaymentAsked: async () => world.asksWhoPays }));
vi.mock("../rpc-handlers/task-lifecycle", () => ({ createAutomationTask: vi.fn() }));
vi.mock("../turn-attention", () => ({ raiseTurnAttention: vi.fn(async () => {}) }));

import { harnessTaskDataDir } from "../../shared/project-storage";
import { AutomationBlockedError, launchAutomation } from "../automation-launch";
import { addAutomation, loadAutomations, updateAutomation } from "../automations-data";
import { runAutomationsTick } from "../automations-scheduler";
import { LEDGER_FILE, type LedgerRecord } from "../harness/ledger";
import { createAutomationTask } from "../rpc-handlers/task-lifecycle";
import { raiseTurnAttention } from "../turn-attention";

const project = { id: "proj-1", name: "Synthetic", path: "/tmp/synthetic", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "2026-01-01T00:00:00Z" } as Project;
const MODEL = "dev3-ask-changes|model=anthropic/claude-opus-5-6";
const DEFAULT: AutomationAgentChoice = { agentId: null, configId: null, defaultAgent: "launch" };

const account = (id: string, type: "oauth" | "api_key" | null): HarnessComposerAccount =>
	({ id, label: id, email: null, signedIn: type !== null, signIns: type ? [{ provider: "anthropic", type }] : [] }) as HarnessComposerAccount;
const option = (id: string, isDefault = false) => ({ provider: "anthropic", id, name: id, isDefault }) as unknown as HarnessModelOption;
const pick = (accountId: string | null | undefined, extra: Partial<AutomationAgentChoice> = {}): AutomationAgentChoice =>
	({ agentId: "builtin-dev3", configId: MODEL, launch: { agentId: "builtin-dev3", configId: MODEL, accountId }, ...extra });

let nextTask = 0;
const task = (over: Partial<Task> = {}): Task =>
	({ id: `task-${++nextTask}`, seq: nextTask, projectId: project.id, title: "Run", status: "in-progress", agentId: "builtin-dev3", createdAt: new Date().toISOString(), ...over }) as Task;
function ledger(owner: Task, ...records: object[]): void {
	const dir = harnessTaskDataDir(TEST_HOME, project, owner.id);
	mkdirSync(dir, { recursive: true });
	for (const record of records as LedgerRecord[]) appendFileSync(`${dir}/${LEDGER_FILE}`, `${JSON.stringify(record)}\n`);
}
const at = () => new Date().toISOString();
const start = (runId: string) => ({ type: "run-start", runId, at: at(), pid: process.pid, instance: "test" });
const end = (runId: string, outcome: string, more: object = {}) => ({ type: "run-end", runId, at: at(), outcome, piVersion: "", steersUndelivered: [], ...more });
const asked = (runId: string, question: string) => ({ type: "question-asked", id: "q1", toolCallId: "q1", runId, question, options: [], at: at() });

const hourly = (choice: AutomationAgentChoice = DEFAULT): AutomationDraft => ({ name: "Report", prompt: "Write it", rrule: "FREQ=HOURLY;BYMINUTE=0", timezone: "UTC", ...choice });
const NINE = Date.parse("2026-12-24T09:00:00Z");
/** Moves the clock to `hour` o'clock and 10 seconds, and lets the scheduler look once. */
async function tickAt(hour: number): Promise<void> {
	vi.setSystemTime(Date.UTC(2026, 11, 24, hour, 0, 10));
	await runAutomationsTick();
}
const runs = async () => (await loadAutomations(project))[0].runs;

beforeEach(() => {
	rmSync(TEST_HOME, { recursive: true, force: true });
	mkdirSync(TEST_HOME, { recursive: true });
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(NINE - 60_000);
	Object.assign(world, {
		on: true,
		settings: { defaultAgentId: "builtin-claude", defaultConfigId: "claude-default", defaultLaunchAgentId: "builtin-dev3", defaultLaunchConfigId: MODEL },
		accounts: [account("sub", "oauth"), account("key", "api_key"), account("out", null)],
		activeId: "sub", models: [option("claude-opus-5-6", true)], spentUntil: null, auto: null, tasks: [], asksWhoPays: false, push: vi.fn(),
	});
	vi.mocked(raiseTurnAttention).mockClear();
	vi.mocked(createAutomationTask).mockReset().mockImplementation(async (_project, automation, launch) => {
		const created = task({ automationId: automation.id, agentId: launch.agentId });
		world.tasks = [...world.tasks, created];
		return created;
	});
	return () => vi.useRealTimers();
});

describe("what an automation runs on", () => {
	it("runs a new default on the user's real default agent, with its mode, model and account", async () => {
		const launch = vi.fn(async (_variant: unknown) => "ok");
		const started = await launchAutomation(DEFAULT, "p", launch);
		expect(started).toMatchObject({ dev3: true });
		expect(launch.mock.calls[0][0]).toMatchObject({ agentId: "builtin-dev3", configId: MODEL, accountId: "sub", harnessPayment: { accountId: "sub", provider: "anthropic", kind: "subscription" } });
	});
});

describe("a dev3 run with nobody there", () => {
	it("is paid by a key the user picked for the provider, and asks for no second yes", async () => {
		world.settings = { ...world.settings, dev3ProviderAccounts: { anthropic: { accountId: "key", key: true } } };
		const launch = vi.fn(async (_variant: unknown) => "ok");
		await launchAutomation(DEFAULT, "p", launch);
		expect(launch.mock.calls[0][0]).toMatchObject({ accountId: "key", harnessPayment: { kind: "api" } });
	});
	it("starts without a model and waits for one, on no account dev3 guessed", async () => {
		world.settings = { ...world.settings, defaultLaunchConfigId: undefined };
		const launch = vi.fn(async (_variant: unknown) => "ok");
		await launchAutomation(DEFAULT, "p", launch);
		expect(launch.mock.calls[0][0]).toEqual({ agentId: "builtin-dev3", configId: "dev3-never-ask" });
	});
});

describe("a dev3 run that must not start", () => {
	const blockOf = async (choice: AutomationAgentChoice) => {
		const launch = vi.fn(async () => "started");
		const error = await launchAutomation(choice, "p", launch).then(() => null, (reason: unknown) => reason);
		expect(launch).not.toHaveBeenCalled();
		expect(error).toBeInstanceOf(AutomationBlockedError);
		return (error as AutomationBlockedError).block;
	};

	it("names a signed-out account and never takes another", async () => {
		expect(await blockOf(pick("out"))).toEqual({ reason: "signed-out" });
	});
	it("never spends an API key nobody allowed", async () => {
		expect(await blockOf(pick("key"))).toEqual({ reason: "payment" });
	});
	it("never moves from the provider's subscription to the key that replaced it", async () => {
		world.accounts = [account("sub", "api_key")];
		world.settings = { ...world.settings, dev3ProviderAccounts: { anthropic: { accountId: "sub" } } };
		expect(await blockOf(DEFAULT)).toEqual({ reason: "signed-out" });
	});
	it("never reads an old default as the choice of its key", async () => {
		world.activeId = "key";
		world.auto = { ok: false, why: "limits", earliestResetAt: null, message: "spent" };
		expect(await blockOf(DEFAULT)).toEqual({ reason: "limit" });
	});
	it("refuses when it cannot tell who would pay", async () => {
		world.models = null;
		world.accounts = [{ ...account("both", "oauth"), signIns: [{ provider: "anthropic", type: "oauth" }, { provider: "openai", type: "api_key" }] }];
		expect(await blockOf({ agentId: "builtin-dev3", configId: "dev3-ask-changes", launch: { agentId: "builtin-dev3", configId: "dev3-ask-changes", accountId: "both" } })).toEqual({ reason: "payment" });
	});
});

describe("the schedule with an earlier run still waiting", () => {
	/** One run at nine that asked a question. */
	async function waitingRun(): Promise<Task> {
		await addAutomation(project, hourly());
		await tickAt(9);
		const first = world.tasks[0] as Task;
		first.status = "user-questions";
		ledger(first, start("r1"), asked("r1", "Which branch?"), end("r1", "completed"));
		return first;
	}

	it("does not start another one, and names the task that waits", async () => {
		const first = await waitingRun();
		await tickAt(10);
		expect(createAutomationTask).toHaveBeenCalledTimes(1);
		expect((await runs())[0]).toMatchObject({ status: "blocked", firedAt: null, block: { reason: "earlier-waits", taskId: first.id, taskSeq: first.seq } });
	});
});

describe("saving the agent choice", () => {
	it("clears the account and the consent with the agent they belong to", async () => {
		const saved = await addAutomation(project, hourly(pick("key", { apiKeyAccountId: "key" })));
		const updated = await updateAutomation(project, saved.id, { agentId: "builtin-codex", configId: "c" });
		expect([updated.launch, updated.apiKeyAccountId]).toEqual([undefined, undefined]);
	});
});
