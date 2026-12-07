/**
 * A reopen brings back every agent saved at completion — the main agent first, each extra
 * after it — instead of the card's agent, which the last extra spawned overwrote. Drives the
 * REAL `prepareTask` through the REAL executor; the pane restore itself is covered in
 * resume-reopen-extra-panes.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Task } from "../../../shared/types";
import type { LifecycleEffect } from "../effects";
import type { LifecycleExecutionContext } from "../executor";

vi.mock("../../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock("node:fs", () => ({ existsSync: vi.fn(() => true) }));
vi.mock("node:fs/promises", () => ({ mkdir: vi.fn(async () => undefined), rm: vi.fn(async () => undefined) }));

const clonePaths = vi.fn(async () => [] as unknown[]);
const chooseTaskCodexConversations = vi.fn();
vi.mock("../../codex-task-selection", () => ({ chooseTaskCodexConversations: (...args: unknown[]) => chooseTaskCodexConversations(...args) }));
vi.mock("../../cow-clone", () => ({ clonePaths: (...args: unknown[]) => clonePaths(...(args as [])) }));

vi.mock("../../data", () => ({
	updateTask: vi.fn(async (_project: Project, id: string, updates: Partial<Task>) => ({ id, ...updates })),
	deleteTask: vi.fn(async () => undefined),
}));
vi.mock("../../git", () => ({
	createWorktree: vi.fn(async () => ({ worktreePath: "/tmp/wt", branchName: "feat/x" })),
	applySparseCheckout: vi.fn(async () => undefined),
	taskDir: vi.fn(() => "/managed/task"),
	virtualWorkDir: vi.fn(() => "/managed/ops"),
}));
vi.mock("../../paths", () => ({ DEV3_HOME: "/home/.dev3.0", OPS_DIR: "/home/.dev3.0/ops" }));
vi.mock("../../port-pool", () => ({ releasePorts: vi.fn(), getPortAssignments: vi.fn(() => []) }));
vi.mock("../../preparation-runtime", () => ({
	assertTaskPreparationActive: vi.fn(),
	markTaskPreparationCancelled: vi.fn(),
	reportCurrentPreparationStage: vi.fn(async () => undefined),
	withTaskPreparationRunId: vi.fn(async (
		_taskId: string,
		_label: string,
		_runId: string,
		fn: () => Promise<unknown>,
	) => fn()),
}));
vi.mock("../../pty-server", () => ({ destroySession: vi.fn(), destroyNativeTaskSession: vi.fn() }));
vi.mock("../../repo-config", () => ({ resolveProjectConfig: vi.fn(async (p: Project) => p) }));
vi.mock("../../settings", () => ({ loadSettingsSync: vi.fn(() => ({ defaultAgentId: "builtin-codex", defaultConfigId: "codex-default" })) }));
vi.mock("../../shell-env", () => ({ getUserShell: vi.fn(() => "/bin/zsh") }));
vi.mock("../../spawn", () => ({ spawn: vi.fn(() => ({ exited: Promise.resolve(0) })) }));
vi.mock("../../temp-paths", () => ({ dev3TaskTempPath: vi.fn(() => "/tmp/dev3/task"), dev3TempPath: vi.fn((name: string) => `/tmp/${name}`) }));
vi.mock("../../tmux", () => ({
	DEFAULT_TMUX_SOCKET: "dev3",
	activeTmuxConfigPath: vi.fn(() => "/tmp/dev3.tmux.conf"),
	cleanupSessionName: vi.fn(() => "dev3-cleanup"),
	tmux: { killSession: vi.fn(), spawnAttachedSession: vi.fn() },
}));
vi.mock("../../rpc-handlers/tmux-pty", () => ({
	cleanupTaskTmuxState: vi.fn(),
	killDevServerSession: vi.fn(),
	launchColumnAgent: vi.fn(),
	launchTaskPty: vi.fn(async () => undefined),
	resolveResumeTargets: vi.fn((_project: unknown, _task: unknown, panes: Array<{ sessionId: string | null }>) => panes.map((pane) => ({ sessionId: pane.sessionId, mode: "exact" }))),
	restoreReopenedExtraPanes: vi.fn(async () => undefined),
	agentOfLegacyPane: vi.fn(async () => null),
	savedAgentVerdict: vi.fn(async () => "exists" as const),
}));
vi.mock("../../rpc-handlers/settings-config", () => ({
	resolveOperationalProjectConfig: vi.fn(async (p: Project) => ({ ...p, devScript: "", portCount: 0 })),
}));

const pushMessage = vi.fn();
vi.mock("../../rpc-handlers/shared", () => ({
	buildScriptRunnerCommand: vi.fn(() => "/bin/zsh /tmp/run"),
	buildTaskLifecycleEnv: vi.fn(() => ({})),
	getPushMessage: () => pushMessage,
	log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
	notifyWatchedTaskEvent: vi.fn(),
	notifyWatchedTaskStatusChange: vi.fn(),
	pushCliAttention: vi.fn(),
}));

import * as data from "../../data";
import { loadSettingsSync } from "../../settings";
import { agentOfLegacyPane, launchTaskPty, resolveResumeTargets, restoreReopenedExtraPanes, savedAgentVerdict } from "../../rpc-handlers/tmux-pty";
import { pushCliAttention } from "../../rpc-handlers/shared";
import { executeLifecycleEffect } from "../executor";

const TASK_ID = "aabbccdd-1111-2222-3333-444444444444";
const SESSION = "00000000-0000-4000-8000-0000c0de2704";
const S1 = "00000000-0000-4000-8000-000000000001";
const S2 = "00000000-0000-4000-8000-000000000002";
const S3 = "00000000-0000-4000-8000-000000000003";

const claudeMain = { main: true, agentCmd: "claude", agentId: "builtin-claude", configId: "claude-opus", sessionId: S1, accountId: "acct-1" };
const codexExtra = { main: false, agentCmd: "codex", agentId: "builtin-codex", configId: "codex-default", sessionId: S2 };
const agyExtra = { main: false, agentCmd: "agy", agentId: "builtin-agy", configId: "agy-default", sessionId: S3 };

const project = { id: "proj-1", name: "Project", path: "/repo", setupScript: "", devScript: "", cleanupScript: "rm -rf everything", defaultBaseBranch: "main", clonePaths: [], createdAt: "2026-07-01T00:00:00.000Z" } as unknown as Project;

function task(overrides: Partial<Task> = {}): Task {
	return { id: TASK_ID, seq: 1, projectId: "proj-1", title: "Task", description: "Task", status: "completed", baseBranch: "main", agentId: "builtin-codex", configId: "codex-default", ...overrides } as unknown as Task;
}

function contextFor(sourceTask: Task, projectOverrides: Partial<Project> = {}): LifecycleExecutionContext {
	return {
		project: { ...project, ...projectOverrides },
		sourceTask,
		task: sourceTask,
		stateTask: sourceTask,
		hooks: { processInline: vi.fn(async () => sourceTask), dispatchFollowUp: vi.fn(async () => sourceTask), runDetached: vi.fn() },
	} as unknown as LifecycleExecutionContext;
}

const context = (sourceTask: Task) => contextFor(sourceTask);

const reopen = (isReopen = true): LifecycleEffect => ({
	type: "prepareTask",
	runId: "run-1",
	awaitCompletion: true,
	columnReserved: false,
	isReopen,
	successPatch: "activation",
	origin: { status: "completed", customColumnId: null },
	target: { status: "in-progress", customColumnId: null },
	onError: "abort",
}) as unknown as LifecycleEffect;

const launchArgs = () => { const calls = vi.mocked(launchTaskPty).mock.calls; return calls[calls.length - 1]!; };

const savedTask = (panes: unknown[], overrides: Partial<Task> = {}) =>
	task({ agentId: "builtin-agy", configId: "agy-default", sessionState: { panes } as Task["sessionState"], ...overrides });

beforeEach(() => {
	vi.clearAllMocks();
	vi.mocked(data.updateTask).mockImplementation(async (_p, id, updates) => ({ id, ...updates }) as unknown as Task);
	chooseTaskCodexConversations.mockResolvedValue(new Map());
	vi.mocked(agentOfLegacyPane).mockResolvedValue(null);
	vi.mocked(savedAgentVerdict).mockResolvedValue("exists");
	vi.mocked(resolveResumeTargets).mockImplementation(((_project: unknown, _task: unknown, panes: Array<{ sessionId: string | null }>) =>
		panes.map((pane) => ({ sessionId: pane.sessionId, mode: "exact" }))) as never);
	vi.mocked(loadSettingsSync).mockReturnValue({ defaultAgentId: "builtin-codex", defaultConfigId: "codex-default" } as never);
});

describe("reopen of a task with extra agents", () => {
	it("main Claude with Codex and Antigravity reviewers saved, card agent Antigravity — the main comes back as Claude on its own conversation, the reviewers are restored", async () => {
		const saved = savedTask([claudeMain, codexExtra, agyExtra]);

		const outcome = await executeLifecycleEffect(reopen(), context(saved));

		expect(launchArgs()[3]).toBe("builtin-claude");
		expect(launchArgs()[4]).toBe("claude-opus");
		expect(launchArgs()[6]).toBe(true);
		expect(launchArgs()[7]).toMatchObject({ sessionId: S1, accountId: "acct-1", parkExtras: true });
		const restored = vi.mocked(restoreReopenedExtraPanes).mock.calls[0];
		expect(restored[3]).toEqual([claudeMain, codexExtra, agyExtra]);
		expect(restored[2]).toBe("/tmp/wt");
		expect(outcome).toMatchObject({ followUp: { type: "preparationSucceeded" } });
	});

	it("the main agent is the saved main, never the card's agent", async () => {
		await executeLifecycleEffect(reopen(), context(savedTask([claudeMain], { agentId: "builtin-codex", configId: "codex-default" })));
		expect(launchArgs()[3]).toBe("builtin-claude");
		expect(launchArgs()[4]).toBe("claude-opus");
		expect(restoreReopenedExtraPanes).not.toHaveBeenCalled();
	});

	it("a main saved after its extras still launches first and keeps them in order", async () => {
		await executeLifecycleEffect(reopen(), context(savedTask([codexExtra, claudeMain, agyExtra])));
		expect(launchArgs()[3]).toBe("builtin-claude");
		expect((launchArgs()[1] as Task).sessionState!.panes).toEqual([claudeMain, codexExtra, agyExtra]);
		expect(vi.mocked(restoreReopenedExtraPanes).mock.calls[0][3]).toEqual([claudeMain, codexExtra, agyExtra]);
	});

	it("without saved panes the card's agent launches and resumes without an id, as before", async () => {
		await executeLifecycleEffect(reopen(), context(task({ agentId: "builtin-claude", configId: null })));
		expect(launchArgs()[3]).toBe("builtin-claude");
		expect(launchArgs()[6]).toBe(true);
		expect(launchArgs()[7]).not.toHaveProperty("sessionId");
		expect(resolveResumeTargets).not.toHaveBeenCalled();
		expect(restoreReopenedExtraPanes).not.toHaveBeenCalled();
	});

	it("a main that ran the global default keeps its own agent and conversation after the default moved", async () => {
		const defaultMain = { ...claudeMain, agentFromDefault: true };
		await executeLifecycleEffect(reopen(), context(savedTask([defaultMain, codexExtra])));
		expect(launchArgs()[3]).toBe("builtin-claude");
		expect(launchArgs()[7]).toMatchObject({ sessionId: S1 });
		expect((launchArgs()[1] as Task).sessionState!.panes[0]).toMatchObject({ agentId: "builtin-claude", agentFromDefault: true });
	});

	it("a main whose saved agent was deleted starts fresh on the default agent, tells the user, and its extras are still restored", async () => {
		vi.mocked(savedAgentVerdict).mockImplementation(async (id) => (id === "builtin-claude" ? "deleted" : "exists"));
		await executeLifecycleEffect(reopen(), context(savedTask([claudeMain, codexExtra])));
		expect(launchArgs()[3]).toBeNull();
		expect(launchArgs()[4]).toBeNull();
		expect(launchArgs()[7]).toMatchObject({ freshSessionId: expect.any(String) });
		expect(launchArgs()[7]).not.toHaveProperty("sessionId");
		expect(pushCliAttention).toHaveBeenCalledTimes(1);
		expect(vi.mocked(pushCliAttention).mock.calls[0][0].reason).toBe("The agent this task's main pane ran on no longer exists, so it started fresh on the default agent.");
		expect(vi.mocked(restoreReopenedExtraPanes).mock.calls[0][3]).toEqual([claudeMain, codexExtra]);
	});

	it("an unreadable agent store parks every saved agent behind a shell notice instead of starting the main fresh", async () => {
		vi.mocked(savedAgentVerdict).mockResolvedValue("unknown");
		const customMain = { ...claudeMain, agentId: "custom-claude" };
		const saved = savedTask([customMain, codexExtra]);
		const outcome = await executeLifecycleEffect(reopen(), context(saved));
		expect(launchTaskPty).toHaveBeenCalledOnce();
		expect(savedAgentVerdict).toHaveBeenCalledWith("custom-claude");
		const reason = "The agent store could not be read, so this task's saved agents were not started. Fix agents.json, then use Resume Session.";
		// The saved agent is not in the list: nothing may resolve it, so the shell launch names no agent.
		expect(launchArgs()[3]).toBeNull();
		expect(launchArgs()[4]).toBeNull();
		expect(launchArgs()[6]).toBe(false);
		expect(launchArgs()[7]).toMatchObject({ shellNotice: reason });
		expect(launchArgs()[7]).not.toHaveProperty("freshSessionId");
		expect((launchArgs()[1] as Task).sessionState!.panes).toEqual([customMain, codexExtra]);
		expect(restoreReopenedExtraPanes).not.toHaveBeenCalled();
		expect(pushCliAttention).toHaveBeenCalledTimes(1);
		expect(vi.mocked(pushCliAttention).mock.calls[0][0].reason).toBe(reason);
		expect(data.updateTask).not.toHaveBeenCalledWith(expect.anything(), TASK_ID, expect.objectContaining({ sessionState: expect.anything() }));
		expect(outcome).toMatchObject({ followUp: { type: "preparationSucceeded" } });
	});

	it("an unreadable agent store also parks a builtin main with its shipped preset and a legacy main without an agent id", async () => {
		vi.mocked(savedAgentVerdict).mockResolvedValue("unknown");
		for (const main of [claudeMain, { main: true, agentCmd: "claude", agentId: null, sessionId: S1 }]) {
			vi.mocked(launchTaskPty).mockClear();
			vi.mocked(agentOfLegacyPane).mockClear();
			await executeLifecycleEffect(reopen(), context(savedTask([main, codexExtra])));
			expect(savedAgentVerdict).toHaveBeenLastCalledWith(main.agentId);
			expect(launchTaskPty).toHaveBeenCalledOnce();
			expect(launchArgs()[3]).toBeNull();
			expect(launchArgs()[6]).toBe(false);
			expect(launchArgs()[7]).toMatchObject({ shellNotice: expect.stringContaining("could not be read") });
			expect(launchArgs()[7]).not.toHaveProperty("freshSessionId");
			expect(agentOfLegacyPane).not.toHaveBeenCalled();
		}
		expect(restoreReopenedExtraPanes).not.toHaveBeenCalled();
	});

	it("a column agent entry saved on the task is neither the main nor restored as an extra", async () => {
		const columnEntry = { ...agyExtra, columnAgent: true };
		await executeLifecycleEffect(reopen(), context(savedTask([columnEntry, claudeMain, codexExtra])));
		expect(launchArgs()[3]).toBe("builtin-claude");
		expect(vi.mocked(restoreReopenedExtraPanes).mock.calls[0][3]).toEqual([claudeMain, codexExtra]);
		expect((launchArgs()[1] as Task).sessionState!.panes).toEqual([claudeMain, codexExtra]);
	});

	it("a task holding only column agent entries reopens like one with no saved panes, keeping none of them", async () => {
		await executeLifecycleEffect(reopen(), context(savedTask([{ ...agyExtra, columnAgent: true }, { ...codexExtra, columnAgent: true }], { agentId: "builtin-claude", configId: null })));
		expect(launchArgs()[3]).toBe("builtin-claude");
		expect((launchArgs()[1] as Task).sessionState).toBeUndefined();
		expect(data.updateTask).toHaveBeenCalledWith(expect.anything(), TASK_ID, { sessionState: null });
		expect(resolveResumeTargets).not.toHaveBeenCalled();
		expect(restoreReopenedExtraPanes).not.toHaveBeenCalled();
	});

	it("column agent entries are cleared on disk even when the launch ends in a Codex shell notice", async () => {
		chooseTaskCodexConversations.mockRejectedValue(new Error("Cannot resume Codex: not recorded"));
		await executeLifecycleEffect(reopen(), context(savedTask([{ ...agyExtra, columnAgent: true }])));
		expect(launchArgs()[7]).toMatchObject({ shellNotice: "Cannot resume Codex: not recorded" });
		expect(data.updateTask).toHaveBeenCalledWith(expect.anything(), TASK_ID, { sessionState: null });
	});

	it("a main whose saved agent exists raises no badge", async () => {
		await executeLifecycleEffect(reopen(), context(savedTask([claudeMain, codexExtra])));
		expect(pushCliAttention).not.toHaveBeenCalled();
	});

	it("a main whose conversation belongs to another pane starts on a new id", async () => {
		vi.mocked(resolveResumeTargets).mockReturnValue([{ sessionId: null, mode: "fresh-session" }, { sessionId: S2, mode: "exact" }] as never);
		await executeLifecycleEffect(reopen(), context(savedTask([claudeMain, codexExtra])));
		expect(launchArgs()[7]).toMatchObject({ freshSessionId: expect.any(String) });
		expect(launchArgs()[7]).not.toHaveProperty("sessionId", S1);
	});

	it("a Codex main resumes through the reopen selection of its own saved pane", async () => {
		chooseTaskCodexConversations.mockResolvedValue(new Map([[0, { sessionId: SESSION, codexHome: "/h/acct" }]]));
		const codexMain = { ...codexExtra, main: true, sessionId: SESSION };
		await executeLifecycleEffect(reopen(), context(savedTask([codexMain, { ...claudeMain, main: false }])));
		expect(chooseTaskCodexConversations).toHaveBeenCalledWith(expect.anything(), expect.anything(), [codexMain], "reopen", { persist: false });
		expect(launchArgs()[3]).toBe("builtin-codex");
		expect(launchArgs()[7]).toMatchObject({ sessionId: SESSION, codexHome: "/h/acct" });
		expect(launchArgs()[7]).not.toHaveProperty("freshSessionId");
		expect(restoreReopenedExtraPanes).toHaveBeenCalledOnce();
	});

	it("a Codex main refused into a shell notice still gets its extra agents restored", async () => {
		chooseTaskCodexConversations.mockRejectedValue(new Error("Cannot resume Codex: not recorded"));
		const codexMain = { ...codexExtra, main: true };
		const outcome = await executeLifecycleEffect(reopen(), context(savedTask([codexMain, { ...claudeMain, main: false }])));
		expect(launchArgs()[6]).toBe(false);
		expect(launchArgs()[7]).toMatchObject({ shellNotice: "Cannot resume Codex: not recorded" });
		expect(vi.mocked(restoreReopenedExtraPanes).mock.calls[0][3]).toEqual([codexMain, { ...claudeMain, main: false }]);
		expect(outcome).toMatchObject({ followUp: { type: "preparationSucceeded" } });
	});

	it("with no saved main the first saved pane launches on its own agent and conversation, never the card's (codex, then agy; card agy)", async () => {
		chooseTaskCodexConversations.mockResolvedValue(new Map([[0, { sessionId: S2, codexHome: "/h/codex" }]]));
		await executeLifecycleEffect(reopen(), context(savedTask([codexExtra, agyExtra])));
		expect(launchArgs()[3]).toBe("builtin-codex");
		expect(launchArgs()[4]).toBe("codex-default");
		expect(launchArgs()[7]).toMatchObject({ sessionId: S2, codexHome: "/h/codex" });
		expect(chooseTaskCodexConversations).toHaveBeenCalledWith(expect.anything(), expect.anything(), [codexExtra], "reopen", { persist: false });
		expect(vi.mocked(restoreReopenedExtraPanes).mock.calls[0][3]).toEqual([codexExtra, agyExtra]);
	});

	it("an extra without a main key at the front launches on its own agent and the rest are restored", async () => {
		const { main: _main, ...flagless } = codexExtra;
		await executeLifecycleEffect(reopen(), context(savedTask([flagless, agyExtra])));
		expect(launchArgs()[3]).toBe("builtin-codex");
		expect(launchArgs()[7]).toMatchObject({ sessionId: S2 });
		expect(vi.mocked(restoreReopenedExtraPanes).mock.calls[0][3]).toEqual([flagless, agyExtra]);
	});

	it("a legacy main without an agent id launches as the agent that ran its command, on its own conversation, never the card's", async () => {
		vi.mocked(agentOfLegacyPane).mockResolvedValue({ id: "builtin-claude", name: "Claude", baseCommand: "claude", configurations: [] });
		const legacyMain = { main: true, agentCmd: "claude", agentId: null, sessionId: S1 };
		await executeLifecycleEffect(reopen(), context(savedTask([legacyMain, codexExtra], { agentId: "builtin-codex", configId: "codex-default" })));
		expect(launchArgs()[3]).toBe("builtin-claude");
		expect(launchArgs()[4]).toBeNull();
		expect(launchArgs()[7]).toMatchObject({ sessionId: S1 });
		expect(vi.mocked(restoreReopenedExtraPanes).mock.calls[0][3]).toEqual([legacyMain, codexExtra]);
	});

	it("a legacy main with no matching agent starts fresh even when the default agent is Codex, which refuses an unknown conversation", async () => {
		chooseTaskCodexConversations.mockRejectedValue(new Error("Cannot resume Codex: not recorded"));
		const legacyMain = { main: true, agentCmd: "my-script", agentId: null, sessionId: S1 };
		await executeLifecycleEffect(reopen(), context(savedTask([legacyMain])));
		expect(chooseTaskCodexConversations).not.toHaveBeenCalled();
		expect(launchArgs()[6]).toBe(true);
		expect(launchArgs()[7]).not.toHaveProperty("shellNotice");
		expect(launchArgs()[7]).toMatchObject({ freshSessionId: expect.any(String) });
	});

	it("a legacy main whose command matches no agent starts fresh, never on the card's agent with its conversation", async () => {
		const legacyMain = { main: true, agentCmd: "my-script", agentId: null, sessionId: S1 };
		await executeLifecycleEffect(reopen(), context(savedTask([legacyMain], { agentId: "builtin-codex", configId: "codex-default" })));
		expect(launchArgs()[3]).toBeNull();
		expect(launchArgs()[7]).toMatchObject({ freshSessionId: expect.any(String) });
		expect(launchArgs()[7]).not.toHaveProperty("sessionId");
	});

	it("the extras wait for the setup script when the project has one", async () => {
		await executeLifecycleEffect(reopen(), contextFor(savedTask([claudeMain, codexExtra]), { setupScript: "bun install" }));
		expect(vi.mocked(restoreReopenedExtraPanes).mock.calls[0][5]).toEqual({ waitForSetup: true });
	});

	it("the extras do not wait without a setup script", async () => {
		await executeLifecycleEffect(reopen(), context(savedTask([claudeMain, codexExtra])));
		expect(vi.mocked(restoreReopenedExtraPanes).mock.calls[0][5]).toEqual({ waitForSetup: false });
	});

	it("a first activation never reads the saved panes", async () => {
		await executeLifecycleEffect(reopen(false), context(savedTask([claudeMain, codexExtra], { status: "todo" })));
		expect(launchArgs()[3]).toBe("builtin-agy");
		expect(launchArgs()[6]).toBe(false);
		expect(restoreReopenedExtraPanes).not.toHaveBeenCalled();
	});
});
