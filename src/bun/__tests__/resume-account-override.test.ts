import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PaneSessionEntry, Project, Task } from "../../shared/types";

const restoreWindowSizing = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../data", () => ({ updateTask: vi.fn(), getTask: vi.fn(), updateTaskWith: vi.fn() }));
vi.mock("../pty-server", () => ({
	hasSession: vi.fn(() => false),
	destroySessionAwaited: vi.fn(),
	tmuxSessionExists: vi.fn(async () => true),
	listPaneIds: vi.fn(async () => ["%1"]),
	getPtyPort: vi.fn(() => 9999),
	installPaneExitedHooks: vi.fn(async () => {}),
	refreshStalePaneExitedHooks: vi.fn(async () => {}),
}));
vi.mock("../agents", () => ({
	isClaudeCommand: vi.fn((cmd: string) => cmd === "claude"),
	getAllAgents: vi.fn(async () => []),
	findConfig: vi.fn(() => undefined),
	resolveCommandForAgent: vi.fn(async () => ({ command: "claude --resume", extraEnv: {} })),
	buildResumeCommand: vi.fn(() => "claude --resume"),
	claudeLaunchKeepsProjectFolder: vi.fn(() => false),
}));
vi.mock("../agent-accounts", () => {
	const getActiveClaudeConfigDir = vi.fn(async (id: string | null) => (id ? `/accounts/${id}` : null));
	const effectiveClaudeConfigDir = vi.fn((id: string | null) => (id ? `/accounts/${id}` : "/home/u/.claude"));
	return {
		codexAccountIdForHome: vi.fn(() => "codex-acct"),
		defaultAccountPaths: vi.fn(() => ({ claudeHome: "/home/u/.claude" })),
		getActiveClaudeConfigDir,
		effectiveClaudeConfigDir,
	};
});
vi.mock("../agent-transcripts", () => ({
	resolveResumableSessionIds: vi.fn((_wt: string, panes: Array<{ sessionId: string | null }>) =>
		panes.map((p) => ({ sessionId: p.sessionId, substituted: false, startFresh: false, verified: true }))),
	claudeConfigDirHasSession: vi.fn(() => true),
}));
vi.mock("../codex-task-selection", () => ({ chooseTaskCodexConversations: vi.fn(async () => new Map()), claimCodexChoices: vi.fn(async () => undefined) }));
vi.mock("../repo-config", () => ({ resolveProjectEnv: vi.fn(async () => ({})) }));
vi.mock("../ops-worktree", () => ({ resolveLaunchProject: vi.fn(async (p: Project) => p), rootProjectFor: vi.fn((p: Project) => p) }));
vi.mock("../tmux", () => ({ DEFAULT_TMUX_SOCKET: "dev3", taskSessionName: (id: string) => `dev3-${id}`, tmux: { killSession: vi.fn(async () => undefined) } }));
vi.mock("../temp-paths", () => ({ dev3TaskTempPath: (_id: string, name: string) => `/tmp/${name}` }));
vi.mock("../opencode-server", () => ({
	prepareOpenCodeLaunch: vi.fn(),
	stopOpenCodeServer: vi.fn(async () => undefined),
	stopOpenCodeServers: vi.fn(async () => undefined),
	writeOpenCodeLaunchScript: vi.fn(async () => undefined),
}));
vi.mock("../task-aux-panes", () => ({ openTaskPaneInNamedWindow: vi.fn(async () => ({ backend: "tmux", paneId: "%30" })) }));
vi.mock("../task-terminal-backend", () => ({ taskTerminalBackendIdentity: vi.fn(() => "tmux") }));
vi.mock("../native-task-panes", () => ({ nativeTaskPaneCommandsStrict: vi.fn(), nativeTaskPanesAlive: vi.fn(), stopNativeTaskPanes: vi.fn() }));
vi.mock("../task-workspace-guard", () => ({ assertTaskWorkspacePresent: vi.fn() }));
vi.mock("../scheduled-message-author", () => ({ taskMainAgentLiveness: vi.fn() }));
vi.mock("../agent-prompt-native", () => ({ NATIVE_AGENT_PANE_ID: "agent" }));
vi.mock("../agent-column", () => ({
	splitAgentColumnPane: vi.fn(async () => ({ backend: "tmux", paneId: "%2" })),
	giveWindowRoom: vi.fn(async () => restoreWindowSizing),
}));
vi.mock("../rpc-handlers/shared-pure", () => ({
	getPushMessage: vi.fn(() => null),
	buildCmdScript: vi.fn(() => "script"),
	writeLaunchScript: vi.fn(),
	generatedScriptLaunch: vi.fn((script: string) => ({ executable: "/bin/bash", argv: [script] })),
	log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("../rpc-handlers/tmux-pty/task-launch", () => ({
	launchTaskPty: vi.fn(async () => undefined),
	ensureAgentTrust: vi.fn(),
	applyAgentHooksToCommand: vi.fn(async (_wt: string, _base: string, cmd: string) => cmd),
	notifyStaleAccountDropped: vi.fn(),
}));
vi.mock("../rpc-handlers/tmux-pty/task-state", () => ({
	findTaskAcrossProjects: vi.fn(),
	markTerminalAttached: vi.fn(),
	wakeIfHibernated: vi.fn(),
}));

import * as data from "../data";
import * as agents from "../agents";
import { effectiveClaudeConfigDir } from "../agent-accounts";
import { claudeConfigDirHasSession } from "../agent-transcripts";
import { chooseTaskCodexConversations } from "../codex-task-selection";
import { launchTaskPty } from "../rpc-handlers/tmux-pty/task-launch";
import { getPushMessage } from "../rpc-handlers/shared-pure";
import { findTaskAcrossProjects, wakeIfHibernated } from "../rpc-handlers/tmux-pty/task-state";
import { claudeResumePickTarget, resumeTaskSession } from "../rpc-handlers/tmux-pty/resume";
import { log } from "../rpc-handlers/shared-pure";
import { resolveResumableSessionIds } from "../agent-transcripts";
import { taskTerminalBackendIdentity } from "../task-terminal-backend";
import { taskMainAgentLiveness } from "../scheduled-message-author";
import { openTaskPaneInNamedWindow } from "../task-aux-panes";
import { splitAgentColumnPane } from "../agent-column";
import * as pty from "../pty-server";
import { tmux } from "../tmux";

const project = { id: "p1", name: "P", path: "/repo" } as Project;
const claudePane: PaneSessionEntry = { main: true, agentCmd: "claude", agentId: "builtin-claude", configId: "c", sessionId: "s-claude", accountId: "acct-old" };
const codexPane: PaneSessionEntry = { agentCmd: "codex", agentId: "builtin-codex", configId: "x", sessionId: "s-codex", accountId: "codex-acct" };

function arrange(panes: PaneSessionEntry[], extra: Partial<Task> = {}): Task {
	const task = { id: "t1", seq: 3, status: "in-progress", worktreePath: "/wt", hibernated: true, sessionState: { panes }, ...extra } as Task;
	vi.mocked(findTaskAcrossProjects).mockResolvedValue({ task, project } as never);
	vi.mocked(data.getTask).mockResolvedValue(task);
	return task;
}

const launchedAccount = () => (vi.mocked(launchTaskPty).mock.calls[0][7] as { accountId?: string | null }).accountId;

beforeEach(() => {
	vi.clearAllMocks();
	vi.mocked(taskTerminalBackendIdentity).mockReturnValue("tmux");
	vi.mocked(claudeConfigDirHasSession).mockReturnValue(true);
	vi.mocked(chooseTaskCodexConversations).mockResolvedValue(new Map());
	vi.mocked(agents.claudeLaunchKeepsProjectFolder).mockReturnValue(false);
});

describe("resume clears the agent-exited mark", () => {
	const FLAG = "2026-11-13T10:00:00.000Z";
	// Runs the mutator against the current row, like the real read-modify-write under the lock.
	function currentRow(row: Task) {
		vi.mocked(data.updateTaskWith).mockImplementation((async (_p: unknown, _id: string, mutator: (t: Task) => { updates: Partial<Task> }) => {
			const { updates } = await mutator(row);
			return { task: { ...row, ...updates }, result: null };
		}) as never);
	}

	it("clears the flag on the current row and pushes the update", async () => {
		const push = vi.fn();
		vi.mocked(getPushMessage).mockReturnValue(push as never);
		const task = arrange([claudePane], { agentExitedAt: FLAG });
		currentRow(task);
		await resumeTaskSession("t1");
		expect(data.updateTaskWith).toHaveBeenCalledTimes(1);
		expect(push).toHaveBeenCalledWith("taskUpdated", expect.objectContaining({ projectId: "p1", task: expect.not.objectContaining({ agentExitedAt: FLAG }) }));
	});

	it("decides on the current row, not on the snapshot loaded at the start", async () => {
		const push = vi.fn();
		vi.mocked(getPushMessage).mockReturnValue(push as never);
		const task = arrange([claudePane], { agentExitedAt: FLAG });
		currentRow({ ...task, agentExitedAt: undefined });
		await resumeTaskSession("t1");
		expect(push).not.toHaveBeenCalledWith("taskUpdated", expect.anything());
	});

	it("does not fail a successful relaunch when the clear throws", async () => {
		const task = arrange([claudePane], { agentExitedAt: FLAG });
		vi.mocked(data.updateTaskWith).mockRejectedValue(new Error("disk full"));
		await expect(resumeTaskSession("t1")).resolves.toMatchObject({ kind: "resumed" });
		expect(task.agentExitedAt).toBe(FLAG);
	});
});

describe("resume of a foreign-code task", () => {
	const launchOptions = async (extra: Partial<Task>) => {
		vi.mocked(agents.resolveCommandForAgent).mockClear();
		arrange([codexPane, { ...claudePane, main: false, sessionId: "s-extra" }], extra);
		vi.mocked(chooseTaskCodexConversations).mockResolvedValue(new Map([[0, { sessionId: "s-codex", codexHome: "/codex-home" }]]) as never);
		await resumeTaskSession("t1");
		return vi.mocked(agents.resolveCommandForAgent).mock.calls[0][3];
	};

	it("tells the launch so, and leaves it out for an ordinary task", async () => {
		expect(await launchOptions({ foreignCode: true })).toMatchObject({ foreignCode: true });
		expect(await launchOptions({})).not.toHaveProperty("foreignCode");
	});
});

describe("resume with an account override", () => {
	it("keeps every pane's saved account when no override is given", async () => {
		arrange([claudePane]);
		await resumeTaskSession("t1");
		expect(launchedAccount()).toBe("acct-old");
		expect(effectiveClaudeConfigDir).not.toHaveBeenCalled();
		expect(vi.mocked(data.updateTask).mock.calls.some((call) => "accountId" in call[2])).toBe(false);
	});

	it("launches the Claude main pane on the chosen account and pins it on the task", async () => {
		arrange([claudePane]);
		const outcome = await resumeTaskSession("t1", { accountId: "acct-new" });
		expect(launchedAccount()).toBe("acct-new");
		expect(data.updateTask).toHaveBeenCalledWith(project, "t1", { accountId: "acct-new" });
		expect(outcome).toMatchObject({ kind: "resumed", result: { panes: [expect.objectContaining({ accountId: "acct-new" })] } });
	});

	it("checks the system login's own folder when null is chosen", async () => {
		arrange([claudePane]);
		await resumeTaskSession("t1", { accountId: null });
		expect(claudeConfigDirHasSession).toHaveBeenCalledWith("/home/u/.claude", "s-claude");
		expect(launchedAccount()).toBeNull();
	});

	it("moves an extra Claude pane too but leaves a Codex pane on its own home", async () => {
		const extraClaude = { ...claudePane, main: false, sessionId: "s-extra" };
		arrange([codexPane, extraClaude]);
		vi.mocked(chooseTaskCodexConversations).mockResolvedValue(new Map([[0, { sessionId: "s-codex", codexHome: "/codex-home" }]]) as never);
		await resumeTaskSession("t1", { accountId: "acct-new" });
		expect(launchedAccount()).toBe("codex-acct");
		const extraOpts = vi.mocked(agents.resolveCommandForAgent).mock.calls[0][3];
		expect(extraOpts).toMatchObject({ accountId: "acct-new" });
		expect(vi.mocked(data.updateTask).mock.calls.some((call) => "accountId" in call[2])).toBe(false);
	});

	it("refuses, before waking anything, an account that cannot see the conversation — keeping its folder out of the message", async () => {
		arrange([claudePane]);
		vi.mocked(claudeConfigDirHasSession).mockReturnValue(false);
		const err = await resumeTaskSession("t1", { accountId: "acct-split" }).catch((e: Error) => e);
		expect(err).toMatchObject({ reason: "account-cannot-see-conversation" });
		// The refusal reaches toasts and other agents.
		expect((err as Error).message).not.toContain("/accounts/acct-split");
		expect(claudeConfigDirHasSession).toHaveBeenCalledWith("/accounts/acct-split", "s-claude");
		expect(wakeIfHibernated).not.toHaveBeenCalled();
		expect(launchTaskPty).not.toHaveBeenCalled();
	});

	it("accepts the project folder's own login when the conversation lives there, for a saved id or a --continue pane", async () => {
		arrange([{ ...claudePane, accountId: undefined }]);
		vi.mocked(claudeConfigDirHasSession).mockReturnValue(false);
		vi.mocked(agents.claudeLaunchKeepsProjectFolder).mockReturnValue(true);
		await resumeTaskSession("t1", { accountId: "acct-project-login" });
		expect(agents.claudeLaunchKeepsProjectFolder).toHaveBeenCalledWith("acct-project-login", expect.objectContaining({ resume: true, sessionId: "s-claude", worktreePath: "/wt" }));
		expect(launchedAccount()).toBe("acct-project-login");

		vi.mocked(launchTaskPty).mockClear();
		arrange([{ ...claudePane, sessionId: null, accountId: undefined }]);
		vi.mocked(resolveResumableSessionIds).mockReturnValueOnce([{ sessionId: null, substituted: false, startFresh: false, verified: false }]);
		vi.mocked(agents.claudeLaunchKeepsProjectFolder).mockReturnValue(true);
		await resumeTaskSession("t1", { accountId: "acct-project-login" });
		expect(agents.claudeLaunchKeepsProjectFolder).toHaveBeenCalledWith("acct-project-login", expect.objectContaining({ resume: true, sessionId: undefined }));
		expect(launchedAccount()).toBe("acct-project-login");
	});

	it("treats a re-pick of the pane's own account as no switch", async () => {
		const task = arrange([{ ...claudePane, sessionId: null }]);
		vi.mocked(resolveResumableSessionIds).mockReturnValueOnce([{ sessionId: null, substituted: false, startFresh: false, verified: false }]);
		await resumeTaskSession("t1", { accountId: "acct-old" });
		expect(launchedAccount()).toBe("acct-old");
		expect(data.updateTask).not.toHaveBeenCalledWith(project, task.id, { accountId: "acct-old" });
	});

	it("refuses Auto, a Codex-only task, and an account that cannot launch (with its own reason) as a resume account", async () => {
		const invalid: Array<[string, PaneSessionEntry[]]> = [["auto", [claudePane]], ["acct-new", [codexPane]]];
		for (const [accountId, panes] of invalid) {
			arrange([...panes]);
			await expect(resumeTaskSession("t1", { accountId }), accountId).rejects.toMatchObject({ reason: "account-invalid" });
		}
		expect(launchTaskPty).not.toHaveBeenCalled();

		arrange([claudePane]);
		vi.mocked(effectiveClaudeConfigDir).mockImplementationOnce(() => { throw new Error("Unknown Claude account: nope"); });
		await expect(resumeTaskSession("t1", { accountId: "nope" })).rejects.toMatchObject({ reason: "account-invalid", message: "Unknown Claude account: nope" });
		expect(wakeIfHibernated).not.toHaveBeenCalled();
	});

	it("refuses a Claude pane with no conversation id: --continue would open the other account's latest, even onto the project login", async () => {
		arrange([{ ...claudePane, sessionId: null }]);
		vi.mocked(resolveResumableSessionIds).mockReturnValueOnce([{ sessionId: null, substituted: false, startFresh: false, verified: false }]);
		await expect(resumeTaskSession("t1", { accountId: "acct-new" })).rejects.toMatchObject({ reason: "account-cannot-see-conversation" });
		expect(launchTaskPty).not.toHaveBeenCalled();

		vi.mocked(resolveResumableSessionIds).mockReturnValueOnce([{ sessionId: null, substituted: false, startFresh: false, verified: false }]);
		vi.mocked(agents.claudeLaunchKeepsProjectFolder).mockReturnValue(true);
		await expect(resumeTaskSession("t1", { accountId: "acct-project-login" })).rejects.toMatchObject({ reason: "account-cannot-see-conversation" });
	});

	it("judges only the main pane on the native backend, which relaunches nothing else", async () => {
		vi.mocked(taskTerminalBackendIdentity).mockReturnValue("native");
		arrange([claudePane, { ...claudePane, main: false, sessionId: "s-parked" }]);
		vi.mocked(claudeConfigDirHasSession).mockImplementation((_dir, id) => id === "s-claude");
		await resumeTaskSession("t1", { accountId: "acct-new" });
		expect(launchedAccount()).toBe("acct-new");
	});

	it("refuses to join a resume already running instead of dropping the account pick", async () => {
		arrange([claudePane]);
		let release!: () => void;
		vi.mocked(launchTaskPty).mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve(undefined); }));
		const first = resumeTaskSession("t1");
		await vi.waitFor(() => expect(launchTaskPty).toHaveBeenCalled());
		await expect(resumeTaskSession("t1", { accountId: "acct-new" })).rejects.toThrow("already running");
		release();
		await first;
	});
});

describe("resume of an extra pane opened with --window", () => {
	it("reopens it in its named window and keeps the window on the saved entry, while an entry without one still splits", async () => {
		const tabPane = { ...claudePane, main: false, sessionId: "s-tab", window: "Agents", paneId: "%old" };
		const splitPane = { ...claudePane, main: false, sessionId: "s-split", paneId: "%old2" };
		const task = arrange([codexPane, tabPane, splitPane]);
		vi.mocked(data.getTask).mockResolvedValue(task);
		const lockedWrites: Array<Partial<Task>> = [];
		vi.mocked(data.updateTaskWith).mockImplementation((async (_p: unknown, _id: string, mutator: (current: Task) => Promise<{ updates: Partial<Task>; result: unknown }> | { updates: Partial<Task>; result: unknown }) => {
			const { updates, result } = await mutator(task);
			lockedWrites.push(updates);
			return { task, result };
		}) as never);
		await resumeTaskSession("t1");
		expect(openTaskPaneInNamedWindow).toHaveBeenCalledTimes(1);
		expect(openTaskPaneInNamedWindow).toHaveBeenCalledWith(expect.objectContaining({ windowName: "Agents", cwd: "/wt", tmuxCommand: expect.stringMatching(/^bash ".*resume-pane-1\.sh"$/) }));
		expect(splitAgentColumnPane).toHaveBeenCalledTimes(1);
		// The surviving session may not have been reattached since a restart: hooks first, once.
		expect(pty.installPaneExitedHooks).toHaveBeenCalledTimes(1);
		expect(pty.installPaneExitedHooks).toHaveBeenCalledWith("dev3-t1", expect.any(String));
		expect(vi.mocked(pty.installPaneExitedHooks).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(openTaskPaneInNamedWindow).mock.invocationCallOrder[0]);
		expect(pty.refreshStalePaneExitedHooks).toHaveBeenCalledTimes(1);
		expect(pty.refreshStalePaneExitedHooks).toHaveBeenCalledWith(expect.any(String), "dev3-t1");
		const saved = lockedWrites.find((updates) => updates.sessionState)!.sessionState!.panes;
		expect(saved[1]).toMatchObject({ paneId: "%30", window: "Agents" });
		expect(saved[2]).toMatchObject({ paneId: "%2" });
		expect(saved[2]).not.toHaveProperty("window");
	});
});

describe("a window pane that was not created", () => {
	const tabPane = { ...claudePane, main: false, sessionId: "s-tab", window: "Agents", paneId: "%old" };

	async function resumeWithoutWindowPane(restart?: "always") {
		const task = arrange([codexPane, tabPane], { hibernated: false });
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(openTaskPaneInNamedWindow).mockResolvedValueOnce({ backend: "tmux", paneId: "" } as never);
		// The old terminal is alive until the restart kills it; the relaunch brings a new one up.
		let alive = true;
		vi.mocked(pty.tmuxSessionExists).mockImplementation(async () => alive);
		if (restart) {
			vi.mocked(tmux.killSession).mockImplementationOnce((async () => { alive = false; }) as never);
			vi.mocked(launchTaskPty).mockImplementationOnce((async () => { alive = true; }) as never);
		}
		try {
			return await resumeTaskSession("t1", restart ? { restart } : {});
		} finally {
			vi.mocked(pty.tmuxSessionExists).mockImplementation(async () => true);
		}
	}

	it("fails the pane of a user restart, which must restore everything it stops", async () => {
		const outcome = await resumeWithoutWindowPane("always");
		expect(outcome).toMatchObject({ kind: "resumed", result: { panes: [expect.anything(), expect.objectContaining({ status: "failed", detail: expect.stringContaining("The agent pane was not created.") })] } });
	});

	it("fails the pane of a plain resume too, so no pane is reported resumed without an id to record", async () => {
		const outcome = await resumeWithoutWindowPane();
		expect(outcome).toMatchObject({ kind: "resumed", result: { panes: [expect.anything(), expect.objectContaining({ status: "failed", paneId: null, detail: expect.stringContaining("The agent pane was not created.") })] } });
	});
});

describe("resume writes each restored extra onto its own saved entry", () => {
	const agyPane = { agentCmd: "agy", agentId: "builtin-agy", configId: "agy-default", sessionId: null } as const;
	const extra = (sessionId: string): PaneSessionEntry => ({ ...claudePane, main: false, sessionId, paneId: "%old" });
	const noReport = { substituted: false, startFresh: false, verified: true };

	/** One row that both the unlocked and the locked writers change, like the real task file. */
	function liveRow(task: Task) {
		const row = { ...task } as Task;
		vi.mocked(data.updateTask).mockImplementation((async (_p: unknown, _id: string, updates: Partial<Task>) => Object.assign(row, updates)) as never);
		vi.mocked(data.updateTaskWith).mockImplementation((async (_p: unknown, _id: string, mutator: (t: Task) => { updates: Partial<Task>; result: unknown }) => {
			const { updates, result } = await mutator(row);
			Object.assign(row, updates);
			return { task: row, result };
		}) as never);
		return row;
	}

	it("a main and an extra of one agent that both carry no conversation id: the main is left alone", async () => {
		const row = liveRow(arrange([{ ...agyPane, main: true, paneId: "%5" }, { ...agyPane, main: false, paneId: "%old" }]));
		await resumeTaskSession("t1");
		const [main, restored] = row.sessionState!.panes;
		expect(main).toMatchObject({ main: true, paneId: "%5" });
		expect(restored).toMatchObject({ paneId: "%2" });
		expect(restored.parked).toBeUndefined();
	});

	it("a keep-alive restart stores the new pane, the id it resumes on and no parking for a substituted and a fresh-session extra", async () => {
		const row = liveRow(arrange([{ ...claudePane, paneId: "%5" }, extra("s-old"), extra("s-dup")], { hibernated: false }));
		vi.mocked(resolveResumableSessionIds).mockReturnValueOnce([
			{ sessionId: "s-claude", ...noReport },
			{ sessionId: "s-new", substituted: true, startFresh: false, verified: true },
			{ sessionId: null, substituted: false, startFresh: true, verified: true },
		]);
		vi.mocked(taskMainAgentLiveness).mockResolvedValue("exited");
		let alive = true;
		vi.mocked(pty.tmuxSessionExists).mockImplementation(async () => alive);
		vi.mocked(tmux.killSession).mockImplementationOnce((async () => { alive = false; }) as never);
		vi.mocked(launchTaskPty).mockImplementationOnce((async () => { alive = true; }) as never);
		vi.mocked(splitAgentColumnPane).mockResolvedValueOnce({ backend: "tmux", paneId: "%11" } as never).mockResolvedValueOnce({ backend: "tmux", paneId: "%12" } as never);
		try {
			await resumeTaskSession("t1", { restart: "if-exited" });
		} finally {
			vi.mocked(pty.tmuxSessionExists).mockImplementation(async () => true);
		}
		const [, substituted, fresh] = row.sessionState!.panes;
		expect(substituted).toMatchObject({ paneId: "%11", sessionId: "s-new" });
		expect(substituted.parked).toBeUndefined();
		expect(fresh).toMatchObject({ paneId: "%12", sessionId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
		expect(fresh.parked).toBeUndefined();
	});
});

describe("claudeResumePickTarget", () => {
	it("names the conversation the resume heals to, not the stale saved one, and logs nothing", () => {
		vi.mocked(resolveResumableSessionIds).mockReturnValueOnce([
			{ sessionId: "s-codex", substituted: false, startFresh: false, verified: true },
			{ sessionId: "s-newest", substituted: true, startFresh: false, verified: true },
		] as never);
		const task = arrange([codexPane, { ...claudePane, main: false, sessionId: "s-stale" }]);
		expect(claudeResumePickTarget(project, task)).toEqual({ sessionId: "s-newest", agentLatest: false, savedAccountId: "acct-old" });
		expect(log.warn).not.toHaveBeenCalled();

		// A pane the harness resumes with --continue, and the account it ran on.
		vi.mocked(resolveResumableSessionIds).mockReturnValueOnce([{ sessionId: null, substituted: false, startFresh: false, verified: false }] as never);
		const latest = arrange([{ ...claudePane, sessionId: null, accountId: undefined }]);
		expect(claudeResumePickTarget(project, latest)).toEqual({ sessionId: null, agentLatest: true, savedAccountId: undefined });
	});

	it("names no conversation for a pane that starts over, and is null when no saved pane runs Claude", () => {
		vi.mocked(resolveResumableSessionIds).mockReturnValueOnce([{ sessionId: null, substituted: false, startFresh: true, verified: false }] as never);
		expect(claudeResumePickTarget(project, arrange([claudePane]))).toEqual({ sessionId: null, agentLatest: false, savedAccountId: "acct-old" });
		expect(claudeResumePickTarget(project, arrange([codexPane]))).toBeNull();
	});

	it("lets the main pane adopt an orphan only in a folder the task owns, never a sibling task's in a shared one", () => {
		const lastResolvedPanes = () => vi.mocked(resolveResumableSessionIds).mock.lastCall![1];
		const mainPaneAdoptsOrphan = () => lastResolvedPanes()[0].adoptsOrphan;
		claudeResumePickTarget(project, arrange([claudePane]));
		expect(mainPaneAdoptsOrphan()).toBe(true);
		claudeResumePickTarget({ ...project, gitWorkflow: false } as Project, arrange([claudePane]));
		expect(mainPaneAdoptsOrphan()).toBe(false);
	});

	it("runs the hook preflight once even when several saved panes have a window", async () => {
		const tabs = [1, 2].map((n) => ({ ...claudePane, main: false, sessionId: `s-tab${n}`, window: `Tab${n}`, paneId: `%old${n}` }));
		const task = arrange([codexPane, ...tabs]);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(pty.installPaneExitedHooks).mockClear();
		vi.mocked(pty.refreshStalePaneExitedHooks).mockClear();
		await resumeTaskSession("t1");
		expect(openTaskPaneInNamedWindow).toHaveBeenCalledTimes(2);
		expect(pty.installPaneExitedHooks).toHaveBeenCalledTimes(1);
		expect(pty.refreshStalePaneExitedHooks).toHaveBeenCalledTimes(1);
	});
});
