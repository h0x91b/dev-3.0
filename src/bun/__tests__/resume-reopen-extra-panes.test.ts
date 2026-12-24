import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startAutoClock } from "../../../test-auto-clock";
import type { PaneSessionEntry, Project, Task } from "../../shared/types";

const restoreWindowSizing = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../data", () => ({ updateTask: vi.fn(), getTask: vi.fn(), updateTaskWith: vi.fn() }));
vi.mock("../pty-server", () => ({
	hasSession: vi.fn(() => false),
	destroySessionAwaited: vi.fn(),
	tmuxSessionExists: vi.fn(async () => true),
	listPaneIds: vi.fn(async () => ["%1"]),
	getPtyPort: vi.fn(() => 9999),
	installPaneHooks: vi.fn(async () => {}),
	refreshStalePaneHooks: vi.fn(async () => {}),
}));
vi.mock("../agents", () => ({
	isClaudeCommand: vi.fn((cmd: string) => cmd === "claude"),
	getAllAgents: vi.fn(async () => [
		{ id: "builtin-claude", baseCommand: "claude", configurations: [] },
		{ id: "builtin-codex", baseCommand: "codex", configurations: [] },
		{ id: "builtin-agy", baseCommand: "agy", configurations: [] },
	]),
	findConfig: vi.fn(() => undefined),
	resolveCommandForAgent: vi.fn(async (agentId: string) => ({ command: `${agentId} --resume`, extraEnv: {} })),
	buildResumeCommand: vi.fn(() => "claude --resume"),
	claudeLaunchKeepsProjectFolder: vi.fn(() => false),
	getAllAgentsWithStoreState: vi.fn(),
}));
vi.mock("../account-router", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../account-router")>();
	return { ...actual, releaseAccountReservation: vi.fn(actual.releaseAccountReservation) };
});
vi.mock("../agent-accounts", () => ({
	codexAccountIdForHome: vi.fn(() => "codex-acct"),
	defaultAccountPaths: vi.fn(() => ({ claudeHome: "/home/u/.claude" })),
	getActiveClaudeConfigDir: vi.fn(async (id: string | null) => (id ? `/accounts/${id}` : null)),
}));
vi.mock("../agent-transcripts", () => ({
	resolveResumableSessionIds: vi.fn((_wt: string, panes: Array<{ sessionId: string | null }>) =>
		panes.map((p) => ({ sessionId: p.sessionId, substituted: false, startFresh: false, verified: true }))),
	claudeConfigDirHasSession: vi.fn(() => true),
}));
vi.mock("../codex-task-selection", () => ({
	CodexSelectionRefusal: class extends Error {
		constructor(readonly kind: string, message: string) {
			super(message);
		}
	},
	chooseTaskCodexConversations: vi.fn(async () => new Map()),
	claimCodexChoices: vi.fn(async () => undefined),
	isCodexPane: vi.fn((pane: { agentCmd: string }) => pane.agentCmd === "codex"),
}));
const openCode = vi.hoisted(() => ({ prepared: 0 }));
vi.mock("../opencode-server", () => ({
	prepareOpenCodeLaunch: vi.fn(async () => {
		const sessionId = `ses_${++openCode.prepared}`;
		return { command: `opencode --session ${sessionId}`, sessionId, passwordEnv: { OPENCODE_PASSWORD: "private" } };
	}),
	stopOpenCodeServer: vi.fn(async () => undefined),
	stopOpenCodeServers: vi.fn(async () => undefined),
	writeOpenCodeLaunchScript: vi.fn(async () => undefined),
}));
vi.mock("../artifact-template", () => ({ ensureArtifactTemplateEnv: vi.fn(() => ({})) }));
vi.mock("../repo-config", () => ({ resolveProjectEnv: vi.fn(async () => ({})) }));
vi.mock("../ops-worktree", () => ({ resolveLaunchProject: vi.fn(async (p: Project) => p), rootProjectFor: vi.fn((p: Project) => p) }));
vi.mock("../tmux", () => ({
	DEFAULT_TMUX_SOCKET: "dev3",
	PANE_START_COMMAND_FORMAT: "start-command-format",
	taskSessionName: (id: string) => `dev3-${id}`,
	tmux: { listPanes: vi.fn(async () => []), killPane: vi.fn(async () => undefined), killSession: vi.fn(async () => undefined) },
}));
vi.mock("../launch-script-paths", () => ({
	launchRunScriptPath: vi.fn((taskId: string) => `/tmp/${taskId}-run.sh`),
	setupAgentScriptPath: vi.fn((taskId: string) => `/tmp/${taskId}-cmd.sh`),
}));
vi.mock("../temp-paths", () => ({ dev3TaskTempPath: (_id: string, name: string) => `/tmp/${name}` }));
vi.mock("../task-aux-panes", () => ({ openTaskPaneInNamedWindow: vi.fn(async () => ({ backend: "tmux", paneId: "%30" })) }));
vi.mock("../task-terminal-backend", () => ({ taskTerminalBackendIdentity: vi.fn(() => "tmux") }));
vi.mock("../native-task-panes", () => ({ nativeTaskPaneCommandsStrict: vi.fn(), nativeTaskPanesAlive: vi.fn(), stopNativeTaskPanes: vi.fn() }));
vi.mock("../task-workspace-guard", () => ({ assertTaskWorkspacePresent: vi.fn() }));
vi.mock("../scheduled-message-author", () => ({ taskMainAgentLiveness: vi.fn(), taskLeftWithIdleShells: vi.fn(async () => false) }));
vi.mock("../extra-agent-split", () => ({
	splitExtraAgentPane: vi.fn(async () => ({ backend: "tmux", paneId: "%2" })),
	giveWindowRoom: vi.fn(async () => restoreWindowSizing),
}));
vi.mock("../main-half-layout", () => ({
	reapplyMainHalfLayout: vi.fn(async (_task: unknown, _socket: string, leave?: () => Promise<unknown>) => leave?.()),
}));
vi.mock("../rpc-handlers/shared-pure", () => ({
	getPushMessage: vi.fn(() => null),
	buildCmdScript: vi.fn(() => "script"),
	writeLaunchScript: vi.fn(),
	generatedScriptLaunch: vi.fn((script: string) => ({ executable: "/bin/bash", argv: [script] })),
	log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("../rpc-handlers/shared", () => ({ pushCliAttention: vi.fn() }));
vi.mock("../rpc-handlers/tmux-pty/task-launch", () => ({
	launchTaskPty: vi.fn(async () => undefined),
	ensureAgentTrust: vi.fn(),
	applyAgentHooksToCommand: vi.fn(async (_wt: string, _base: string, cmd: string) => cmd),
	notifyStaleAccountDropped: vi.fn(),
	openCodeServerEnv: vi.fn((_project: unknown, _task: unknown, _worktree: string, env: Record<string, string>) => env),
}));
vi.mock("../rpc-handlers/tmux-pty/task-state", () => ({
	findTaskAcrossProjects: vi.fn(),
	markTerminalAttached: vi.fn(),
	wakeIfHibernated: vi.fn(),
}));

import * as data from "../data";
import * as agents from "../agents";
import { NoEligibleAccountError, releaseAccountReservation } from "../account-router";
import { chooseTaskCodexConversations, CodexSelectionRefusal } from "../codex-task-selection";
import { agentOfLegacyPane, resolveResumeTargets, restoreReopenedExtraPanes, savedAgentVerdict } from "../rpc-handlers/tmux-pty/resume";
import { buildCmdScript, log } from "../rpc-handlers/shared-pure";
import { pushCliAttention } from "../rpc-handlers/shared";
import { ensureAgentTrust } from "../rpc-handlers/tmux-pty/task-launch";
import { resolveResumableSessionIds } from "../agent-transcripts";
import { taskTerminalBackendIdentity } from "../task-terminal-backend";
import { splitExtraAgentPane } from "../extra-agent-split";
import { reapplyMainHalfLayout } from "../main-half-layout";
import * as pty from "../pty-server";
import { beginSetupRestore, cancelSetupRestore } from "../rpc-handlers/tmux-pty/setup-restore-gate";
import { tmux } from "../tmux";
import { stopOpenCodeServer } from "../opencode-server";
import { findTaskAcrossProjects } from "../rpc-handlers/tmux-pty/task-state";


const project = { id: "p1", name: "P", path: "/repo" } as Project;
const S1 = "s-claude";
const S2 = "s-codex";
const S3 = "s-agy";
const claudeMain: PaneSessionEntry = { main: true, agentCmd: "claude", agentId: "builtin-claude", configId: "opus", sessionId: S1, accountId: "acct-1" };
const codexExtra: PaneSessionEntry = { main: false, agentCmd: "codex", agentId: "builtin-codex", configId: "codex-default", sessionId: S2, accountId: "codex-acct" };
const agyExtra: PaneSessionEntry = { main: false, agentCmd: "agy", agentId: "builtin-agy", configId: "agy-default", sessionId: S3 };

const task = { id: "t1", projectId: "p1", seq: 482, status: "in-progress", worktreePath: "/wt", title: "T", agentId: "builtin-agy", configId: "agy-default" } as Task;

let saved: PaneSessionEntry[] = [];
let savedTask: Partial<Task> = {};
const savedPanes = () => saved;

async function reopenExtras(panes: PaneSessionEntry[], options: Parameters<typeof restoreReopenedExtraPanes>[5] = {}, persisted: { mainPaneId?: string; setupFailedExitCode?: number; setupFailedAgentRunning?: boolean } = {}) {
	saved = panes.map((pane, i) => ({ ...pane, paneId: i === 0 ? persisted.mainPaneId ?? null : null }));
	savedTask = persisted.setupFailedExitCode ? { setupFailedExitCode: persisted.setupFailedExitCode, setupFailedAgentRunning: persisted.setupFailedAgentRunning } : {};
	const targets = resolveResumeTargets(project, { ...task, sessionState: { panes } } as Task, panes);
	await restoreReopenedExtraPanes(project, { ...task, sessionState: { panes } } as Task, "/wt", panes, targets, options);
}

const setupPane = { paneId: "%0", startCommand: "bash /tmp/t1-run.sh" };
const mainAgentPane = (paneId: string) => ({ paneId, startCommand: "bash /tmp/t1-cmd.sh" });

const launchedAgents = () => vi.mocked(agents.resolveCommandForAgent).mock.calls.map((call) => call[0]);
const launchedSessionIds = () => vi.mocked(agents.resolveCommandForAgent).mock.calls.map((call) => call[3]?.sessionId);

beforeEach(() => {
	vi.clearAllMocks();
	// Ids queued by an earlier case and never used must not reach the next one.
	vi.mocked(splitExtraAgentPane).mockReset().mockResolvedValue({ backend: "tmux", paneId: "%2" } as never);
	saved = [];
	savedTask = {};
	vi.mocked(pty.listPaneIds).mockResolvedValue(["%1"]);
	vi.mocked(pty.tmuxSessionExists).mockResolvedValue(true);
	vi.mocked(tmux.listPanes).mockResolvedValue([] as never);
	vi.mocked(data.getTask).mockImplementation((async () => ({ ...task, ...savedTask, sessionState: { panes: saved } })) as never);
	vi.mocked(data.updateTaskWith).mockImplementation((async (_p: unknown, _id: string, mutator: (current: Task) => Promise<{ updates: Partial<Task>; result: unknown }> | { updates: Partial<Task>; result: unknown }) => {
		const { updates, result } = await mutator({ ...task, ...savedTask, sessionState: { panes: saved } } as Task);
		if (updates.sessionState) saved = updates.sessionState.panes;
		return { task, result };
	}) as never);
	vi.mocked(taskTerminalBackendIdentity).mockReturnValue("tmux");
	vi.mocked(agents.getAllAgentsWithStoreState).mockImplementation(async () => ({ agents: await agents.getAllAgents(), storeUnreadable: false }));
	vi.mocked(chooseTaskCodexConversations).mockImplementation((async (_p: unknown, _t: unknown, panes: PaneSessionEntry[]) =>
		new Map([[0, { sessionId: panes[0].sessionId, codexHome: "/codex-home" }]])) as never);
	vi.mocked(resolveResumableSessionIds).mockImplementation(((_wt: string, panes: Array<{ sessionId: string | null }>) =>
		panes.map((p) => ({ sessionId: p.sessionId, substituted: false, startFresh: false, verified: true }))) as never);
});

describe("reopen restores the extra agents", () => {
	it("codex and agy reviewers come back in the agent column, each on its own agent and conversation", async () => {
		await reopenExtras([claudeMain, codexExtra, agyExtra]);

		expect(launchedAgents()).toEqual(["builtin-codex", "builtin-agy"]);
		expect(launchedSessionIds()).toEqual([S2, S3]);
		expect(vi.mocked(agents.resolveCommandForAgent).mock.calls[0][3]).toMatchObject({ resume: true, accountId: "codex-acct" });
		expect(splitExtraAgentPane).toHaveBeenCalledTimes(2);
		expect(savedPanes().map((pane) => [pane.agentId, pane.paneId, pane.parked])).toEqual([["builtin-claude", null, undefined], ["builtin-codex", "%2", undefined], ["builtin-agy", "%2", undefined]]);
	});

	it("a Codex extra is chosen by the reopen selection and resumes in its own home", async () => {
		await reopenExtras([claudeMain, codexExtra]);
		expect(chooseTaskCodexConversations).toHaveBeenCalledWith(project, expect.objectContaining({ worktreePath: "/wt" }), [codexExtra], "reopen", { persist: false });
		expect(vi.mocked(agents.resolveCommandForAgent).mock.calls[0][3]).toMatchObject({ sessionId: S2 });
		expect(splitExtraAgentPane).toHaveBeenCalledOnce();
		expect(vi.mocked(buildCmdScript).mock.calls[0][1]).toMatchObject({ CODEX_HOME: "/codex-home" });
		expect(vi.mocked(ensureAgentTrust).mock.calls[0][6]).toMatchObject({ CODEX_HOME: "/codex-home" });
	});

	it("a Codex extra with no recorded conversation stays saved while the others come back", async () => {
		vi.mocked(chooseTaskCodexConversations).mockRejectedValueOnce(new Error("not recorded"));
		await reopenExtras([claudeMain, codexExtra, agyExtra]);
		expect(launchedAgents()).toEqual(["builtin-agy"]);
		expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("not restored on reopen"), expect.objectContaining({ paneIndex: 1 }));
	});

	it("an extra whose conversation cannot be told by id is not restored", async () => {
		vi.mocked(resolveResumableSessionIds).mockImplementation(((_wt: string, panes: Array<{ sessionId: string | null }>) =>
			panes.map((p, i) => ({ sessionId: i === 2 ? null : p.sessionId, substituted: false, startFresh: false, verified: i !== 2 }))) as never);
		await reopenExtras([claudeMain, codexExtra, agyExtra]);
		expect(launchedAgents()).toEqual(["builtin-codex"]);
		expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("not restored on reopen"), expect.objectContaining({ paneIndex: 2 }));
	});

	it("an extra whose every conversation belongs to another pane is not restored instead of opening theirs", async () => {
		vi.mocked(resolveResumableSessionIds).mockImplementation(((_wt: string, panes: Array<{ sessionId: string | null }>) =>
			panes.map((p, i) => ({ sessionId: i === 1 ? null : p.sessionId, substituted: false, startFresh: i === 1, verified: true }))) as never);
		await reopenExtras([claudeMain, agyExtra]);
		expect(launchedAgents()).toEqual([]);
		expect(splitExtraAgentPane).not.toHaveBeenCalled();
	});

	it("an extra on an agent that cannot resume is not restored", async () => {
		await reopenExtras([claudeMain, { ...agyExtra, agentId: null, agentCmd: "my-script" }]);
		expect(splitExtraAgentPane).not.toHaveBeenCalled();
	});

	it("the native backend restores only the main pane and reads nothing else", async () => {
		vi.mocked(taskTerminalBackendIdentity).mockReturnValue("native");
		await reopenExtras([claudeMain, codexExtra, agyExtra]);
		expect(splitExtraAgentPane).not.toHaveBeenCalled();
		expect(agents.resolveCommandForAgent).not.toHaveBeenCalled();
		expect(agents.getAllAgentsWithStoreState).not.toHaveBeenCalled();
		expect(chooseTaskCodexConversations).not.toHaveBeenCalled();
		expect(log.warn).not.toHaveBeenCalled();
	});

	it("the native backend says so in a badge: only the main agent comes back", async () => {
		vi.mocked(taskTerminalBackendIdentity).mockReturnValue("native");
		await reopenExtras([claudeMain, codexExtra, agyExtra]);
		expect(vi.mocked(pushCliAttention).mock.calls.map(([payload]) => payload.reason)).toEqual(["Reopen restored 0 of 2 extra agents: the native terminal restores only the main agent."]);
	});

	it("a main with no extras on the native backend raises no badge", async () => {
		vi.mocked(taskTerminalBackendIdentity).mockReturnValue("native");
		await reopenExtras([claudeMain]);
		expect(pushCliAttention).not.toHaveBeenCalled();
	});

	it("never throws: a failing restore must not fail the preparation, and the extras are already parked", async () => {
		vi.mocked(agents.getAllAgentsWithStoreState).mockRejectedValueOnce(new Error("boom"));
		await expect(reopenExtras([claudeMain, codexExtra])).resolves.toBeUndefined();
		expect(savedPanes()[1]).toMatchObject({ paneId: null, parked: true, sessionId: S2 });
	});
});

describe("reopened extras that can never be resumed are dropped, the others stay saved", () => {
	const lostAgyId = () => vi.mocked(resolveResumableSessionIds).mockImplementation(((_wt: string, panes: Array<{ sessionId: string | null }>) =>
		panes.map((p, i) => ({ sessionId: i === 2 ? null : p.sessionId, substituted: false, startFresh: false, verified: i !== 2 }))) as never);

	it("an extra with no known conversation id is removed from the stored list while the other one comes back unparked", async () => {
		lostAgyId();
		await reopenExtras([claudeMain, codexExtra, { ...agyExtra, sessionId: null }]);
		expect(savedPanes().map((pane) => [pane.agentId, pane.paneId, pane.parked])).toEqual([["builtin-claude", null, undefined], ["builtin-codex", "%2", undefined]]);
		// Nothing is left that could make a later restart refuse for want of an id.
		expect(savedPanes().slice(1).every((pane) => !!pane.sessionId)).toBe(true);
	});

	it("an extra on an agent that cannot resume, and one whose conversations all belong to other panes, are removed too", async () => {
		await reopenExtras([claudeMain, { ...agyExtra, agentId: null, agentCmd: "my-script" }]);
		expect(savedPanes().map((pane) => pane.agentCmd)).toEqual(["claude"]);

		vi.mocked(resolveResumableSessionIds).mockImplementation(((_wt: string, panes: Array<{ sessionId: string | null }>) =>
			panes.map((p, i) => ({ sessionId: i === 1 ? null : p.sessionId, substituted: false, startFresh: i === 1, verified: true }))) as never);
		await reopenExtras([claudeMain, agyExtra]);
		expect(savedPanes().map((pane) => pane.agentCmd)).toEqual(["claude"]);
	});

	it("a Codex extra with no saved id is removed without asking the chooser; one whose chooser threw stays parked with its id", async () => {
		await reopenExtras([claudeMain, { ...codexExtra, sessionId: null }]);
		expect(savedPanes().map((pane) => pane.agentCmd)).toEqual(["claude"]);
		expect(chooseTaskCodexConversations).not.toHaveBeenCalled();

		vi.mocked(chooseTaskCodexConversations).mockRejectedValueOnce(new Error("store unreadable"));
		await reopenExtras([claudeMain, codexExtra]);
		expect(savedPanes()[1]).toMatchObject({ agentId: "builtin-codex", paneId: null, parked: true, sessionId: S2 });
	});

	it("a Codex extra whose reopen selection refuses with nothing found is removed, not parked", async () => {
		vi.mocked(chooseTaskCodexConversations).mockRejectedValueOnce(new CodexSelectionRefusal("none", "Cannot resume Codex: No Codex conversation of this task's worktree was found for this pane."));
		await reopenExtras([claudeMain, codexExtra, agyExtra]);
		expect(savedPanes().map((pane) => pane.agentId)).toEqual(["builtin-claude", "builtin-agy"]);
		expect(savedPanes().some((pane) => pane.parked)).toBe(false);
	});

	it("an ambiguous or account-mismatch refusal, like a plain store error, keeps the Codex extra parked", async () => {
		for (const refusal of [new CodexSelectionRefusal("ambiguous", "Cannot resume Codex: ambiguous"), new CodexSelectionRefusal("account-mismatch", "Cannot resume Codex: other account"), new Error("EACCES")]) {
			vi.mocked(chooseTaskCodexConversations).mockRejectedValueOnce(refusal);
			await reopenExtras([claudeMain, codexExtra]);
			expect(savedPanes()[1]).toMatchObject({ agentId: "builtin-codex", paneId: null, parked: true, sessionId: S2 });
		}
	});

	it("the badge names why a Codex extra stayed parked: another account, an ambiguous choice, or a store that could not be read", async () => {
		const causes = [
			[new CodexSelectionRefusal("account-mismatch", "other account"), "a Codex conversation belongs to another account"],
			[new CodexSelectionRefusal("ambiguous", "ambiguous"), "more than one Codex conversation could fit"],
			[new Error("EACCES"), "a Codex conversation could not be read"],
		] as const;
		for (const [refusal, cause] of causes) {
			vi.mocked(pushCliAttention).mockClear();
			vi.mocked(chooseTaskCodexConversations).mockRejectedValueOnce(refusal);
			await reopenExtras([claudeMain, codexExtra]);
			expect(vi.mocked(pushCliAttention).mock.calls[0][0].reason).toBe(`Reopen restored 0 of 1 extra agents: ${cause}. Resume Session brings back the saved ones.`);
		}
	});

	it("an extra whose saved agent no longer exists is removed, whatever its harness, and the badge says it could not be resumed", async () => {
		await reopenExtras([claudeMain, { ...codexExtra, agentId: "deleted-agent" }, agyExtra]);
		expect(savedPanes().map((pane) => pane.agentId)).toEqual(["builtin-claude", "builtin-agy"]);
		expect(chooseTaskCodexConversations).not.toHaveBeenCalled();
		expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("not restored on reopen"), expect.objectContaining({ paneIndex: 1, reason: "its agent no longer exists" }));
		expect(vi.mocked(pushCliAttention).mock.calls[0][0].reason).toBe("Reopen restored 1 of 2 extra agents: 1 could not be resumed and was dropped.");
	});

	it("an extra whose agent is missing because the agent list is unreadable stays parked", async () => {
		vi.mocked(agents.getAllAgentsWithStoreState).mockImplementationOnce(async () => ({ agents: await agents.getAllAgents(), storeUnreadable: true }));
		await reopenExtras([claudeMain, { ...agyExtra, agentId: "custom-agent" }]);
		expect(savedPanes()[1]).toMatchObject({ agentId: "custom-agent", paneId: null, parked: true });
		expect(vi.mocked(pushCliAttention).mock.calls[0][0].reason).toBe("Reopen restored 0 of 1 extra agents: the agent list could not be read. Resume Session brings back the saved ones.");
	});

	it("an extra whose saved preset is missing from an unreadable agent list stays parked, from a readable one it is restored", async () => {
		vi.mocked(agents.getAllAgentsWithStoreState).mockImplementationOnce(async () => ({ agents: await agents.getAllAgents(), storeUnreadable: true }));
		await reopenExtras([claudeMain, agyExtra]);
		expect(savedPanes()[1]).toMatchObject({ agentId: "builtin-agy", configId: "agy-default", paneId: null, parked: true });
		expect(splitExtraAgentPane).not.toHaveBeenCalled();
		await reopenExtras([claudeMain, agyExtra]);
		expect(savedPanes()[1]).toMatchObject({ agentId: "builtin-agy", paneId: "%2" });
	});

	it("every extra stays parked, never dropped, when the agent list is unreadable, even a builtin agent with its shipped preset or no agent id", async () => {
		const shipped = [{ id: "builtin-claude", baseCommand: "claude", configurations: [] }, { id: "builtin-agy", baseCommand: "agy", configurations: [{ id: "agy-default" }] }];
		vi.mocked(agents.getAllAgentsWithStoreState).mockResolvedValueOnce({ agents: shipped, storeUnreadable: true } as never);
		const legacyExtra: PaneSessionEntry = { main: false, agentCmd: "agy", agentId: null, configId: null, sessionId: S2 };
		await reopenExtras([claudeMain, agyExtra, legacyExtra]);
		expect(savedPanes().slice(1)).toMatchObject([{ agentId: "builtin-agy", paneId: null, parked: true }, { agentId: null, paneId: null, parked: true }]);
		expect(splitExtraAgentPane).not.toHaveBeenCalled();
		expect(vi.mocked(pushCliAttention).mock.calls[0][0].reason).toBe("Reopen restored 0 of 2 extra agents: the agent list could not be read. Resume Session brings back the saved ones.");
	});

	it("only the unresumable twin of one agent is dropped, never the one that has an id", async () => {
		const twinWithId: PaneSessionEntry = { ...agyExtra, sessionId: "s-agy-2" };
		const twinNoId: PaneSessionEntry = { ...agyExtra, sessionId: null };
		vi.mocked(resolveResumableSessionIds).mockImplementation(((_wt: string, panes: Array<{ sessionId: string | null }>) =>
			panes.map((p) => ({ sessionId: p.sessionId, substituted: false, startFresh: false, verified: !!p.sessionId }))) as never);
		await reopenExtras([claudeMain, twinNoId, twinWithId]);
		expect(savedPanes().slice(1).map((pane) => pane.sessionId)).toEqual(["s-agy-2"]);
	});

	it("an extra whose pane could not be created stays parked", async () => {
		vi.mocked(splitExtraAgentPane).mockRejectedValueOnce(new Error("no room"));
		await reopenExtras([claudeMain, codexExtra, agyExtra]);
		const [, failed, restored] = savedPanes();
		expect(failed).toMatchObject({ agentId: "builtin-codex", paneId: null, parked: true, sessionId: S2 });
		expect(restored).toMatchObject({ agentId: "builtin-agy", paneId: "%2" });
		expect(restored.parked).toBeUndefined();
	});

	it("every extra stays parked on the native backend", async () => {
		vi.mocked(taskTerminalBackendIdentity).mockReturnValue("native");
		await reopenExtras([claudeMain, codexExtra, agyExtra]);
		expect(savedPanes().slice(1).map((pane) => [pane.paneId, pane.parked])).toEqual([[null, true], [null, true]]);
	});

	it("every extra stays parked when the tmux session never came up", async () => {
		vi.useFakeTimers();
		try {
			vi.mocked(pty.tmuxSessionExists).mockResolvedValue(false);
			const done = reopenExtras([claudeMain, codexExtra, agyExtra]);
			await vi.advanceTimersByTimeAsync(4000);
			await done;
			expect(savedPanes().slice(1).map((pane) => [pane.paneId, pane.parked])).toEqual([[null, true], [null, true]]);
			expect(splitExtraAgentPane).not.toHaveBeenCalled();
		} finally {
			vi.mocked(pty.tmuxSessionExists).mockResolvedValue(true);
			vi.useRealTimers();
		}
	});
});

describe("reopened extras lay out in the agent column", () => {
	it("each extra splits below the previous one, and the column hangs on the persisted main agent pane", async () => {
		vi.mocked(pty.listPaneIds).mockResolvedValue(["%0", "%5"]);
		vi.mocked(splitExtraAgentPane).mockResolvedValueOnce({ backend: "tmux", paneId: "%11" } as never).mockResolvedValueOnce({ backend: "tmux", paneId: "%12" } as never);
		await reopenExtras([claudeMain, codexExtra, agyExtra], {}, { mainPaneId: "%5" });
		const calls = vi.mocked(splitExtraAgentPane).mock.calls.map((call) => call[0]);
		expect(calls.map((call) => call.mainPaneId)).toEqual(["%5", "%5"]);
		expect(calls.map((call) => call.extraPaneIds)).toEqual([[], ["%11"]]);
	});
});

describe("reopened extras with a setup script", () => {
	const wait = { timeoutMs: 60_000, pollMs: 5, maxPollMs: 5 };

	it("start only once the agent pane exists and the setup pane is gone, hung on the agent pane", async () => {
		vi.mocked(pty.listPaneIds).mockResolvedValue(["%0", "%4"]);
		// Setup alone, then the agent pane beside the still-open setup pane, then the agent alone.
		vi.mocked(tmux.listPanes).mockResolvedValueOnce([setupPane] as never).mockResolvedValueOnce([setupPane, mainAgentPane("%4")] as never).mockResolvedValue([mainAgentPane("%4")] as never);
		await reopenExtras([claudeMain, codexExtra, agyExtra], { waitForSetup: true, setupWait: wait });

		expect(splitExtraAgentPane).not.toHaveBeenCalled();
		expect(savedPanes().slice(1).map((pane) => pane.parked)).toEqual([true, true]);
		await vi.waitFor(() => expect(splitExtraAgentPane).toHaveBeenCalledTimes(2));
		expect(vi.mocked(splitExtraAgentPane).mock.calls[0][0].mainPaneId).toBe("%4");
		await vi.waitFor(() => expect(savedPanes().slice(1).map((pane) => pane.parked)).toEqual([undefined, undefined]));
	});

	it("wait while the setup pane is still open beside the agent pane, then restore anchored on the agent", async () => {
		vi.mocked(pty.listPaneIds).mockResolvedValue(["%0", "%4"]);
		vi.mocked(tmux.listPanes).mockResolvedValue([setupPane, mainAgentPane("%4")] as never);
		await reopenExtras([claudeMain, codexExtra, agyExtra], { waitForSetup: true, setupWait: wait });
		await new Promise((resolve) => setTimeout(resolve, 40));
		expect(splitExtraAgentPane).not.toHaveBeenCalled();

		vi.mocked(tmux.listPanes).mockResolvedValue([mainAgentPane("%4")] as never);
		await vi.waitFor(() => expect(splitExtraAgentPane).toHaveBeenCalledTimes(2));
		expect(vi.mocked(splitExtraAgentPane).mock.calls[0][0].mainPaneId).toBe("%4");
	});

	it("keep waiting for the setup pane to close past the agent-pane deadline, up to the overall cap", async () => {
		vi.mocked(pty.listPaneIds).mockResolvedValue(["%0", "%4"]);
		vi.mocked(tmux.listPanes).mockResolvedValue([setupPane, mainAgentPane("%4")] as never);
		await reopenExtras([claudeMain, codexExtra], { waitForSetup: true, setupWait: { timeoutMs: 20, pollMs: 5, maxPollMs: 5 } });
		await new Promise((resolve) => setTimeout(resolve, 80));
		expect(splitExtraAgentPane).not.toHaveBeenCalled();
		expect(log.warn).not.toHaveBeenCalledWith(expect.stringContaining("never came up"), expect.anything());

		vi.mocked(tmux.listPanes).mockResolvedValue([mainAgentPane("%4")] as never);
		await vi.waitFor(() => expect(splitExtraAgentPane).toHaveBeenCalledTimes(1));
	});

	it("a blocking setup still running past the agent-pane deadline keeps the wait alive, and the extras come back once the agent starts", async () => {
		vi.mocked(pty.listPaneIds).mockResolvedValue(["%0", "%4"]);
		vi.mocked(tmux.listPanes).mockResolvedValue([setupPane] as never);
		await reopenExtras([claudeMain, codexExtra], { waitForSetup: true, setupWait: { timeoutMs: 20, pollMs: 5, maxPollMs: 5 } });
		await new Promise((resolve) => setTimeout(resolve, 80));
		expect(log.warn).not.toHaveBeenCalledWith(expect.stringContaining("never came up"), expect.anything());
		expect(splitExtraAgentPane).not.toHaveBeenCalled();

		vi.mocked(tmux.listPanes).mockResolvedValue([mainAgentPane("%4")] as never);
		await vi.waitFor(() => expect(splitExtraAgentPane).toHaveBeenCalledTimes(1));
		expect(vi.mocked(splitExtraAgentPane).mock.calls[0][0].mainPaneId).toBe("%4");
		expect(pushCliAttention).not.toHaveBeenCalled();
	});

	it("a transient read error in a poll is logged and retried, not final", async () => {
		vi.mocked(pty.listPaneIds).mockResolvedValue(["%0", "%4"]);
		vi.mocked(tmux.listPanes).mockRejectedValueOnce(new Error("tmux hiccup")).mockResolvedValue([mainAgentPane("%4")] as never);
		await reopenExtras([claudeMain, codexExtra], { waitForSetup: true, setupWait: wait });
		await vi.waitFor(() => expect(splitExtraAgentPane).toHaveBeenCalledTimes(1));
		expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("retrying"), expect.objectContaining({ error: expect.stringContaining("tmux hiccup") }));
		expect(pushCliAttention).not.toHaveBeenCalled();
	});

	it("a read error from the first poll ends at the agent-pane deadline with a generic badge, the raw error only in the log", async () => {
		vi.mocked(tmux.listPanes).mockRejectedValue(new Error("tmux hiccup"));
		await reopenExtras([claudeMain, codexExtra], { waitForSetup: true, setupWait: { ...wait, timeoutMs: 20, totalMs: 60 } });
		await vi.waitFor(() => expect(pushCliAttention).toHaveBeenCalledTimes(1));
		const reason = vi.mocked(pushCliAttention).mock.calls[0][0].reason;
		expect(reason).toBe("Reopen restored 0 of 1 extra agents: the terminal could not be read. Resume Session brings back the saved ones.");
		expect(reason).not.toContain("hiccup");
		expect(splitExtraAgentPane).not.toHaveBeenCalled();
	});

	it("read errors after the panes were seen end at the overall cap as an unreadable terminal", async () => {
		vi.mocked(pty.listPaneIds).mockResolvedValue(["%0", "%4"]);
		vi.mocked(tmux.listPanes).mockResolvedValueOnce([setupPane, mainAgentPane("%4")] as never).mockRejectedValue(new Error("tmux hiccup"));
		await reopenExtras([claudeMain, codexExtra], { waitForSetup: true, setupWait: { ...wait, timeoutMs: 20, totalMs: 60 } });
		await vi.waitFor(() => expect(pushCliAttention).toHaveBeenCalledTimes(1));
		expect(vi.mocked(pushCliAttention).mock.calls[0][0].reason).toBe("Reopen restored 0 of 1 extra agents: the terminal could not be read. Resume Session brings back the saved ones.");
		expect(splitExtraAgentPane).not.toHaveBeenCalled();
	});

	it("never start when the setup script failed, and stay parked", async () => {
		vi.mocked(tmux.listPanes).mockResolvedValue([setupPane] as never);
		await reopenExtras([claudeMain, codexExtra], { waitForSetup: true, setupWait: wait }, { setupFailedExitCode: 3 });
		await vi.waitFor(() => expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("never came up"), expect.objectContaining({ reason: "the setup script failed" })));
		expect(splitExtraAgentPane).not.toHaveBeenCalled();
		expect(savedPanes()[1]).toMatchObject({ paneId: null, parked: true, sessionId: S2 });
	});

	it("give up after the timeout when neither the setup pane nor the agent pane ever shows up, and stay parked", async () => {
		vi.mocked(tmux.listPanes).mockResolvedValue([] as never);
		await reopenExtras([claudeMain, codexExtra], { waitForSetup: true, setupWait: { timeoutMs: 30, pollMs: 5, maxPollMs: 5 } });
		await vi.waitFor(() => expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("never came up"), expect.objectContaining({ reason: "the agent pane did not appear in time" })));
		expect(splitExtraAgentPane).not.toHaveBeenCalled();
		expect(savedPanes()[1]).toMatchObject({ paneId: null, parked: true });
	});

	it("stop waiting when the session is gone", async () => {
		vi.mocked(tmux.listPanes).mockResolvedValue([] as never);
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(false);
		await reopenExtras([claudeMain, codexExtra], { waitForSetup: true, setupWait: wait });
		await vi.waitFor(() => expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("never came up"), expect.objectContaining({ reason: "the session is gone" })));
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(true);
		expect(splitExtraAgentPane).not.toHaveBeenCalled();
	});

	it("give up at the overall cap while the setup script still runs, and stay parked", async () => {
		vi.mocked(pty.listPaneIds).mockResolvedValue(["%0", "%4"]);
		vi.mocked(tmux.listPanes).mockResolvedValue([setupPane, mainAgentPane("%4")] as never);
		await reopenExtras([claudeMain, codexExtra], { waitForSetup: true, setupWait: { timeoutMs: 20, totalMs: 60, pollMs: 5, maxPollMs: 10 } });
		await vi.waitFor(() => expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("never came up"), expect.objectContaining({ reason: "the setup script is still running" })));
		expect(splitExtraAgentPane).not.toHaveBeenCalled();
		expect(savedPanes()[1]).toMatchObject({ paneId: null, parked: true });
	});

	it("poll less often as the wait goes on, up to the longest gap", async () => {
		vi.useFakeTimers();
		try {
			vi.mocked(tmux.listPanes).mockResolvedValue([setupPane, mainAgentPane("%4")] as never);
			await reopenExtras([claudeMain, codexExtra], { waitForSetup: true, setupWait: { timeoutMs: 60_000, totalMs: 1000, pollMs: 100, maxPollMs: 400 } });
			await vi.advanceTimersByTimeAsync(2000);
			// Polls at 0, 100, 250, 475, 812 and 1212 ms; a fixed 100 ms gap would poll 11 times.
			expect(tmux.listPanes).toHaveBeenCalledTimes(6);
			expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("never came up"), expect.objectContaining({ reason: "the setup script is still running" }));
		} finally {
			vi.useRealTimers();
		}
	});

	it("a failed setup in parallel mode does not keep the extras back: they come back next to the running agent", async () => {
		vi.mocked(pty.listPaneIds).mockResolvedValue(["%0", "%4"]);
		vi.mocked(tmux.listPanes).mockResolvedValue([setupPane, mainAgentPane("%4")] as never);
		await reopenExtras([claudeMain, codexExtra], { waitForSetup: true, setupWait: wait }, { setupFailedExitCode: 3, setupFailedAgentRunning: true });
		await vi.waitFor(() => expect(splitExtraAgentPane).toHaveBeenCalledTimes(1));
		expect(vi.mocked(splitExtraAgentPane).mock.calls[0][0].mainPaneId).toBe("%4");
	});

	it("a failed setup in blocking mode still gives up, even with a pane of the agent's name around", async () => {
		vi.mocked(tmux.listPanes).mockResolvedValue([setupPane, mainAgentPane("%4")] as never);
		await reopenExtras([claudeMain, codexExtra], { waitForSetup: true, setupWait: wait }, { setupFailedExitCode: 3, setupFailedAgentRunning: false });
		await vi.waitFor(() => expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("never came up"), expect.objectContaining({ reason: "the setup script failed" })));
		expect(splitExtraAgentPane).not.toHaveBeenCalled();
	});

	it("do not wait on the native backend", async () => {
		vi.mocked(taskTerminalBackendIdentity).mockReturnValue("native");
		await reopenExtras([claudeMain, codexExtra], { waitForSetup: true, setupWait: wait });
		expect(tmux.listPanes).not.toHaveBeenCalled();
		expect(savedPanes()[1]).toMatchObject({ paneId: null, parked: true });
	});
});

describe("whether a saved pane's agent still exists", () => {
	const claude = { id: "builtin-claude", name: "Claude", baseCommand: "claude", configurations: [] };
	const custom = { id: "custom-claude", name: "Custom", baseCommand: "claude", configurations: [] };
	const state = (agentList: unknown[], storeUnreadable: boolean) =>
		vi.mocked(agents.getAllAgentsWithStoreState).mockResolvedValueOnce({ agents: agentList, storeUnreadable } as never);

	it("exists when a readable store lists the agent, or the pane names none", async () => {
		state([claude, custom], false);
		expect(await savedAgentVerdict("custom-claude")).toBe("exists");
		state([claude], false);
		expect(await savedAgentVerdict(null)).toBe("exists");
	});

	it("is deleted when a readable store does not list it", async () => {
		state([claude], false);
		expect(await savedAgentVerdict("custom-claude")).toBe("deleted");
	});

	it("is unknown for every saved pane when the store is unreadable: listed or not, with or without an agent", async () => {
		// The fallback list is the shipped builtins: overrides such as the OpenCode protocol live only in the stored file.
		for (const id of ["custom-claude", "builtin-claude", null]) {
			state([{ ...claude, configurations: [{ id: "shipped" }] }], true);
			expect(await savedAgentVerdict(id)).toBe("unknown");
		}
	});

	it("takes its verdict from one read of the store", async () => {
		state([claude], false);
		await savedAgentVerdict("custom-claude");
		expect(agents.getAllAgentsWithStoreState).toHaveBeenCalledTimes(1);
		expect(agents.getAllAgents).not.toHaveBeenCalled();
	});
});

describe("the agent of a pane saved without an agent id", () => {
	const claude = { id: "builtin-claude", name: "Claude", baseCommand: "claude", isDefault: true, configurations: [] };
	const codex = { id: "builtin-codex", name: "Codex", baseCommand: "codex", isDefault: true, configurations: [] };

	it("is the agent whose command the pane ran", async () => {
		vi.mocked(agents.getAllAgents).mockResolvedValueOnce([codex, claude] as never);
		expect(await agentOfLegacyPane({ agentCmd: "claude" })).toBe(claude);
	});

	it("is the agent of the same CLI family when no command matches exactly", async () => {
		const wrapper = { id: "custom-wrapper", name: "Wrapper", baseCommand: "my-claude-wrapper", agentFamily: "claude", configurations: [] };
		vi.mocked(agents.getAllAgents).mockResolvedValueOnce([codex, wrapper] as never);
		expect(await agentOfLegacyPane({ agentCmd: "claude-renamed", agentFamily: "claude" })).toBe(wrapper);
	});

	it("is none for a pane with no CLI of its own, whatever other agents opted out of a family", async () => {
		const aider = { id: "custom-aider", name: "Aider", baseCommand: "aider", agentFamily: "none", configurations: [] };
		vi.mocked(agents.getAllAgents).mockResolvedValueOnce([aider] as never);
		expect(await agentOfLegacyPane({ agentCmd: "my-script", agentFamily: "none" })).toBeNull();
		vi.mocked(agents.getAllAgents).mockResolvedValueOnce([aider] as never);
		expect(await agentOfLegacyPane({ agentCmd: "", agentFamily: undefined })).toBeNull();
	});

	it("is none when no agent runs that command", async () => {
		vi.mocked(agents.getAllAgents).mockResolvedValueOnce([codex, claude] as never);
		expect(await agentOfLegacyPane({ agentCmd: "my-script" })).toBeNull();
	});

	it("is the builtin agent when several agents run that command, whatever their order", async () => {
		const work = { id: "claude-work", name: "Work", baseCommand: "claude", configurations: [] };
		vi.mocked(agents.getAllAgents).mockResolvedValueOnce([work, claude] as never);
		expect(await agentOfLegacyPane({ agentCmd: "claude" })).toBe(claude);
	});

	it("is none when several custom agents run that command and no builtin does", async () => {
		const work = { id: "claude-work", name: "Work", baseCommand: "claude", configurations: [] };
		const home = { id: "claude-home", name: "Home", baseCommand: "claude", configurations: [] };
		vi.mocked(agents.getAllAgents).mockResolvedValueOnce([work, home] as never);
		expect(await agentOfLegacyPane({ agentCmd: "claude" })).toBeNull();
	});

	it("is none when several custom agents of one CLI family match and no builtin does", async () => {
		const a = { id: "wrapper-a", name: "A", baseCommand: "claude-a", agentFamily: "claude", configurations: [] };
		const b = { id: "wrapper-b", name: "B", baseCommand: "claude-b", agentFamily: "claude", configurations: [] };
		vi.mocked(agents.getAllAgents).mockResolvedValueOnce([a, b] as never);
		expect(await agentOfLegacyPane({ agentCmd: "claude-renamed", agentFamily: "claude" })).toBeNull();
	});
});

describe("a reopen waiting for setup gives way to anything that replaces the session", () => {
	const wait = { timeoutMs: 60_000, pollMs: 5, maxPollMs: 5 };
	const noAgentPane = [setupPane];
	const agentPane = [mainAgentPane("%4")];
	const tookOver = () => vi.mocked(log.warn).mock.calls.some(([message]) => String(message).startsWith("Extra agents stay saved"));

	it("two reopens of one task: only the second restores, the first logs and stops", async () => {
		vi.mocked(tmux.listPanes).mockResolvedValue(noAgentPane as never);
		await reopenExtras([claudeMain, codexExtra, agyExtra], { waitForSetup: true, setupWait: wait });
		await reopenExtras([claudeMain, codexExtra, agyExtra], { waitForSetup: true, setupWait: wait });
		vi.mocked(tmux.listPanes).mockResolvedValue(agentPane as never);

		await vi.waitFor(() => expect(splitExtraAgentPane).toHaveBeenCalledTimes(2));
		await vi.waitFor(() => expect(tookOver()).toBe(true));
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(splitExtraAgentPane).toHaveBeenCalledTimes(2);
	});

	it("a launch or teardown that cancels the wait stops it, even when the agent pane appears afterwards", async () => {
		vi.mocked(tmux.listPanes).mockResolvedValue(noAgentPane as never);
		await reopenExtras([claudeMain, codexExtra], { waitForSetup: true, setupWait: wait });
		cancelSetupRestore("t1");
		vi.mocked(tmux.listPanes).mockResolvedValue(agentPane as never);

		await vi.waitFor(() => expect(tookOver()).toBe(true));
		await new Promise((resolve) => setTimeout(resolve, 30));
		expect(splitExtraAgentPane).not.toHaveBeenCalled();
		expect(savedPanes()[1]).toMatchObject({ paneId: null, parked: true });
	});
});

describe("a restore never spawns into a session that was replaced under it", () => {
	const wait = { timeoutMs: 60_000, pollMs: 5, maxPollMs: 5 };
	const agentPane = [mainAgentPane("%4")];

	it("a launch that lands while the command is still being prepared stops the split", async () => {
		let release!: () => void;
		vi.mocked(agents.resolveCommandForAgent).mockImplementationOnce((() => new Promise((resolve) => { release = () => resolve({ command: "codex --resume", extraEnv: {} }); })) as never);
		vi.mocked(tmux.listPanes).mockResolvedValue(agentPane as never);
		await reopenExtras([claudeMain, codexExtra, agyExtra], { waitForSetup: true, setupWait: wait });
		await vi.waitFor(() => expect(agents.resolveCommandForAgent).toHaveBeenCalledTimes(1));

		cancelSetupRestore("t1");
		beginSetupRestore("t1");
		release();
		await new Promise((resolve) => setTimeout(resolve, 30));

		expect(splitExtraAgentPane).not.toHaveBeenCalled();
		expect(agents.resolveCommandForAgent).toHaveBeenCalledTimes(1);
		expect(savedPanes().slice(1).map((pane) => pane.parked)).toEqual([true, true]);
	});

	it("a pane split while the session was being replaced is closed again, and no further extra is split", async () => {
		vi.mocked(tmux.listPanes).mockResolvedValue(agentPane as never);
		vi.mocked(splitExtraAgentPane).mockImplementationOnce((async () => {
			cancelSetupRestore("t1");
			return { backend: "tmux", paneId: "%11" };
		}) as never);
		await reopenExtras([claudeMain, codexExtra, agyExtra], { waitForSetup: true, setupWait: wait });

		await vi.waitFor(() => expect(tmux.killPane).toHaveBeenCalledWith("%11", expect.objectContaining({ socket: "dev3" })));
		expect(splitExtraAgentPane).toHaveBeenCalledTimes(1);
		expect(savedPanes().slice(1).map((pane) => [pane.paneId, pane.parked])).toEqual([[null, true], [null, true]]);
	});
});

describe("a restore replaced half way writes nothing", () => {
	it("the first extra was split, the session was replaced while the second was prepared: the stored list is as the replacement left it", async () => {
		vi.mocked(tmux.listPanes).mockResolvedValue([mainAgentPane("%4")] as never);
		let release!: () => void;
		vi.mocked(agents.resolveCommandForAgent)
			.mockImplementationOnce((async () => ({ command: "codex --resume", extraEnv: {} })) as never)
			.mockImplementationOnce((() => new Promise((resolve) => { release = () => resolve({ command: "agy --resume", extraEnv: {} }); })) as never);
		await reopenExtras([claudeMain, codexExtra, agyExtra], { waitForSetup: true, setupWait: { timeoutMs: 60_000, pollMs: 5, maxPollMs: 5 } });
		await vi.waitFor(() => expect(splitExtraAgentPane).toHaveBeenCalledTimes(1));
		await vi.waitFor(() => expect(agents.resolveCommandForAgent).toHaveBeenCalledTimes(2));

		cancelSetupRestore("t1");
		const left = structuredClone(savedPanes());
		release();
		await new Promise((resolve) => setTimeout(resolve, 40));

		expect(splitExtraAgentPane).toHaveBeenCalledTimes(1);
		expect(savedPanes()).toEqual(left);
	});
});

describe("a replaced restore leaves no OpenCode V2 pane or server behind", () => {
	const wait = { timeoutMs: 60_000, pollMs: 5, maxPollMs: 5 };
	const v2 = (sessionId: string): PaneSessionEntry => ({ main: false, agentCmd: "opencode", agentId: "builtin-opencode", configId: "v2", agentFamily: "opencode", sessionId });
	const openCodeAgents = () => vi.mocked(agents.getAllAgentsWithStoreState).mockImplementation(async () => ({
		agents: [...(await agents.getAllAgents()), { id: "builtin-opencode", baseCommand: "opencode", configurations: [] }] as never,
		storeUnreadable: false,
	}));
	const v2Launch = () => vi.mocked(agents.resolveCommandForAgent).mockImplementation((async () => ({ command: "opencode", extraEnv: {}, openCodeLaunch: { sessionId: "", additionalArgs: [] } })) as never);
	const stopped = () => vi.mocked(stopOpenCodeServer).mock.calls.map((call) => call[1]).sort();
	afterEach(() => {
		vi.mocked(stopOpenCodeServer).mockReset().mockResolvedValue(undefined);
		vi.mocked(agents.resolveCommandForAgent).mockImplementation((async (agentId: string) => ({ command: `${agentId} --resume`, extraEnv: {} })) as never);
	});

	it("replaced while the second pane is prepared: the first pane is closed and both servers stop", async () => {
		openCodeAgents();
		v2Launch();
		vi.mocked(tmux.listPanes).mockResolvedValue([mainAgentPane("%4")] as never);
		vi.mocked(agents.resolveCommandForAgent)
			.mockImplementationOnce((async () => ({ command: "opencode", extraEnv: {}, openCodeLaunch: { sessionId: "", additionalArgs: [] } })) as never)
			.mockImplementationOnce((async () => { cancelSetupRestore("t1"); return { command: "opencode", extraEnv: {}, openCodeLaunch: { sessionId: "", additionalArgs: [] } }; }) as never);
		await reopenExtras([claudeMain, v2("ses_a"), v2("ses_b")], { waitForSetup: true, setupWait: wait });

		await vi.waitFor(() => expect(tmux.killPane).toHaveBeenCalledWith("%2", expect.objectContaining({ socket: "dev3" })));
		await vi.waitFor(() => expect(stopped()).toHaveLength(2));
		expect(splitExtraAgentPane).toHaveBeenCalledTimes(1);
		expect(savedPanes().slice(1).map((pane) => [pane.paneId, pane.parked])).toEqual([[null, true], [null, true]]);
	});

	/** The second server never stops, whatever is tried. */
	const secondServerSurvives = () => {
		openCode.prepared = 0;
		vi.mocked(stopOpenCodeServer).mockImplementation(async (_taskId, sessionId) => { if (sessionId === "ses_2") throw new Error("process group still alive"); });
	};

	it("replaced while the second pane is split and its server cannot stop: the first pane is still closed and its server stop attempted", async () => {
		openCodeAgents();
		v2Launch();
		secondServerSurvives();
		vi.mocked(tmux.listPanes).mockResolvedValue([mainAgentPane("%4")] as never);
		vi.mocked(splitExtraAgentPane).mockReset()
			.mockResolvedValueOnce({ backend: "tmux", paneId: "%11" } as never)
			.mockImplementationOnce((async () => { cancelSetupRestore("t1"); return { backend: "tmux", paneId: "%12" }; }) as never);
		await reopenExtras([claudeMain, v2("ses_a"), v2("ses_b")], { waitForSetup: true, setupWait: wait });

		await vi.waitFor(() => expect(stopped()).toEqual(["ses_1", "ses_2"]));
		expect(vi.mocked(tmux.killPane).mock.calls.map((call) => call[0]).sort()).toEqual(["%11", "%12"]);
		// The replaced session's window is torn down anyway: no re-cut around its panes.
		expect(reapplyMainHalfLayout).not.toHaveBeenCalled();
	});

	it("ownership could not be saved: the unregistered OpenCode pane is closed inside a re-cut of the window", async () => {
		openCodeAgents();
		v2Launch();
		vi.mocked(tmux.listPanes).mockResolvedValue([mainAgentPane("%4")] as never);
		vi.mocked(splitExtraAgentPane).mockReset().mockResolvedValueOnce({ backend: "tmux", paneId: "%11" } as never);
		const original = vi.mocked(data.updateTaskWith).getMockImplementation()!;
		vi.mocked(data.updateTaskWith).mockImplementation(((...args: Parameters<typeof data.updateTaskWith>) => {
			if (vi.mocked(splitExtraAgentPane).mock.calls.length) throw new Error("disk full");
			return original(...args);
		}) as never);
		await reopenExtras([claudeMain, v2("ses_a")], { waitForSetup: true, setupWait: wait });

		await vi.waitFor(() => expect(tmux.killPane).toHaveBeenCalledWith("%11", expect.objectContaining({ socket: "dev3" })));
		// The saved main pane id is still empty while a setup reopen runs: the main pane found in the live session is passed along.
		expect(reapplyMainHalfLayout).toHaveBeenCalledWith(expect.objectContaining({ id: "t1" }), "dev3", expect.any(Function), { mainPaneId: "%1" });
	});

	it("replaced after the second server was prepared, before its pane opens, and it cannot stop: the first pane is still closed", async () => {
		openCodeAgents();
		v2Launch();
		secondServerSurvives();
		vi.mocked(tmux.listPanes).mockResolvedValue([mainAgentPane("%4")] as never);
		vi.mocked(agents.resolveCommandForAgent)
			.mockImplementationOnce((async () => ({ command: "opencode", extraEnv: {}, openCodeLaunch: { sessionId: "", additionalArgs: [] } })) as never)
			.mockImplementationOnce((async () => { cancelSetupRestore("t1"); return { command: "opencode", extraEnv: {}, openCodeLaunch: { sessionId: "", additionalArgs: [] } }; }) as never);
		await reopenExtras([claudeMain, v2("ses_a"), v2("ses_b")], { waitForSetup: true, setupWait: wait });

		await vi.waitFor(() => expect(stopped()).toEqual(["ses_1", "ses_2"]));
		expect(tmux.killPane).toHaveBeenCalledWith("%2", expect.objectContaining({ socket: "dev3" }));
	});

	it("replaced at the lock, after both panes exist: both are closed and both servers stop, even when one stop fails", async () => {
		openCodeAgents();
		v2Launch();
		vi.mocked(tmux.listPanes).mockResolvedValue([mainAgentPane("%4")] as never);
		vi.mocked(splitExtraAgentPane).mockReset()
			.mockResolvedValueOnce({ backend: "tmux", paneId: "%11" } as never)
			.mockImplementationOnce((async () => {
				vi.mocked(data.updateTaskWith).mockImplementationOnce((async (_p: unknown, _id: string, mutator: (current: Task) => { updates: Partial<Task>; result: unknown }) => {
					cancelSetupRestore("t1");
					return { task, result: mutator({ ...task, sessionState: { panes: saved } } as Task).result };
				}) as never);
				return { backend: "tmux", paneId: "%12" };
			}) as never);
		vi.mocked(stopOpenCodeServer).mockRejectedValueOnce(new Error("process group still alive"));
		await reopenExtras([claudeMain, v2("ses_a"), v2("ses_b")], { waitForSetup: true, setupWait: wait });

		await vi.waitFor(() => expect(stopped()).toHaveLength(2));
		expect(vi.mocked(tmux.killPane).mock.calls.map((call) => call[0]).sort()).toEqual(["%11", "%12"]);
		expect(savedPanes().slice(1).map((pane) => [pane.paneId, pane.parked])).toEqual([[null, true], [null, true]]);
	});
});

describe("saved panes are rewritten on the stored list, not on a stale copy", () => {
	const restoreAs = async (stored: PaneSessionEntry[], panes: PaneSessionEntry[]) => {
		saved = stored;
		const targets = resolveResumeTargets(project, { ...task, sessionState: { panes } } as Task, panes);
		vi.mocked(splitExtraAgentPane).mockResolvedValueOnce({ backend: "tmux", paneId: "%11" } as never).mockResolvedValueOnce({ backend: "tmux", paneId: "%12" } as never);
		await restoreReopenedExtraPanes(project, { ...task, sessionState: { panes } } as Task, "/wt", panes, targets);
	};

	it("an entry shifted by a pane exit in between is found among the extras", async () => {
		const panes = [claudeMain, codexExtra, agyExtra];
		await restoreAs([{ ...claudeMain, paneId: null }, { ...agyExtra, paneId: null }, { ...codexExtra, paneId: null }], panes);
		expect(savedPanes().map((pane) => [pane.agentId, pane.paneId])).toEqual([["builtin-claude", null], ["builtin-agy", "%12"], ["builtin-codex", "%11"]]);
	});

	it("an entry that left the stored list meanwhile is not written, and says so", async () => {
		const panes = [claudeMain, codexExtra];
		await restoreAs([{ ...claudeMain, paneId: null }], panes);
		expect(savedPanes()).toEqual([{ ...claudeMain, paneId: null }]);
		expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("not rewritten"), expect.anything());
	});

	it("two extras of one agent and preset: the one that closed is not overwritten by the one that moved into its slot", async () => {
		const first: PaneSessionEntry = { ...codexExtra, sessionId: "s-codex-1" };
		const second: PaneSessionEntry = { ...codexExtra, sessionId: "s-codex-2" };
		await restoreAs([{ ...claudeMain, paneId: null }, { ...second, paneId: null }], [claudeMain, first, second]);
		expect(savedPanes().map((pane) => [pane.sessionId, pane.paneId])).toEqual([[S1, null], ["s-codex-2", "%12"]]);
		expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("not rewritten"), expect.anything());
	});

	it("a live main of the same agent, with no conversation id like its extra, is never parked, dropped or given the extra's pane", async () => {
		const agyMain: PaneSessionEntry = { main: true, agentCmd: "agy", agentId: "builtin-agy", configId: "agy-default", sessionId: null };
		const agyTwin: PaneSessionEntry = { main: false, agentCmd: "agy", agentId: "builtin-agy", configId: "agy-default", sessionId: null };
		await restoreAs([{ ...agyMain, paneId: "%5" }, { ...agyTwin, paneId: null }], [agyMain, agyTwin]);
		expect(savedPanes()[0]).toMatchObject({ main: true, paneId: "%5" });
		expect(savedPanes()[0].parked).toBeUndefined();
		expect(savedPanes()).toHaveLength(1);
	});
});

describe("the user is told when fewer extras come back", () => {
	const wait = { timeoutMs: 60_000, pollMs: 5, maxPollMs: 5 };
	const badge = () => vi.mocked(pushCliAttention).mock.calls.map(([payload]) => payload);

	it("is not raised when every extra comes back", async () => {
		await reopenExtras([claudeMain, codexExtra, agyExtra]);
		expect(pushCliAttention).not.toHaveBeenCalled();
	});

	it("is raised once for an extra that was dropped as unresumable, and says so", async () => {
		await reopenExtras([claudeMain, codexExtra, { ...agyExtra, agentId: null, agentCmd: "my-script" }]);
		expect(badge()).toEqual([{ taskId: "t1", projectId: "p1", reason: "Reopen restored 1 of 2 extra agents: 1 could not be resumed and was dropped." }]);
	});

	it("is raised for an extra whose pane could not be created, and points at Resume Session", async () => {
		vi.mocked(splitExtraAgentPane).mockRejectedValueOnce(new Error("no room"));
		await reopenExtras([claudeMain, codexExtra, agyExtra]);
		expect(badge()).toHaveLength(1);
		expect(badge()[0].reason).toBe("Reopen restored 1 of 2 extra agents: some could not be started. Resume Session brings back the saved ones.");
	});

	it("is raised for a Codex conversation that could not be read, which stays saved", async () => {
		vi.mocked(chooseTaskCodexConversations).mockRejectedValueOnce(new Error("store unreadable"));
		await reopenExtras([claudeMain, codexExtra, agyExtra]);
		expect(badge()[0].reason).toBe("Reopen restored 1 of 2 extra agents: a Codex conversation could not be read. Resume Session brings back the saved ones.");
	});

	it("is raised when the wait for the setup script runs out", async () => {
		vi.mocked(tmux.listPanes).mockResolvedValue([setupPane, mainAgentPane("%4")] as never);
		await reopenExtras([claudeMain, codexExtra, agyExtra], { waitForSetup: true, setupWait: { ...wait, totalMs: 40, maxPollMs: 10 } });
		await vi.waitFor(() => expect(badge()).toHaveLength(1));
		expect(badge()[0].reason).toBe("Reopen restored 0 of 2 extra agents: the setup script is still running. Resume Session brings back the saved ones.");
	});

	it("is raised once for a dropped extra and a wait that ran out together", async () => {
		vi.mocked(tmux.listPanes).mockResolvedValue([setupPane, mainAgentPane("%4")] as never);
		await reopenExtras([claudeMain, codexExtra, { ...agyExtra, agentId: null, agentCmd: "my-script" }], { waitForSetup: true, setupWait: { ...wait, totalMs: 40, maxPollMs: 10 } });
		await vi.waitFor(() => expect(badge()).toHaveLength(1));
		expect(badge()[0].reason).toBe("Reopen restored 0 of 2 extra agents: 1 could not be resumed and was dropped; the setup script is still running. Resume Session brings back the saved ones.");
	});

	it("is not raised when the setup wait comes back with everything", async () => {
		vi.mocked(tmux.listPanes).mockResolvedValue([mainAgentPane("%4")] as never);
		await reopenExtras([claudeMain, codexExtra, agyExtra], { waitForSetup: true, setupWait: wait });
		await vi.waitFor(() => expect(splitExtraAgentPane).toHaveBeenCalledTimes(2));
		await new Promise((resolve) => setTimeout(resolve, 30));
		expect(pushCliAttention).not.toHaveBeenCalled();
	});

	it("is not raised when the wait was cancelled while its last read answered with a setup failure", async () => {
		vi.mocked(tmux.listPanes).mockResolvedValue([setupPane] as never);
		vi.mocked(data.getTask).mockImplementation((async () => {
			cancelSetupRestore("t1");
			return { ...task, setupFailedExitCode: 3, sessionState: { panes: saved } };
		}) as never);
		await reopenExtras([claudeMain, codexExtra], { waitForSetup: true, setupWait: wait });
		await vi.waitFor(() => expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("never came up"), expect.objectContaining({ reason: "the setup script failed" })));
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(pushCliAttention).not.toHaveBeenCalled();
	});

	it("is not raised when the wait was cancelled while the restore ran", async () => {
		vi.mocked(tmux.listPanes).mockResolvedValue([mainAgentPane("%4")] as never);
		vi.mocked(splitExtraAgentPane).mockImplementationOnce((async () => {
			cancelSetupRestore("t1");
			return { backend: "tmux", paneId: "%11" };
		}) as never);
		await reopenExtras([claudeMain, codexExtra, agyExtra], { waitForSetup: true, setupWait: wait });
		await vi.waitFor(() => expect(tmux.killPane).toHaveBeenCalled());
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(pushCliAttention).not.toHaveBeenCalled();
	});

	it("is not raised when the session was replaced or cancelled while waiting: the user acted", async () => {
		vi.mocked(tmux.listPanes).mockResolvedValue([setupPane] as never);
		await reopenExtras([claudeMain, codexExtra], { waitForSetup: true, setupWait: wait });
		cancelSetupRestore("t1");
		await vi.waitFor(() => expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("never came up"), expect.objectContaining({ reason: "a newer reopen took over" })));
		expect(pushCliAttention).not.toHaveBeenCalled();
	});
});

describe("a pending wait ends when the session is torn down or its panes vanish", () => {
	const wait = { timeoutMs: 60_000, pollMs: 5, maxPollMs: 5 };

	it("tearing the task's terminal down (a restart) cancels the pending wait: no restore, no badge", async () => {
		startAutoClock();
		const { resumeTaskSession } = await import("../rpc-handlers/tmux-pty/resume");
		vi.mocked(tmux.listPanes).mockResolvedValue([setupPane, mainAgentPane("%4")] as never);
		await reopenExtras([claudeMain, codexExtra], { waitForSetup: true, setupWait: wait });
		vi.mocked(tmux.killSession).mockImplementationOnce((async () => { vi.mocked(pty.tmuxSessionExists).mockResolvedValue(false); }) as never);
		vi.mocked(findTaskAcrossProjects).mockResolvedValue({ task: { ...task, status: "in-progress", sessionState: { panes: [{ ...claudeMain, paneId: "%4" }, codexExtra] } }, project } as never);
		await expect(resumeTaskSession("t1", { restart: "always" })).resolves.toMatchObject({ kind: "resumed" });
		vi.mocked(tmux.listPanes).mockResolvedValue([mainAgentPane("%4")] as never);

		await new Promise((resolve) => setTimeout(resolve, 40));
		expect(splitExtraAgentPane).not.toHaveBeenCalled();
		expect(pushCliAttention).not.toHaveBeenCalled();
	});

	it("both panes seen and then neither: the wait ends at once and says nothing", async () => {
		vi.mocked(tmux.listPanes).mockResolvedValueOnce([setupPane] as never).mockResolvedValue([] as never);
		await reopenExtras([claudeMain, codexExtra], { waitForSetup: true, setupWait: wait });
		await vi.waitFor(() => expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("never came up"), expect.objectContaining({ reason: "the setup and agent panes are gone" })));
		expect(pushCliAttention).not.toHaveBeenCalled();
		expect(splitExtraAgentPane).not.toHaveBeenCalled();
	});
});

describe("the main pane of a reopen in a shared folder with no conversation id of its own", () => {
	const shared = { ...project, gitWorkflow: false } as Project;
	const noId = () => vi.mocked(resolveResumableSessionIds).mockImplementation(((_wt: string, panes: Array<unknown>) =>
		panes.map(() => ({ sessionId: null, substituted: false, startFresh: false, verified: false }))) as never);
	const modeOf = (owner: Project, main: PaneSessionEntry, worktreePath: string) => {
		noId();
		return resolveResumeTargets(owner, { ...task, worktreePath, sessionState: { panes: [main] } } as Task, [main])[0].mode;
	};

	it("starts a Claude main fresh, never `--continue` into a sibling's conversation", () => {
		expect(modeOf(shared, { ...claudeMain, sessionId: null }, "/repo")).toBe("fresh-session");
	});

	it("leaves a non-Claude main on its harness's own latest, so a refusal for missing ids still applies", () => {
		expect(modeOf(shared, { ...agyExtra, main: true, sessionId: null }, "/repo")).toBe("agent-latest");
	});

	it("leaves a Claude main in its own worktree on the agent's latest", () => {
		expect(modeOf(project, { ...claudeMain, sessionId: null }, "/wt")).toBe("agent-latest");
	});
});

describe("an extra Claude pane restored with no saved account", () => {
	const claudeExtra: PaneSessionEntry = { main: false, agentCmd: "claude", agentId: "builtin-claude", configId: "opus", sessionId: "s-extra" };
	const pick = { accountId: "acct-b", label: "B", reason: { code: "lowest-short", short: 20, nextShort: 60 } };
	const resolveOptions = () => vi.mocked(agents.resolveCommandForAgent).mock.calls[0][3];

	it("is offered to Auto for Claude only, and the pick is stored on the pane, not on the task", async () => {
		vi.mocked(agents.resolveCommandForAgent).mockResolvedValueOnce({ command: "claude --resume", extraEnv: {}, resolvedAccountId: "acct-b", accountPick: pick } as never);
		await reopenExtras([claudeMain, claudeExtra]);

		expect(resolveOptions()).toMatchObject({ resume: true, sessionId: "s-extra", accountId: undefined, autoRouting: { reservationKey: expect.stringContaining("t1:resume-pane:") } });
		expect(savedPanes()[1]).toMatchObject({ agentId: "builtin-claude", accountId: "acct-b" });
		expect(data.updateTask).not.toHaveBeenCalledWith(expect.anything(), "t1", expect.objectContaining({ accountId: expect.anything() }));
	});

	it("stays unrestored when Auto finds nothing, without failing the reopen", async () => {
		vi.mocked(agents.resolveCommandForAgent).mockRejectedValueOnce(new NoEligibleAccountError("claude", null));
		await expect(reopenExtras([claudeMain, claudeExtra, agyExtra])).resolves.toBeUndefined();

		expect(launchedAgents()).toEqual(["builtin-claude", "builtin-agy"]);
		expect(splitExtraAgentPane).toHaveBeenCalledTimes(1);
		expect(log.warn).toHaveBeenCalledWith("Failed to resume extra pane", expect.objectContaining({ paneIndex: 1 }));
		expect(savedPanes()[1].accountId).toBeUndefined();
	});

	it("keeps a saved account as it is", async () => {
		await reopenExtras([claudeMain, { ...claudeExtra, accountId: "acct-saved" }]);
		expect(resolveOptions()).toMatchObject({ accountId: "acct-saved" });
		expect(savedPanes()[1].accountId).toBe("acct-saved");
	});
});

describe("the Auto reservation of an extra Claude pane", () => {
	const wait = { timeoutMs: 60_000, pollMs: 5, maxPollMs: 5 };
	const claudeExtra: PaneSessionEntry = { main: false, agentCmd: "claude", agentId: "builtin-claude", configId: "opus", sessionId: "s-extra" };
	const pick = { accountId: "acct-b", label: "B", reason: { code: "lowest-short", short: 20, nextShort: 60 } };
	const routed = (afterResolve?: () => void) => (async () => { afterResolve?.(); return { command: "claude --resume", extraEnv: {}, resolvedAccountId: "acct-b", accountPick: pick }; }) as never;
	const reservationKeys = () => vi.mocked(agents.resolveCommandForAgent).mock.calls.map((call) => call[3]?.autoRouting?.reservationKey);
	const released = () => vi.mocked(releaseAccountReservation).mock.calls.map((call) => call[0]);

	it("is kept by a pane that spawned", async () => {
		vi.mocked(agents.resolveCommandForAgent).mockImplementationOnce(routed());
		await reopenExtras([claudeMain, claudeExtra]);
		expect(splitExtraAgentPane).toHaveBeenCalledTimes(1);
		expect(released()).toEqual([]);
	});

	it("is given back when the setup restore is cancelled before the pane spawns", async () => {
		vi.mocked(tmux.listPanes).mockResolvedValue([mainAgentPane("%4")] as never);
		vi.mocked(agents.resolveCommandForAgent).mockImplementationOnce(routed(() => cancelSetupRestore("t1")));
		await reopenExtras([claudeMain, claudeExtra], { waitForSetup: true, setupWait: wait });

		await vi.waitFor(() => expect(reservationKeys()).toHaveLength(1));
		await vi.waitFor(() => expect(released()).toEqual(reservationKeys()));
		expect(splitExtraAgentPane).not.toHaveBeenCalled();
	});

	it("is given back when the session is replaced right after the pane was split", async () => {
		vi.mocked(tmux.listPanes).mockResolvedValue([mainAgentPane("%4")] as never);
		vi.mocked(agents.resolveCommandForAgent).mockImplementationOnce(routed());
		vi.mocked(splitExtraAgentPane).mockReset().mockImplementationOnce((async () => { cancelSetupRestore("t1"); return { backend: "tmux", paneId: "%11" }; }) as never);
		await reopenExtras([claudeMain, claudeExtra], { waitForSetup: true, setupWait: wait });

		await vi.waitFor(() => expect(reservationKeys()).toHaveLength(1));
		await vi.waitFor(() => expect(released()).toEqual(reservationKeys()));
		await vi.waitFor(() => expect(tmux.killPane).toHaveBeenCalledWith("%11", expect.objectContaining({ socket: "dev3" })));
	});

	it("is given back when a spawned pane is discarded because the session was replaced at the lock", async () => {
		vi.mocked(tmux.listPanes).mockResolvedValue([mainAgentPane("%4")] as never);
		vi.mocked(agents.resolveCommandForAgent).mockImplementationOnce(routed());
		vi.mocked(splitExtraAgentPane).mockReset().mockImplementationOnce((async () => {
			vi.mocked(data.updateTaskWith).mockImplementationOnce((async (_p: unknown, _id: string, mutator: (current: Task) => { updates: Partial<Task>; result: unknown }) => {
				cancelSetupRestore("t1");
				return { task, result: mutator({ ...task, sessionState: { panes: saved } } as Task).result };
			}) as never);
			return { backend: "tmux", paneId: "%11" };
		}) as never);
		await reopenExtras([claudeMain, claudeExtra], { waitForSetup: true, setupWait: wait });

		await vi.waitFor(() => expect(reservationKeys()).toHaveLength(1));
		await vi.waitFor(() => expect(released()).toEqual(reservationKeys()));
		await vi.waitFor(() => expect(tmux.killPane).toHaveBeenCalledWith("%11", expect.objectContaining({ socket: "dev3" })));
	});
});
