/**
 * "+ Agent" carrying the task's conversation across to the new agent.
 *
 * What these guard: the retelling is written BEFORE a pane exists (so a task with
 * nothing to hand over never leaves a bare agent standing where a takeover was
 * asked for), and the pointer rides the new agent's LAUNCH COMMAND rather than
 * being typed into its pane afterwards. Typing it was the original defect: the
 * hold is pushed back by any human keystroke in the task, so the pointer waited
 * for the user's Enter in the pane he spawned from (seq 1775).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

const mocks = vi.hoisted(() => ({
	getProject: vi.fn(),
	getTask: vi.fn(),
	updateTask: vi.fn(),
	loadProjects: vi.fn(async (): Promise<unknown[]> => []),
	splitExtraAgentPane: vi.fn(),
	resolveCommandForAgent: vi.fn(),
	writeLaunchScript: vi.fn(async () => {}),
	getSessionSocket: vi.fn(() => "dev3"),
	prepareTaskHandoff: vi.fn(),
	previewTaskHandoff: vi.fn(),
	deliverAgentPrompt: vi.fn(),
	calls: [] as string[],
}));

vi.mock("../../task-workspace-guard", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../task-workspace-guard")>()),
	// Fixture worktree paths do not exist on disk; the guard has its own tests.
	assertTaskWorkspacePresent: (_project: unknown, path: string | null | undefined) => path ?? "",
	worktreeAccessState: () => "present",
}));
vi.mock("../../data", () => ({
	getProject: mocks.getProject,
	getTask: mocks.getTask,
	updateTask: mocks.updateTask,
	loadProjects: mocks.loadProjects,
}));

vi.mock("../../conversation-handoff", () => ({
	prepareTaskHandoff: mocks.prepareTaskHandoff,
	previewTaskHandoff: mocks.previewTaskHandoff,
	handoffPrompt: (h: { path: string }, instruction?: string) =>
		instruction ? `read ${h.path}, then: ${instruction}` : `read ${h.path} and continue`,
}));

vi.mock("../../agent-prompt-delivery", () => ({ deliverAgentPrompt: mocks.deliverAgentPrompt }));

vi.mock("../../task-aux-panes", () => ({
	auxPaneAlive: vi.fn(),
	auxPaneTitle: (purpose: string) => purpose,
	closeAuxPane: vi.fn(),
	findAuxPane: vi.fn(),
	nativeAuxPaneShellPid: vi.fn(),
	openAuxPane: vi.fn(),
	AuxPaneUnavailableError: class AuxPaneUnavailableError extends Error {},
}));
vi.mock("../../extra-agent-split", () => ({ splitExtraAgentPane: mocks.splitExtraAgentPane }));

vi.mock("../../agents", () => ({
	resolveCommandForAgent: mocks.resolveCommandForAgent,
	resolveCommandForProject: vi.fn(),
	ensureClaudeTrust: vi.fn(),
	ensureClaudeConfigDir: vi.fn(),
	isClaudeCommand: vi.fn(() => false),
	ensureCodexTrust: vi.fn(),
	ensureGeminiTrust: vi.fn(),
	supportsPreAssignedSessionId: vi.fn(() => false),
	getAllAgents: vi.fn(async () => []),
}));

vi.mock("../../repo-config", () => ({ resolveProjectEnv: vi.fn(async () => ({})) }));
vi.mock("../../artifact-template", () => ({ ensureArtifactTemplateEnv: vi.fn(() => ({})) }));
vi.mock("../../agent-hooks", () => ({ setupAgentHooks: vi.fn(async () => null) }));
vi.mock("../../agent-transcripts", () => ({ resolveResumableSessionIds: vi.fn() }));
vi.mock("../../agent-prompt", () => ({ markAgentPane: vi.fn() }));
vi.mock("../../settings", () => ({ loadSettings: vi.fn(), recordFavoriteUsages: vi.fn() }));
vi.mock("../../spawn", () => ({ spawn: vi.fn(), spawnSync: vi.fn() }));
vi.mock("../../port-pool", () => ({ getPortAssignments: vi.fn(() => []), buildPortEnv: vi.fn(() => ({})) }));
vi.mock("../../pty-server", () => ({ getSessionSocket: mocks.getSessionSocket }));
vi.mock("../../native-task-panes", () => ({
	nativeTaskPanesAlive: vi.fn(async () => false),
	// How a native task's live dev servers are enumerated: each pane carries its
	// server's script path in its launch command.
	nativeTaskPaneCommands: vi.fn(async () => []),
}));
vi.mock("../settings-config", () => ({ resolveOperationalProjectConfig: vi.fn() }));
vi.mock("../../task-terminal-backend", () => ({ taskTerminalBackendIdentity: vi.fn(() => "native") }));
vi.mock("../../process-reaper", () => ({ getPidCwd: vi.fn(), terminatePidsVerified: vi.fn(async () => []) }));
vi.mock("../../resource-monitor", () => ({ getResourceUsage: vi.fn(() => undefined) }));
vi.mock("../../port-scanner", () => ({
	buildProcessTree: vi.fn(async () => new Map()),
	clearDevServerSummaryForTask: vi.fn(),
	schedulePortScanSoon: vi.fn(),
	clearPortDataForTask: vi.fn(),
	collectDescendants: vi.fn(() => []),
	collectTaskPids: vi.fn(async () => new Set()),
	findPortHolders: vi.fn(async () => []),
	getLsofOutput: vi.fn(async () => ""),
	getPortsForTask: vi.fn(() => []),
	getSessionPanePids: vi.fn(async () => []),
	parseLsofOutput: vi.fn(() => []),
	scanTaskPorts: vi.fn(async () => []),
	waitForPortsFree: vi.fn(async () => []),
}));

vi.mock("../../tmux", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../tmux")>()),
	tmux: {
		hasSession: vi.fn(async () => false),
		splitWindow: vi.fn(async () => ({ paneId: "%7", stdout: "", stderr: "" })),
		selectPane: vi.fn(async () => {}),
		listPanes: vi.fn(async () => []),
		binaryPath: vi.fn(() => "/opt/homebrew/bin/tmux"),
	},
}));

vi.mock("../shared-pure", async (importOriginal) => ({
	...(await importOriginal<typeof import("../shared-pure")>()),
	writeLaunchScript: mocks.writeLaunchScript,
}));

import { claimDev3TypedPrompt } from "../../agent-typed-prompt-claims";
import { tmuxPtyHandlers } from "../tmux-pty";

const TASK_ID = "abcdef12-0000-0000-0000-000000000002";
const PROJECT = { id: "proj-1", name: "p", path: "/repo" } as any;
const TASK = { id: TASK_ID, title: "t", branchName: "feat/x", worktreePath: "/repo/wt" } as any;

const PREPARED = {
	path: "/container/conversations/handoff-claude-sess-1.md",
	chars: 4_200,
	source: "claude" as const,
	sessionId: "sess-1",
	turns: 12,
	toolCalls: 40,
	fidelity: "full" as const,
};

function spawn(handoff?: boolean) {
	return tmuxPtyHandlers.spawnAgentInTask({
		taskId: TASK_ID,
		projectId: PROJECT.id,
		agentId: "builtin-claude",
		configId: null,
		...(handoff === undefined ? {} : { handoff }),
	});
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.calls = [];
	mocks.getProject.mockResolvedValue(PROJECT);
	mocks.getTask.mockResolvedValue(TASK);
	mocks.updateTask.mockResolvedValue(TASK);
	mocks.getSessionSocket.mockReturnValue("dev3");
	mocks.resolveCommandForAgent.mockResolvedValue({ command: "claude", extraEnv: {} });
	mocks.splitExtraAgentPane.mockImplementation(async () => {
		mocks.calls.push("split");
		return { backend: "native", paneId: "%42" };
	});
	mocks.prepareTaskHandoff.mockImplementation(async () => {
		mocks.calls.push("prepare");
		return PREPARED;
	});
	mocks.deliverAgentPrompt.mockResolvedValue({ status: "held" });
});

describe("spawnAgentInTask without a handoff", () => {
	it("neither writes a retelling nor sends anything", async () => {
		expect(await spawn()).toMatchObject({ paneId: "%42", backend: "native", handoff: null });
		expect(mocks.prepareTaskHandoff).not.toHaveBeenCalled();
		expect(mocks.deliverAgentPrompt).not.toHaveBeenCalled();
	});
});

describe("spawnAgentInTask with a brief", () => {
	it("leaves a receipt for the text the launch expands, so the brief is not logged as the user's words", async () => {
		const root = mkdtempSync(`${tmpdir()}/dev3-brief-`);
		writeFileSync(`${root}/notes.md`, "");
		mocks.loadProjects.mockResolvedValue([{ id: "a1c9fe4e-0000-4000-8000-000000000000", name: "notes", path: root }]);
		await tmuxPtyHandlers.spawnAgentInTask({ taskId: TASK_ID, projectId: PROJECT.id, agentId: "builtin-claude", configId: null, prompt: "Check path:a1c9fe4e/notes.md for leaks" });
		expect(claimDev3TypedPrompt(TASK_ID, `Check path:a1c9fe4e/notes.md (${resolve(root, "notes.md")}) for leaks`)).toBe(true);
	});
});

describe("spawnAgentInTask handing the conversation over", () => {
	it("writes the retelling before opening the pane", async () => {
		await spawn(true);
		expect(mocks.calls).toEqual(["prepare", "split"]);
	});

	it("types nothing into the pane — the launch already carried it", async () => {
		await spawn(true);
		expect(mocks.deliverAgentPrompt).not.toHaveBeenCalled();
	});
});

