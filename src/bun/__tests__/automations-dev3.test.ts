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
vi.mock("../harness/usage-readings", () => ({ harnessAccountSpentUntil: () => world.spentUntil }));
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
import { AutomationBlockedError, checkAutomationLaunch, currentDefaultAccount, launchAutomation } from "../automation-launch";
import { noteAutomationTurn, refreshAutomationOutcomes } from "../automation-outcomes";
import { addAutomation, loadAutomations, recordAutomationRuns, updateAutomation } from "../automations-data";
import { runAutomationNow, runAutomationsTick } from "../automations-scheduler";
import { LEDGER_FILE, type LedgerRecord } from "../harness/ledger";
import { createAutomationTask } from "../rpc-handlers/task-lifecycle";
import { raiseTurnAttention } from "../turn-attention";

const project = { id: "proj-1", name: "Synthetic", path: "/tmp/synthetic", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "2026-01-01T00:00:00Z" } as Project;
const MODEL = "dev3-ask-changes|model=anthropic/claude-opus-5-6";
const DEFAULT: AutomationAgentChoice = { agentId: null, configId: null, defaultAgent: "launch" };
const LEGACY: AutomationAgentChoice = { agentId: null, configId: null };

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
const blockedPushes = () => world.push.mock.calls.filter(([name]) => name === "automationRunBlocked");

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
	it("keeps one saved as default before dev3 Agent on the terminal default", async () => {
		const launch = vi.fn(async () => "ok");
		expect(await launchAutomation(LEGACY, launch)).toEqual({ result: "ok", dev3: false });
		expect(launch).toHaveBeenCalledWith({ agentId: null, configId: null });
	});

	it("shows that automation's terminal agent in the editor", async () => {
		expect(await checkAutomationLaunch(LEGACY)).toMatchObject({ agentId: "builtin-claude", block: null });
	});

	it("runs a new default on the user's real default agent, with its mode, model and account", async () => {
		const launch = vi.fn(async (_variant: unknown) => "ok");
		const started = await launchAutomation(DEFAULT, launch);
		expect(started).toMatchObject({ dev3: true, defaultAccountId: "sub" });
		expect(launch.mock.calls[0][0]).toMatchObject({ agentId: "builtin-dev3", configId: MODEL, accountId: "sub", harnessPayment: { accountId: "sub", provider: "anthropic", kind: "subscription" } });
	});

	it("balances a default anew at each run while Settings says Auto, and remembers no account for it", async () => {
		expect(currentDefaultAccount()).toBe("sub");
		world.settings = { ...world.settings, defaultLaunchAccountId: "auto" };
		expect(currentDefaultAccount()).toBeUndefined();
		const launch = vi.fn(async (_variant: unknown) => "ok");
		for (const accountId of ["sub", "second"]) {
			world.auto = { ok: true, accountId, label: accountId, basis: "usage", reason: { code: "tie-short", short: 7 }, accounts: [] } as never;
			expect(await launchAutomation(DEFAULT, launch)).toEqual({ result: "ok", dev3: true });
			expect(launch.mock.lastCall![0]).toMatchObject({ configId: MODEL, accountId, accountPick: { subscriptionAccountId: accountId } });
		}
		// A pick that was saved on an account keeps it.
		await launchAutomation(pick("sub"), launch);
		expect(launch.mock.lastCall![0]).toMatchObject({ accountId: "sub" });
	});

	it("runs a default on the terminal default while dev3 Agent is off", async () => {
		world.on = false;
		expect((await launchAutomation(DEFAULT, async () => "ok")).dev3).toBe(false);
	});

	it("starts a terminal pick on its own account", async () => {
		const launch = vi.fn(async () => "ok");
		await launchAutomation({ agentId: "builtin-codex", configId: "c", launch: { agentId: "builtin-codex", configId: "c", accountId: "work" } }, launch);
		expect(launch).toHaveBeenCalledWith({ agentId: "builtin-codex", configId: "c", accountId: "work" });
	});

	it("ignores the account of a pick whose agent an older build changed", async () => {
		const launch = vi.fn(async () => "ok");
		await launchAutomation({ ...pick("sub"), agentId: "builtin-codex", configId: "c" }, launch);
		expect(launch).toHaveBeenCalledWith({ agentId: "builtin-codex", configId: "c" });
	});
});

describe("a dev3 run that must not start", () => {
	const blockOf = async (choice: AutomationAgentChoice) => {
		const launch = vi.fn(async () => "started");
		const error = await launchAutomation(choice, launch).then(() => null, (reason: unknown) => reason);
		expect(launch).not.toHaveBeenCalled();
		expect(error).toBeInstanceOf(AutomationBlockedError);
		return (error as AutomationBlockedError).block;
	};

	it("names dev3 Agent being off", async () => {
		world.on = false;
		expect(await blockOf(pick("sub"))).toEqual({ reason: "dev3-off" });
	});
	it("names a signed-out account and never takes another", async () => {
		expect(await blockOf(pick("out"))).toEqual({ reason: "signed-out" });
	});
	it("names a signed-out default account", async () => {
		world.activeId = "out";
		expect(await blockOf(DEFAULT)).toEqual({ reason: "signed-out" });
	});
	it("names a removed account", async () => {
		expect(await blockOf(pick("gone"))).toEqual({ reason: "account-removed" });
	});
	it("does not follow the default to another account because the old one was removed", async () => {
		expect(await blockOf({ ...DEFAULT, defaultAccountId: "gone" })).toEqual({ reason: "account-removed" });
	});
	it("names no account at all", async () => {
		world.accounts = [];
		expect(await blockOf(DEFAULT)).toEqual({ reason: "no-account" });
	});
	it("names a model the account does not have", async () => {
		world.models = [option("other", true)];
		expect(await blockOf(pick("sub"))).toEqual({ reason: "no-model" });
	});
	it("names a spent limit and when it opens", async () => {
		world.spentUntil = NINE + 3_600_000;
		expect(await blockOf(pick("sub"))).toEqual({ reason: "limit", until: NINE + 3_600_000 });
	});
	it("never spends an API key nobody allowed", async () => {
		expect(await blockOf(pick("key"))).toEqual({ reason: "payment" });
	});
	it("never moves from a subscription to the key that replaced it", async () => {
		world.accounts = [account("sub", "api_key")];
		expect(await blockOf(DEFAULT)).toEqual({ reason: "payment" });
	});
	it("does not carry a consent over to another account", async () => {
		world.activeId = "key";
		expect(await blockOf({ ...DEFAULT, apiKeyAccountId: "sub" })).toEqual({ reason: "payment" });
	});
	it("refuses when it cannot tell who would pay", async () => {
		world.models = null;
		world.accounts = [{ ...account("both", "oauth"), signIns: [{ provider: "anthropic", type: "oauth" }, { provider: "openai", type: "api_key" }] }];
		expect(await blockOf({ agentId: "builtin-dev3", configId: "dev3-ask-changes" })).toEqual({ reason: "payment" });
	});
	it("passes on why Auto found no account", async () => {
		world.auto = { ok: false, why: "no-reading", message: "No recent usage", earliestResetAt: null, accounts: [] };
		expect(await blockOf(pick("auto"))).toEqual({ reason: "auto", detail: "No recent usage" });
	});

	it("runs on an allowed API key and says so on the task", async () => {
		const launch = vi.fn(async (_variant: unknown) => "ok");
		await launchAutomation(pick("key", { apiKeyAccountId: "key" }), launch);
		expect(launch.mock.calls[0][0]).toMatchObject({ accountId: "key", harnessPayment: { kind: "api" } });
	});
	it("does not treat a list it could not read as a missing model", async () => {
		world.models = null;
		expect((await launchAutomation(pick("sub"), async () => "ok")).dev3).toBe(true);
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

	it("alerts on that task once, however many occurrences it stops", async () => {
		const first = await waitingRun();
		for (const hour of [10, 11, 12]) await tickAt(hour);
		expect(vi.mocked(raiseTurnAttention).mock.calls.map(([, waiting]) => waiting.id)).toEqual([first.id]);
		expect(blockedPushes()).toEqual([]);
	});

	it("counts the repeats on one history entry", async () => {
		await waitingRun();
		for (const hour of [10, 11, 12]) await tickAt(hour);
		expect((await runs()).map((run) => [run.status, run.repeats])).toEqual([["blocked", 3], ["created", undefined]]);
	});

	it("starts again once the question is answered", async () => {
		const first = await waitingRun();
		await tickAt(10);
		ledger(first, { type: "question-answered", id: "q1", at: at(), answer: "main" }, start("r2"), end("r2", "completed"));
		first.status = "review-by-user";
		await tickAt(11);
		expect(createAutomationTask).toHaveBeenCalledTimes(2);
	});

	it("starts again once the waiting task is closed", async () => {
		const first = await waitingRun();
		first.status = "cancelled";
		await tickAt(10);
		expect(createAutomationTask).toHaveBeenCalledTimes(2);
	});

	it("holds for a permission request too", async () => {
		await addAutomation(project, hourly());
		await tickAt(9);
		ledger(world.tasks[0] as Task, start("r1"), end("r1", "completed", { parked: { calls: [{ id: "c", name: "bash", summary: "rm x", argsHash: "h" }], head: null, worktree: "/w" } }));
		await tickAt(10);
		expect(createAutomationTask).toHaveBeenCalledTimes(1);
	});

	it("is not held by a run that failed", async () => {
		await addAutomation(project, hourly());
		await tickAt(9);
		ledger(world.tasks[0] as Task, start("r1"), end("r1", "error", { error: "boom" }));
		await tickAt(10);
		expect(createAutomationTask).toHaveBeenCalledTimes(2);
	});

	it("is not held by a question from a chat the user went on with after the run", async () => {
		await addAutomation(project, hourly());
		await tickAt(9);
		const first = world.tasks[0] as Task;
		ledger(first, start("r1"), end("r1", "completed"));
		await refreshAutomationOutcomes(project);
		ledger(first, start("r2"), asked("r2", "Anything else?"), end("r2", "completed"));
		await tickAt(10);
		expect(createAutomationTask).toHaveBeenCalledTimes(2);
	});

	it("lets Run now start anyway", async () => {
		await waitingRun();
		await runAutomationNow(project, (await loadAutomations(project))[0]);
		expect(createAutomationTask).toHaveBeenCalledTimes(2);
	});
});

describe("the schedule with an account that cannot run", () => {
	it("records why, alerts once and starts when the account is back", async () => {
		await addAutomation(project, hourly(pick("out")));
		await tickAt(9);
		await tickAt(10);
		expect(blockedPushes().map(([, payload]) => payload.block)).toEqual([{ reason: "signed-out" }]);
		world.accounts = [account("out", "oauth")];
		await tickAt(11);
		expect((await runs()).map((run) => run.status)).toEqual(["created", "blocked"]);
	});

	it("alerts again when the cause changes", async () => {
		await addAutomation(project, hourly(pick("out")));
		await tickAt(9);
		world.accounts = [];
		await tickAt(10);
		expect(blockedPushes().map(([, payload]) => payload.block.reason)).toEqual(["signed-out", "account-removed"]);
	});

	it("treats a time dev3 was closed as missed, as for a terminal agent", async () => {
		await addAutomation(project, hourly());
		vi.setSystemTime(NINE + 20 * 60_000);
		await runAutomationsTick();
		expect(createAutomationTask).not.toHaveBeenCalled();
		expect((await runs()).map((run) => run.status)).toEqual(["missed"]);
	});

	it("tells the person who pressed Run now", async () => {
		const automation = await addAutomation(project, hourly(pick("out")));
		await expect(runAutomationNow(project, automation)).rejects.toThrow("signed out");
	});
});

describe("how a dev3 run went", () => {
	async function outcomeAfter(change: (first: Task) => void) {
		await addAutomation(project, hourly());
		await tickAt(9);
		change(world.tasks[0] as Task);
		await refreshAutomationOutcomes(project);
		return (await runs())[0].outcome;
	}

	it("is working until its first turn ends", async () => {
		expect(await outcomeAfter(() => {})).toEqual({ state: "working" });
	});
	it("finishes with its turn", async () => {
		expect(await outcomeAfter((first) => ledger(first, start("r1"), end("r1", "completed")))).toEqual({ state: "finished" });
	});
	it("shows a failed turn as failed, with the reason", async () => {
		expect(await outcomeAfter((first) => ledger(first, start("r1"), end("r1", "error", { error: "provider said no" })))).toEqual({ state: "failed", detail: "The harness turn failed: provider said no" });
	});
	it("shows the question it waits on", async () => {
		expect(await outcomeAfter((first) => ledger(first, start("r1"), asked("r1", "Which branch?"), end("r1", "completed")))).toEqual({ state: "waiting", waitsFor: "question", detail: "Which branch?" });
	});
	it("waits while the chat asks about an API key", async () => {
		world.asksWhoPays = true;
		expect(await outcomeAfter((first) => { first.status = "user-questions"; })).toEqual({ state: "waiting", waitsFor: "payment" });
	});
	it("shows a task that could not be prepared as failed", async () => {
		expect(await outcomeAfter((first) => Object.assign(first, { status: "todo", preparationError: "No such branch" }))).toEqual({ state: "failed", detail: "No such branch" });
	});
	it("stops when the user stops it", async () => {
		expect(await outcomeAfter((first) => ledger(first, start("r1"), end("r1", "aborted")))).toEqual({ state: "stopped" });
	});
	it("fails when dev3 died during the turn", async () => {
		expect(await outcomeAfter((first) => ledger(first, start("r1")))).toMatchObject({ state: "failed" });
	});

	it("keeps why the first message was never sent", async () => {
		await addAutomation(project, hourly());
		await tickAt(9);
		const first = world.tasks[0] as Task;
		first.status = "user-questions";
		await noteAutomationTurn(project, first, { kind: "ended", outcome: "error", error: "worker missing" });
		await refreshAutomationOutcomes(project);
		expect((await runs())[0].outcome).toEqual({ state: "failed", detail: "The harness turn failed: worker missing" });
	});
	it("keeps the last word of a run whose task was deleted", async () => {
		await outcomeAfter((first) => ledger(first, start("r1"), end("r1", "error", { error: "boom" })));
		world.tasks = [];
		await refreshAutomationOutcomes(project);
		expect((await runs())[0].outcome?.state).toBe("failed");
	});
	it("says nothing of a terminal agent's run", async () => {
		await addAutomation(project, hourly(LEGACY));
		await tickAt(9);
		expect((await runs())[0]).not.toHaveProperty("outcome");
	});
});

describe("saving the agent choice", () => {
	it("leaves an old default alone when something else changes", async () => {
		const saved = await addAutomation(project, hourly(LEGACY));
		await updateAutomation(project, saved.id, { name: "Renamed", enabled: false });
		expect((await loadAutomations(project))[0]).not.toHaveProperty("defaultAgent");
	});
	it("clears the account and the consent with the agent they belong to", async () => {
		const saved = await addAutomation(project, hourly(pick("key", { apiKeyAccountId: "key" })));
		const updated = await updateAutomation(project, saved.id, { agentId: "builtin-codex", configId: "c" });
		expect([updated.launch, updated.apiKeyAccountId]).toEqual([undefined, undefined]);
	});
	it("takes the consent back when only the preset changes", async () => {
		const saved = await addAutomation(project, hourly(pick("key", { apiKeyAccountId: "key" })));
		expect((await updateAutomation(project, saved.id, { configId: "dev3-never-ask" })).apiKeyAccountId).toBeUndefined();
	});
	it("refuses dev3 Agent without a mode", async () => {
		await expect(addAutomation(project, hourly({ agentId: "builtin-dev3", configId: null }))).rejects.toThrow("Select a mode");
	});
	it("remembers the account a default run used", async () => {
		const saved = await addAutomation(project, hourly());
		await recordAutomationRuns(project, saved.id, [], { defaultAccountId: "sub" });
		expect((await loadAutomations(project))[0].defaultAccountId).toBe("sub");
	});
});
