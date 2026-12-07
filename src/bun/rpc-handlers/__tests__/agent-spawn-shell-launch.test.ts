/**
 * "+ Agent" on a native task, per platform, EXECUTED on the platform it claims.
 *
 * The regression: the spawn path handed the pane a hardcoded `/bin/bash`, which
 * does not exist on Windows, so adding a second agent died with "requested shell
 * executable not found: /bin/bash". A macOS run cannot see that — there the
 * literal happens to be correct — so this file asserts against the REAL
 * `process.platform` and runs on the windows-latest leg of the packaged proof.
 * The POSIX legs are the control that the launch there is byte-for-byte what it
 * always was: `/bin/bash <script>.sh`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
	getProject: vi.fn(),
	getTask: vi.fn(),
	updateTask: vi.fn(),
	openTaskPaneInNamedWindow: vi.fn(),
	installPaneExitedHooks: vi.fn(async () => {}),
	refreshStalePaneExitedHooks: vi.fn(async () => {}),
	splitAgentColumnPane: vi.fn(),
	resolveCommandForAgent: vi.fn(),
	writeLaunchScript: vi.fn(async () => {}),
	writeNativeAgentAttribution: vi.fn(async () => {}),
	getSessionSocket: vi.fn(() => "dev3"),
	prepareOpenCodeLaunch: vi.fn(async () => ({ command: "opencode --server 'http://127.0.0.1:49152' --session 'ses_native'", sessionId: "ses_native", passwordEnv: { OPENCODE_PASSWORD: "server-password", OPENCODE_SERVER_PASSWORD: "server-password" } })),
	writeOpenCodeLaunchScript: vi.fn(async () => {}),
	startOpenCodePrompt: vi.fn(async () => {}),
	stopOpenCodeServer: vi.fn(async () => {}),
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
}));

vi.mock("../../task-aux-panes", () => ({
	auxPaneAlive: vi.fn(),
	auxPaneTitle: (purpose: string) => purpose,
	closeAuxPane: vi.fn(),
	closeTaskPane: vi.fn(async () => {}),
	findAuxPane: vi.fn(),
	hasStablePaneIdentity: (handle: { backend: string; paneId: string }) => handle.backend === "tmux" ? /^%\d+$/.test(handle.paneId.trim()) : !!handle.paneId.trim(),
	nativeAuxPaneShellPid: vi.fn(),
	openAuxPane: vi.fn(),
	openTaskPaneInNamedWindow: mocks.openTaskPaneInNamedWindow,
	AuxPaneUnavailableError: class AuxPaneUnavailableError extends Error {},
}));
vi.mock("../../agent-column", () => ({ splitAgentColumnPane: mocks.splitAgentColumnPane }));
vi.mock("../../opencode-server", () => ({
	prepareOpenCodeLaunch: mocks.prepareOpenCodeLaunch,
	writeOpenCodeLaunchScript: mocks.writeOpenCodeLaunchScript,
	startOpenCodePrompt: mocks.startOpenCodePrompt,
	stopOpenCodeServer: mocks.stopOpenCodeServer,
	stopOpenCodeServers: vi.fn(async () => {}),
}));

vi.mock("../../agents", () => ({
	resolveCommandForAgent: mocks.resolveCommandForAgent,
	getAllAgents: vi.fn(async () => []),
	resolveCommandForProject: vi.fn(),
	ensureClaudeTrust: vi.fn(),
	ensureClaudeConfigDir: vi.fn(),
	isClaudeCommand: vi.fn(() => false),
	ensureCodexTrust: vi.fn(),
	ensureGeminiTrust: vi.fn(),
	supportsPreAssignedSessionId: vi.fn(() => false),
}));

vi.mock("../../native-agent-attribution", () => ({
	writeNativeAgentAttribution: mocks.writeNativeAgentAttribution,
	listNativeTaskAgents: vi.fn(async () => []),
}));
vi.mock("../../repo-config", () => ({ resolveProjectEnv: vi.fn(async () => ({})) }));
vi.mock("../../artifact-template", () => ({ ensureArtifactTemplateEnv: vi.fn(() => ({})) }));
vi.mock("../../agent-hooks", () => ({ setupAgentHooks: vi.fn(async () => null) }));
vi.mock("../../agent-transcripts", () => ({ resolveResumableSessionIds: vi.fn() }));
vi.mock("../../agent-prompt", () => ({ markAgentPane: vi.fn() }));
vi.mock("../../settings", () => ({ loadSettings: vi.fn(), recordFavoriteUsages: vi.fn() }));
vi.mock("../../spawn", () => ({ spawn: vi.fn(), spawnSync: vi.fn() }));
vi.mock("../../port-pool", () => ({ getPortAssignments: vi.fn(() => []), buildPortEnv: vi.fn(() => ({})) }));
vi.mock("../../pty-server", () => ({ getSessionSocket: mocks.getSessionSocket, getSessionTmuxName: () => "dev3-abcdef12", installPaneExitedHooks: mocks.installPaneExitedHooks, refreshStalePaneExitedHooks: mocks.refreshStalePaneExitedHooks }));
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

import { tmuxPtyHandlers } from "../tmux-pty";
import { taskTerminalBackendIdentity } from "../../task-terminal-backend";
import { listNativeTaskAgents } from "../../native-agent-attribution";

const TASK_ID = "abcdef12-0000-0000-0000-000000000002";
const PROJECT = { id: "proj-1", name: "p", path: "/repo" } as any;
const TASK = { id: TASK_ID, title: "t", branchName: "feat/x", worktreePath: "/repo/wt" } as any;
const isWindows = process.platform === "win32";

beforeEach(() => {
	vi.clearAllMocks();
	mocks.getProject.mockResolvedValue(PROJECT);
	mocks.getTask.mockResolvedValue(TASK);
	mocks.updateTask.mockResolvedValue(TASK);
	mocks.getSessionSocket.mockReturnValue("dev3");
	mocks.splitAgentColumnPane.mockResolvedValue({ backend: "native", paneId: "%42" });
	mocks.resolveCommandForAgent.mockResolvedValue({ command: "claude", extraEnv: {} });
});

async function spawnAndReadLaunch(): Promise<{ executable: string; argv: string[] }> {
	await tmuxPtyHandlers.spawnAgentInTask({ taskId: TASK_ID, projectId: PROJECT.id, agentId: "builtin-claude", configId: null });
	expect(mocks.splitAgentColumnPane).toHaveBeenCalledTimes(1);
	return mocks.splitAgentColumnPane.mock.calls[0][0].nativeLaunch;
}

describe(`spawnAgentInTask native launch on ${process.platform}`, () => {
	it("never hands the pane a POSIX shell path that cannot exist here", async () => {
		const launch = await spawnAndReadLaunch();
		if (isWindows) {
			expect(launch.executable).not.toBe("/bin/bash");
			expect(launch.executable).not.toMatch(/^\/bin\//);
		} else {
			expect(launch.executable).toBe("/bin/bash");
		}
	});

	it("launches the generated wrapper in this platform's dialect", async () => {
		const launch = await spawnAndReadLaunch();
		const script = launch.argv[launch.argv.length - 1];
		if (isWindows) {
			expect(launch.executable).toMatch(/(powershell|pwsh)(\.exe)?$/i);
			expect(launch.argv).toContain("-File");
			expect(script).toMatch(/\.ps1$/);
		} else {
			expect(launch.argv).toEqual([script]);
			expect(script).toMatch(/\.sh$/);
		}
	});

	// The same assertion the windows-latest leg makes natively, forced from any
	// platform: it is what makes this regression catchable in a local run and in
	// the ordinary suite, not only on the Windows runner.
	it("resolves PowerShell when the platform reports win32", async () => {
		const real = process.platform;
		const realSystemRoot = process.env.SystemRoot;
		Object.defineProperty(process, "platform", { value: "win32", configurable: true });
		// %SystemRoot% is where the PowerShell 5.1 path comes from; a real Windows
		// session always has it, a simulated one has to supply it.
		process.env.SystemRoot ??= "C:\\Windows";
		try {
			const launch = await spawnAndReadLaunch();
			expect(launch.executable).toMatch(/(powershell|pwsh)(\.exe)?$/i);
			expect(launch.argv).toContain("-File");
			expect(launch.argv[launch.argv.length - 1]).toMatch(/\.ps1$/);
		} finally {
			Object.defineProperty(process, "platform", { value: real, configurable: true });
			if (realSystemRoot === undefined) delete process.env.SystemRoot;
		}
	});

	it("writes the wrapper to the very path it launches", async () => {
		const launch = await spawnAndReadLaunch();
		const [writtenPath] = mocks.writeLaunchScript.mock.calls[0] as unknown as [string];
		expect(launch.argv[launch.argv.length - 1]).toBe(writtenPath);
	});
});

describe("spawnAgentInTask agent attribution", () => {
	const spawn = () => tmuxPtyHandlers.spawnAgentInTask({ taskId: TASK_ID, projectId: PROJECT.id, agentId: "builtin-claude", configId: "cfg", accountId: "acc-1" });

	it("records a native pane in a sidecar next to its script, not in sessionState.panes", async () => {
		await spawn();
		const [writtenPath] = mocks.writeLaunchScript.mock.calls[0] as unknown as [string];
		expect(mocks.writeNativeAgentAttribution).toHaveBeenCalledWith(
			writtenPath,
			expect.objectContaining({ agentId: "builtin-claude", configId: "cfg", accountId: "acc-1" }),
			expect.objectContaining({ required: false }),
		);
		expect(mocks.updateTask.mock.calls[0][2]).not.toHaveProperty("sessionState");
	});

	it("keeps a tmux pane in sessionState.panes and writes no sidecar", async () => {
		mocks.splitAgentColumnPane.mockResolvedValue({ backend: "tmux", paneId: "%42" });
		await spawn();
		expect(mocks.writeNativeAgentAttribution).not.toHaveBeenCalled();
		expect(mocks.updateTask.mock.calls[0][2].sessionState.panes).toEqual([expect.objectContaining({ paneId: "%42", accountId: "acc-1" })]);
	});

	it.each(["native", "tmux"] as const)("stores OpenCode's real session ID for a %s pane", async (backend) => {
		mocks.splitAgentColumnPane.mockResolvedValue({ backend, paneId: "%42" });
		mocks.resolveCommandForAgent.mockResolvedValue({
			command: "opencode",
			extraEnv: {},
			config: { id: "cfg", baseCommandOverride: "opencode" },
			openCodeLaunch: { prompt: "first prompt", additionalArgs: [] },
		});

		await spawn();
		expect(mocks.prepareOpenCodeLaunch).toHaveBeenCalledWith(expect.objectContaining({
			taskId: TASK_ID,
			spec: { prompt: "first prompt", additionalArgs: [] },
		}));
		expect(mocks.startOpenCodePrompt).toHaveBeenCalledWith(TASK_ID, "ses_native", "first prompt");
		if (backend === "native") {
			expect(mocks.writeNativeAgentAttribution).toHaveBeenCalledWith(
				expect.any(String),
				expect.objectContaining({ sessionId: "ses_native" }),
				{ required: true },
			);
		} else {
			expect(mocks.updateTask.mock.calls[0][2].sessionState.panes).toEqual([expect.objectContaining({ paneId: "%42", sessionId: "ses_native" })]);
		}
	});

});

describe("spawnAgentInTask managed OpenCode V2", () => {
	const resolveOpenCode = () => mocks.resolveCommandForAgent.mockResolvedValue({
		command: "opencode",
		extraEnv: { OPENCODE_PASSWORD: "inherited-primary-password" },
		agent: { id: "builtin-opencode", baseCommand: "opencode" },
		config: { id: "v2" },
		agentFamily: "opencode",
		openCodeLaunch: { prompt: "brief", additionalArgs: [] },
	} as never);

	it("overrides both inherited TUI password names with the managed server password", async () => {
		resolveOpenCode();
		await tmuxPtyHandlers.spawnAgentInTask({ taskId: TASK_ID, projectId: PROJECT.id, agentId: "builtin-opencode", configId: "v2" });

		const script = (mocks.writeOpenCodeLaunchScript.mock.calls[0] as unknown as unknown[])[3] as string;
		const lines = script.split(/\r?\n/);
		// Whole lines, so OPENCODE_SERVER_PASSWORD cannot satisfy the OPENCODE_PASSWORD check as a substring.
		const assignmentsOf = (name: string) => lines.filter((line) => (isWindows ? line.startsWith(`$env:${name} =`) : line.startsWith(`export ${name}=`)));
		const expected = (name: string) => (isWindows ? `$env:${name} = 'server-password'` : `export ${name}='server-password'`);
		for (const name of ["OPENCODE_PASSWORD", "OPENCODE_SERVER_PASSWORD"]) {
			expect(assignmentsOf(name)).toEqual([expected(name)]);
		}
		expect(script).not.toContain("inherited-primary-password");
	});

	it("rejects an empty V2 pane identity before registering or prompting", async () => {
		resolveOpenCode();
		mocks.splitAgentColumnPane.mockResolvedValueOnce({ backend: "native", paneId: "" });

		await expect(tmuxPtyHandlers.spawnAgentInTask({ taskId: TASK_ID, projectId: PROJECT.id, agentId: "builtin-opencode", configId: "v2" }))
			.rejects.toThrow("no stable identity");
		expect(mocks.startOpenCodePrompt).not.toHaveBeenCalled();
		expect(mocks.stopOpenCodeServer).toHaveBeenCalledWith(TASK_ID, "ses_native");
	});
});

describe("spawnAgentInTask focus", () => {
	const base = { taskId: TASK_ID, projectId: PROJECT.id, agentId: "builtin-claude", configId: null };

	it("opens in the background when nothing asks for focus (the CLI path)", async () => {
		await tmuxPtyHandlers.spawnAgentInTask(base);
		expect(mocks.splitAgentColumnPane).toHaveBeenCalledWith(expect.objectContaining({ focus: false }));
	});

	it("moves focus to the new pane when the UI asks for it", async () => {
		await tmuxPtyHandlers.spawnAgentInTask({ ...base, focus: true });
		expect(mocks.splitAgentColumnPane).toHaveBeenCalledWith(expect.objectContaining({ focus: true }));
	});
});

describe("spawnAgentInTask column anchors", () => {
	const spawn = () => tmuxPtyHandlers.spawnAgentInTask({ taskId: TASK_ID, projectId: PROJECT.id, agentId: "builtin-claude", configId: null });

	it("anchors a tmux task on its saved panes: the first is the main pane, the rest are the column", async () => {
		vi.mocked(taskTerminalBackendIdentity).mockReturnValue("tmux");
		mocks.getTask.mockResolvedValue({ ...TASK, sessionState: { panes: [{ paneId: "%1" }, { paneId: "%2" }, { paneId: null, parked: true }, { paneId: "%3" }] } });
		try {
			await spawn();
		} finally {
			vi.mocked(taskTerminalBackendIdentity).mockReturnValue("native");
		}
		expect(mocks.splitAgentColumnPane).toHaveBeenCalledWith(expect.objectContaining({ mainPaneId: "%1", columnPaneIds: ["%2", "%3"] }));
	});

	it("anchors on the entry flagged main, wherever it stands, and on no pane once only extras are left", async () => {
		vi.mocked(taskTerminalBackendIdentity).mockReturnValue("tmux");
		try {
			mocks.getTask.mockResolvedValue({ ...TASK, sessionState: { panes: [{ paneId: "%2", main: false }, { paneId: "%1", main: true }, { paneId: "%3", main: false }] } });
			await spawn();
			expect(mocks.splitAgentColumnPane).toHaveBeenLastCalledWith(expect.objectContaining({ mainPaneId: "%1", columnPaneIds: ["%2", "%3"] }));

			mocks.getTask.mockResolvedValue({ ...TASK, sessionState: { panes: [{ paneId: "%2", main: false }, { paneId: "%3", main: false }] } });
			await spawn();
			expect(mocks.splitAgentColumnPane).toHaveBeenLastCalledWith(expect.objectContaining({ mainPaneId: null, columnPaneIds: ["%2", "%3"] }));
		} finally {
			vi.mocked(taskTerminalBackendIdentity).mockReturnValue("native");
		}
	});

	it("anchors a native task on its first pane and its spawned agents", async () => {
		vi.mocked(listNativeTaskAgents).mockResolvedValueOnce([{ paneId: "pane-2" }, { paneId: "pane-3" }] as never);
		await spawn();
		expect(mocks.splitAgentColumnPane).toHaveBeenCalledWith(expect.objectContaining({ mainPaneId: "pane-1", columnPaneIds: ["pane-2", "pane-3"] }));
	});
});

describe("spawnAgentInTask --window", () => {
	const base = { taskId: TASK_ID, projectId: PROJECT.id, agentId: "builtin-claude", configId: null };

	it("opens the pane in the named window instead of splitting, records the window and returns it", async () => {
		mocks.openTaskPaneInNamedWindow.mockResolvedValue({ backend: "tmux", paneId: "%50" });
		const result = await tmuxPtyHandlers.spawnAgentInTask({ ...base, window: "Agents" });
		expect(mocks.splitAgentColumnPane).not.toHaveBeenCalled();
		expect(mocks.openTaskPaneInNamedWindow).toHaveBeenCalledWith(expect.objectContaining({ windowName: "Agents", placement: "right", cwd: "/repo/wt" }));
		expect(mocks.updateTask.mock.calls[0][2].sessionState.panes).toEqual([expect.objectContaining({ paneId: "%50", window: "Agents" })]);
		expect(result).toMatchObject({ paneId: "%50", backend: "tmux", window: "Agents" });
	});

	it("refreshes the session's pane-exited hooks before it opens a window, and not for a plain split", async () => {
		vi.mocked(taskTerminalBackendIdentity).mockReturnValue("tmux");
		const order: string[] = [];
		mocks.installPaneExitedHooks.mockImplementation(async () => { order.push("hooks"); });
		mocks.refreshStalePaneExitedHooks.mockImplementation(async () => { order.push("sweep"); });
		mocks.openTaskPaneInNamedWindow.mockImplementation(async () => { order.push("window"); return { backend: "tmux", paneId: "%50" }; });
		await tmuxPtyHandlers.spawnAgentInTask({ ...base, window: "Agents" });
		expect(order).toEqual(["hooks", "sweep", "window"]);
		expect(mocks.installPaneExitedHooks).toHaveBeenCalledWith("dev3-abcdef12", "dev3");
		expect(mocks.refreshStalePaneExitedHooks).toHaveBeenCalledWith("dev3", "dev3-abcdef12");

		mocks.installPaneExitedHooks.mockClear();
		mocks.refreshStalePaneExitedHooks.mockClear();
		mocks.splitAgentColumnPane.mockResolvedValue({ backend: "tmux", paneId: "%51" });
		await tmuxPtyHandlers.spawnAgentInTask(base);
		expect(mocks.installPaneExitedHooks).not.toHaveBeenCalled();
		expect(mocks.refreshStalePaneExitedHooks).not.toHaveBeenCalled();
	});

	it("leaves the hooks alone on a native task, which has no tmux windows", async () => {
		vi.mocked(taskTerminalBackendIdentity).mockReturnValue("native");
		mocks.openTaskPaneInNamedWindow.mockResolvedValue({ backend: "tmux", paneId: "%50" });
		await tmuxPtyHandlers.spawnAgentInTask({ ...base, window: "Agents" });
		expect(mocks.installPaneExitedHooks).not.toHaveBeenCalled();
		expect(mocks.refreshStalePaneExitedHooks).not.toHaveBeenCalled();
	});

	it("records no window and splits the current one without the option", async () => {
		mocks.splitAgentColumnPane.mockResolvedValue({ backend: "tmux", paneId: "%51" });
		const result = await tmuxPtyHandlers.spawnAgentInTask(base);
		expect(mocks.openTaskPaneInNamedWindow).not.toHaveBeenCalled();
		expect(mocks.updateTask.mock.calls[0][2].sessionState.panes[0]).not.toHaveProperty("window");
		expect(result).not.toHaveProperty("window");
	});
});
