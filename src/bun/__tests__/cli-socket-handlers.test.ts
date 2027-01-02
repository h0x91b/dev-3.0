import { dev3AgentProofEnv, harnessSenderEnv } from "../harness-sender";
import { setOwnHarnessEnabled } from "../harness-visibility";
import { agentPromptLedger } from "../agent-prompt-ledger";
import { removeAgyPending } from "../agy-session-state";
import { describe, it, expect, vi, beforeEach, beforeAll } from "vitest";
import { getAllowedTransitions, type Project, type Task, type CliRequest, type SharedImage } from "../../shared/types";

// ---- Mocks ----

vi.mock("../task-workspace-guard", async (importOriginal) => ({
	...(await importOriginal<typeof import("../task-workspace-guard")>()),
	// Fixture worktree paths do not exist on disk; the guard has its own tests.
	assertTaskWorkspacePresent: vi.fn((_project: unknown, path: string | null | undefined) => path ?? ""),
	worktreeAccessState: vi.fn(() => "present"),
}));
// Pane placement is tested here; the Codex store guard has its own fixture suites
// and must never scan this machine's real stores from a suite without a temp HOME.
vi.mock("../codex-resume-home", () => ({ isInteractiveCodexConversation: vi.fn(async () => true) }));
vi.mock("../codex-task-selection", () => ({ configuredCodexHomes: vi.fn(async () => []), chooseTaskCodexConversations: vi.fn(async () => new Map()), claimCodexChoices: vi.fn(async () => undefined) }));

vi.mock("../data", () => ({
	loadProjects: vi.fn(),
	loadVirtualProjects: vi.fn(() => Promise.resolve([])),
	getProject: vi.fn(),
	loadTasks: vi.fn(),
	getTask: vi.fn(),
	addTask: vi.fn(),
	updateTask: vi.fn(),
	setTaskPriority: vi.fn(),
	updateTaskWith: vi.fn(),
	updateProject: vi.fn(),
	updateProjectWith: vi.fn(),
}));

vi.mock("../task-sessions", () => ({ rememberTaskSession: vi.fn() }));

vi.mock("../git", () => ({
	createWorktree: vi.fn(),
	removeWorktree: vi.fn(),
	getCurrentBranch: vi.fn(async () => null),
}));

vi.mock("../shared-images", () => ({
	SharedImageError: class SharedImageError extends Error {},
	saveSharedImage: vi.fn((_projectPath: string, src: string, caption?: string) => ({
		id: `img-${src}`,
		storedPath: `/wt/shared-images/${src.split("/").pop()}`,
		originalPath: src,
		name: src.split("/").pop() ?? src,
		mime: "image/png",
		bytes: 1,
		createdAt: 1,
		...(caption ? { caption } : {}),
	})),
}));

vi.mock("../shared-models", () => ({
	saveShownMedia: vi.fn(async (_projectPath: string, items: { path: string; caption?: string }[]) => items.map(({ path: src, caption }) => ({
		id: `clip-${src}`,
		storedPath: `/wt/shared-images/${src.split("/").pop()}`,
		originalPath: src,
		name: src.split("/").pop() ?? src,
		mime: src.endsWith(".mp3") ? "audio/mpeg" : "video/mp4",
		bytes: 1,
		createdAt: 1,
		...(caption ? { caption } : {}),
	}))),
}));

vi.mock("../shared-artifacts", () => ({
	SharedArtifactError: class SharedArtifactError extends Error {},
	saveSharedArtifact: vi.fn((_projectPath: string, htmlPath: string, assetPaths: string[], title?: string, keyOptions?: { artifactId?: string; forceNew?: boolean }) => ({
		id: "artifact-1",
		groupKey: keyOptions?.forceNew
			? "new:artifact-1"
			: keyOptions?.artifactId
				? `id:${keyOptions.artifactId.toLowerCase()}`
				: `title:${(title || "report").toLowerCase()}`,
		version: 1,
		kind: "html",
		title: title || "report",
		name: "report.html",
		storedPath: "/wt/shared-artifacts/artifact-1/report.html",
		originalPath: htmlPath,
		bytes: 10,
		createdAt: 1,
		assets: assetPaths.map((path) => ({
			name: path.split("/").pop(),
			storedPath: `/wt/shared-artifacts/artifact-1/${path.split("/").pop()}`,
			originalPath: path,
			mime: "image/png",
			bytes: 1,
		})),
	})),
}));

vi.mock("../pty-server", () => ({
	destroySession: vi.fn(),
	getTmuxLayout: vi.fn(async () => ({ sessionName: "dev3-task1234", exists: false, windows: [], panes: [] })),
}));

vi.mock("../user-activity", () => ({
	getUserIdleSeconds: vi.fn(async () => 7),
}));

vi.mock("../rpc-handlers/tmux-pty", () => ({
	runDevServer: vi.fn(),
	stopDevServer: vi.fn(),
	restartDevServer: vi.fn(),
	getDevServerStatus: vi.fn(),
}));

vi.mock("../rpc-handlers", () => {
	const ACTIVE = ["in-progress", "user-questions", "review-by-user", "review-by-ai"];
	return {
		isActive: vi.fn((status: string) => ACTIVE.includes(status)),
		activateTask: vi.fn(),
		createTask: vi.fn(),
		deleteTask: vi.fn(),
		moveTask: vi.fn(),
		setTaskStartBranch: vi.fn(),
		runCleanupScript: vi.fn(),
		emitTaskSound: vi.fn(),
		getPushMessage: vi.fn(() => null),
		triggerColumnAgentIfNeeded: vi.fn(),
		notifyWatchedTaskStatusChange: vi.fn(),
		notifyFromCliDesktop: vi.fn(),
		isAppForeground: vi.fn(() => false),
		getActiveContext: vi.fn(() => ({ projectId: null, taskId: null })),
		isTerminalFocusActive: vi.fn(() => false),
		isNotificationSuppressed: vi.fn(() => false),
		activeNotificationSuppression: vi.fn(() => []),
		isProjectSilenced: vi.fn(() => false),
		pushCliAttention: vi.fn(),
		dropQueuedAttention: vi.fn(),
		pushCliToast: vi.fn(),
		pushCliShowImage: vi.fn(),
		pushCliShowArtifact: vi.fn(),
		setFocusMode: vi.fn(),
		clearMergeNotification: vi.fn(),
		queueTerminalFocusToast: vi.fn(),
	};
});

// The shared board operations push through the production port; route it to the
// mocked barrel so these adapter tests keep asserting on `getPushMessage`.
vi.mock("../board-operations/runtime", async () => {
	const barrel = await import("../rpc-handlers");
	return {
		boardPorts: {
			push: (name: string, payload: unknown) => barrel.getPushMessage()?.(name, payload),
			clearMergeNotification: (taskId: string) => barrel.clearMergeNotification(taskId),
			syncTerminalTitle: () => {},
		},
	};
});

vi.mock("../notification-log", () => ({
	appendNotificationLog: vi.fn(),
}));

vi.mock("../project-registration", () => ({
	registerProject: vi.fn(async () => ({ outcome: "added" })),
	cloneProject: vi.fn(async () => ({ outcome: "added" })),
	listSpaces: vi.fn(async () => ({ version: 1, spaces: [], order: [] })),
	createSpaceWith: vi.fn(async () => ({ id: "sp_1" })),
	changeProjectSpaces: vi.fn(async () => ({ deletedSpaces: [] })),
}));

vi.mock("../task-start-ref", () => ({
	resolveTaskStartRef: vi.fn(async () => undefined),
}));

const hookInfo = vi.hoisted(() => vi.fn());

vi.mock("../logger", () => ({
	createLogger: () => ({
		debug: vi.fn(),
		info: hookInfo,
		warn: vi.fn(),
		error: vi.fn(),
	}),
}));

vi.mock("../paths", () => ({
	DEV3_HOME: "/tmp/test-dev3",
}));

// The global epic registry, in memory: the real one lives in ~/.dev3.0/epics.json
// and has its own suite. Same ref rules as production (shared resolveEpicRef).
const epicStore = vi.hoisted(() => ({ epics: [] as import("../../shared/types").Epic[] }));
vi.mock("../epics-data", async () => {
	const { resolveEpicRef, EPIC_REF_INVALID_PREFIX } = await import("../../shared/types");
	const refError = (ref: string) => new Error(`${EPIC_REF_INVALID_PREFIX}No epic "${ref}"`);
	return {
		loadEpics: vi.fn(async () => epicStore.epics),
		loadEpicsFile: vi.fn(async () => ({ version: 1, epics: epicStore.epics })),
		getEpicById: vi.fn(async (id: string) => epicStore.epics.find((e) => e.id === id) ?? null),
		findEpic: vi.fn(async (ref: string) => {
			const result = resolveEpicRef(epicStore.epics, ref);
			if (result.kind === "found") return result.epic;
			throw refError(ref);
		}),
		createEpic: vi.fn(async (name: string, color?: string) => {
			const epic = { id: `epic-${epicStore.epics.length + 1}-0000-1111-2222`, name, color: color ?? "#3b82f6", archived: false, createdAt: 0 };
			epicStore.epics.push(epic);
			return epic;
		}),
		updateEpic: vi.fn(),
		epicRefError: refError,
	};
});

vi.mock("../socket-backpressure", () => ({
	flushAndEnd: vi.fn(),
	drainSocket: vi.fn(),
	pendingWrites: new Map(),
}));

vi.mock("../settings", () => ({
	loadSettings: vi.fn(() => ({ updateChannel: "stable", taskSortOrder: "oldest-first" })),
	saveSettings: vi.fn(),
	recordFavoriteUsages: vi.fn(),
}));

vi.mock("../agent-prompt-delivery", () => ({
	deliverAgentPrompt: vi.fn(async () => ({ status: "delivered" })),
}));

vi.mock("../scheduled-message-scheduler", () => ({
	sendMessageImmediately: vi.fn(async () => ({ status: "delivered" })),
	scheduleMessage: vi.fn(async (_project: unknown, task: { scheduledMessages?: unknown[] }) => task),
	cancelScheduledMessageByRef: vi.fn(),
}));

vi.mock("../scheduled-message-author", () => ({
	paneAgentProcess: vi.fn(async () => null),
	AGENT_IDENTITY_UNSUPPORTED_DETAIL: "agent identity cannot be verified on Windows yet",
	captureScheduledMessageAuthor: vi.fn(async (_task: unknown, paneId: string | null) =>
		paneId ? { paneId, sessionId: "conv-a", paneToken: "gen-1", agentProcess: "101@x" } : null),
	captureSenderAgent: vi.fn(async (_task: unknown, paneId: string | null) =>
		paneId
			? { ok: true, author: { paneId, sessionId: "conv-s", paneToken: "gen-9", agentProcess: "909@x" } }
			: { ok: false, reason: "no-agent", detail: "dev3 was not run from a task terminal pane, so there is no sending agent" }),
	resolveScheduledMessageAuthorPane: vi.fn(async (_task: unknown, author: { paneId: string }) => ({ ok: true, paneId: author.paneId })),
}));

vi.mock("../agent-message-target", () => ({
	withAgentPanes: vi.fn(async (_task: unknown, listing: unknown) => listing),
}));

vi.mock("../vents", () => ({
	addVent: vi.fn(() => ({ fileName: "2026-06-15_14-30_x.md", path: "/tmp/v/2026-06-15_14-30_x.md", name: "x", similar: { titles: ["y"], count: 2 } })),
}));

vi.mock("../updater", () => ({ getLocalVersion: vi.fn(async () => ({ version: "1.70.0", hash: "h", channel: "stable", buildOrder: 1 })) }));

vi.mock("../remote-access-server", () => ({
	getAccessUrl: vi.fn(async () => "http://10.0.0.5:41234/?token=fresh"),
	getServerPort: vi.fn(() => 0),
	getStaticCode: vi.fn(() => null),
	getSignInLink: vi.fn(async () => null),
}));

// `tunnelManager` too: `port-tunnels` registers its change hook at module scope,
// and the socket server reaches that module through the launch path, so a mock
// without it dies on import rather than in a test.
vi.mock("../cloudflare-tunnel", () => ({
	getTunnelUrl: vi.fn(() => null),
	tunnelManager: {
		setChangeHook: vi.fn(),
		get: vi.fn(() => undefined),
		list: vi.fn(() => []),
		start: vi.fn(),
		stop: vi.fn(),
		stopAll: vi.fn(),
	},
}));

vi.mock("../codex-turn-watch", () => ({
	codexTurnWatches: { observe: vi.fn(), endTurn: vi.fn(), forgetTask: vi.fn(), close: vi.fn(), check: vi.fn(), endSubagents: vi.fn(), isWatching: vi.fn(() => false) },
}));

vi.mock("node:fs", () => ({
	existsSync: vi.fn(() => false),
	readdirSync: vi.fn(() => []),
	unlinkSync: vi.fn(),
	mkdirSync: vi.fn(),
	writeFileSync: vi.fn(),
}));

import * as data from "../data";
import * as git from "../git";
import * as pty from "../pty-server";
import { activateTask, createTask, moveTask, setTaskStartBranch, getPushMessage, notifyFromCliDesktop, isNotificationSuppressed, activeNotificationSuppression, isProjectSilenced, pushCliAttention, clearMergeNotification } from "../rpc-handlers";
import { runDevServer, restartDevServer } from "../rpc-handlers/tmux-pty";
import { existsSync, readdirSync, unlinkSync } from "node:fs";
import { addVent } from "../vents";
import { saveSharedArtifact } from "../shared-artifacts";
import { startPaneRun } from "../task-pane-runs";
import { scheduleMessage, sendMessageImmediately } from "../scheduled-message-scheduler";
import { encodeAgentHandle } from "../../shared/agent-handle";
import { codexTurnWatches } from "../codex-turn-watch";
import { isInteractiveCodexConversation } from "../codex-resume-home";

// `task.open` imports the window layer lazily; mocking it keeps electrobun out.
vi.mock("../window-manager", () => ({
	getWindowCount: vi.fn(() => 1),
	focusFocusedWindow: vi.fn(() => true),
	openNewWindow: vi.fn(),
}));

vi.mock("../artifact-template", () => ({
	provisionArtifactStarter: vi.fn(() => ({ dir: "/wt-container/artifact-template-v1", mode: "on" })),
}));

vi.mock("../task-pane-runs", () => ({
	PaneRunError: class PaneRunError extends Error {},
	startPaneRun: vi.fn(async () => ({ runId: "run-0123456789ab", paneId: "pane-2", backend: "native", logPath: "/tmp/x.log", command: "bun run build" })),
	readPaneRun: vi.fn(async () => ({ runId: "run-0123456789ab" })),
	paneRunListing: vi.fn(async () => ({ backend: "native", panes: [], runs: [] })),
	closePaneRun: vi.fn(async () => ({ closed: true })),
}));

const { handleRequest, startSocketServer } = await import(
	"../cli-socket-server"
);

// ---- Helpers ----

function makeProject(overrides?: Partial<Project>): Project {
	return {
		id: "proj-1",
		name: "Test Project",
		path: "/tmp/test-project",
		setupScript: "",
		devScript: "",
		cleanupScript: "",
		defaultBaseBranch: "main",
		createdAt: new Date().toISOString(),
		...overrides,
	};
}

function makeTask(overrides?: Partial<Task>): Task {
	return {
		id: "task-abc12345-1111-2222-3333-444444444444",
		seq: 1,
		projectId: "proj-1",
		title: "Test task",
		description: "A test task",
		status: "in-progress",
		baseBranch: "main",
		worktreePath: "/tmp/wt",
		branchName: "dev3/task-test",
		groupId: null,
		variantIndex: null,
		agentId: null,
		configId: null,
		createdAt: new Date().toISOString(),
		updatedAt: new Date().toISOString(),
		...overrides,
	};
}

function makeRequest(method: string, params: Record<string, unknown> = {}): CliRequest {
	return { id: "req-1", method, params };
}

// ---- Tests ----

/**
 * The operations write through `updateTaskWith`/`updateProjectWith`. Run their
 * mutators against the mocked board and hand a non-empty patch to the mocked
 * `updateTask`/`updateProject`, so adapter tests can keep asserting on the patch.
 * Rules themselves are tested on a real board in `board-operations-*.test.ts`.
 */
function bridgeLockedWrites(): void {
	vi.mocked(data.updateTaskWith).mockImplementation(async (project, taskId, mutator) => {
		const current = (await data.loadTasks(project)).find((candidate) => candidate.id === taskId);
		if (!current) throw new Error(`Task not found: ${taskId}`);
		const { updates, result } = await mutator(current);
		if (Object.keys(updates).length === 0) return { task: current, result };
		const written = await data.updateTask(project, taskId, updates);
		return { task: written ?? { ...current, ...updates }, result };
	});
	vi.mocked(data.updateProjectWith).mockImplementation(async (projectId, mutator) => {
		const current = await data.getProject(projectId);
		const { updates, result } = await mutator(current);
		if (Object.keys(updates).length > 0) await data.updateProject(projectId, updates);
		return { project: { ...current, ...updates }, result };
	});
}

beforeEach(() => {
	vi.clearAllMocks();
	bridgeLockedWrites();
	vi.mocked(isNotificationSuppressed).mockReturnValue(false);
	vi.mocked(activeNotificationSuppression).mockReturnValue([]);
	vi.mocked(isProjectSilenced).mockReturnValue(false);
	vi.mocked(moveTask).mockImplementation(async (params) => {
		const project = await data.getProject(params.projectId);
		const task = (await data.loadTasks(project)).find((candidate) => candidate.id === params.taskId);
		if (!task) throw new Error(`Task not found: ${params.taskId}`);
		const allowed = params.ifStatus?.split(",").map((value) => value.trim());
		const blocked = params.ifStatusNot?.split(",").map((value) => value.trim());
		if ((allowed && !allowed.includes(task.status)) || blocked?.includes(task.status)) return task;
		if (params.newStatus === task.status && (task.customColumnId == null || params.keepCustomColumn)) return task;
		if (
			params.enforceAllowedTransition
			&& params.newStatus
			&& task.customColumnId == null
			&& !getAllowedTransitions(task.status).includes(params.newStatus)
		) {
			throw new Error(`Cannot move task from "${task.status}" to "${params.newStatus}". Allowed: ${getAllowedTransitions(task.status).join(", ")}`);
		}
		if (params.newStatus) {
			return { ...task, status: params.newStatus, customColumnId: params.keepCustomColumn ? task.customColumnId : params.customColumnId ?? null };
		}
		return {
			...task,
			status: params.customColumnId && (task.status === "completed" || task.status === "cancelled")
				? "in-progress"
				: task.status,
			customColumnId: params.customColumnId ?? null,
		};
	});
});

describe("message.send / message.schedule — the subject gate", () => {
	// The app's half of the gate. The CLI checks first, so reaching here means an
	// older `dev3` binary — and per the no-deprecation rule there is no path where
	// a subject-less message still goes through.
	beforeEach(() => {
		vi.mocked(data.loadProjects).mockResolvedValue([makeProject()]);
		vi.mocked(data.loadVirtualProjects).mockResolvedValue([]);
		vi.mocked(data.getProject).mockResolvedValue(makeProject());
		vi.mocked(data.loadTasks).mockResolvedValue([makeTask()]);
		vi.mocked(data.getTask).mockResolvedValue(makeTask());
	});

	function send(params: Record<string, unknown>) {
		return handleRequest(makeRequest("message.send", { taskId: makeTask().id, projectId: "proj-1", ...params }));
	}

	it("delivers with the subject and hands it to the send seam", async () => {
		const resp = await send({ text: "ping", subject: "CI green on main" });
		expect(resp.ok).toBe(true);
		expect(vi.mocked(sendMessageImmediately).mock.calls[0]?.[4]).toMatchObject({ subject: "CI green on main" });
	});

	it("refuses a missing, blank or over-limit subject, and never reaches the send seam", async () => {
		const missing = await send({ text: "ping" });
		expect(missing.ok).toBe(false);
		expect(missing.error).toContain("needs --subject");
		expect(missing.error).toContain("dev3 update");
		expect((await send({ text: "ping", subject: "  " })).ok).toBe(false);
		const long = await send({ text: "ping", subject: "a".repeat(81) });
		expect(long.ok).toBe(false);
		expect(long.error).toContain("too long");
		expect(sendMessageImmediately).not.toHaveBeenCalled();
	});
});

vi.mock("../external-senders", () => ({
	requireExternalSender: vi.fn((id: string) => {
		if (id !== "cli") throw new Error(`Unknown external sender "${id}".`);
		return { id, label: "CLI" };
	}),
}));

describe("message.send / message.sendAsSender — the sender guards", () => {
	// These keep a sender's message out of tasks.json and away from a task's own
	// identity; the CLI refuses the same shapes first, but other socket clients exist.
	beforeEach(() => {
		vi.mocked(data.loadProjects).mockResolvedValue([makeProject()]);
		vi.mocked(data.loadVirtualProjects).mockResolvedValue([]);
		vi.mocked(data.getProject).mockResolvedValue(makeProject());
		vi.mocked(data.loadTasks).mockResolvedValue([makeTask()]);
	});
	const base = () => ({ taskId: makeTask().id, projectId: "proj-1", text: "ping", subject: "s" });

	it("refuses --agent, a plain message.send, and a task identity on a sender request, sending nothing", async () => {
		const handle = encodeAgentHandle({ paneId: "%3", sessionId: null, paneToken: "gen-1", agentProcess: "303@Mon Oct 26 09:00:00 2026" });
		const cases: Array<[string, Record<string, unknown>, string]> = [
			["message.sendAsSender", { agentHandle: handle }, "--agent"],
			["message.send", {}, "message.sendAsSender"],
			["message.sendAsSender", { sourceTaskId: makeTask().id }, "inside a task worktree"],
		];
		for (const [method, extra, error] of cases) {
			const resp = await handleRequest(makeRequest(method, { ...base(), asSender: "cli", ...extra }));
			expect(resp, error).toMatchObject({ ok: false, error: expect.stringContaining(error) });
		}
		expect(sendMessageImmediately).not.toHaveBeenCalled();
	});
});

describe("task.addLabels / task.removeLabels — merge, never replace", () => {
	const project = () => makeProject({ labels: [
		{ id: "lbl-1111-full", name: "a", color: "#000000" },
		{ id: "lbl-2222-full", name: "b", color: "#000000" },
		{ id: "lbl-3333-full", name: "c", color: "#000000" },
	] });
	function withTask(labelIds: string[]) {
		const task = makeTask({ labelIds });
		vi.mocked(data.getProject).mockResolvedValue(project());
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		vi.mocked(data.updateTaskWith).mockImplementation(async (_p, _id, mutator: any) => {
			const { updates, result } = await mutator(task);
			return { task: { ...task, ...updates }, result };
		});
		return task;
	}

	it("add keeps existing labels, resolves prefixes, and skips duplicates; remove drops only the named ones", async () => {
		withTask(["lbl-1111-full"]);
		const resp = await handleRequest(makeRequest("task.addLabels", { taskId: makeTask().id, projectId: "proj-1", labelIds: ["lbl-2222", "lbl-1111-full"] }));
		expect(resp.ok).toBe(true);
		expect((resp.data as { labelIds: string[] }).labelIds).toEqual(["lbl-1111-full", "lbl-2222-full"]);
		expect(data.updateTask).not.toHaveBeenCalled();

		withTask(["lbl-1111-full", "lbl-2222-full", "lbl-3333-full"]);
		const removed = await handleRequest(makeRequest("task.removeLabels", { taskId: makeTask().id, projectId: "proj-1", labelIds: ["lbl-2222"] }));
		expect((removed.data as { labelIds: string[] }).labelIds).toEqual(["lbl-1111-full", "lbl-3333-full"]);
	});
});

/**
 * `dev3 pane` is only real if the CLI's method names are actually registered here.
 * A green module with no wire to it is the failure mode this block exists to stop.
 */
describe("pane.* — the CLI's own pane surface", () => {
	beforeEach(() => {
		vi.mocked(data.loadProjects).mockResolvedValue([makeProject()]);
		vi.mocked(data.getProject).mockResolvedValue(makeProject());
		vi.mocked(data.loadTasks).mockResolvedValue([makeTask()]);
	});

	it("refuses a task with no worktree, or one that is gone, before starting anything (no $HOME fallback)", async () => {
		const guard = await import("../task-workspace-guard");
		vi.mocked(guard.assertTaskWorkspacePresent).mockImplementationOnce((_project, path) => {
			throw new guard.TaskWorkspaceUnavailableError("missing", String(path));
		});
		const gone = await handleRequest(makeRequest("pane.run", { taskId: makeTask().id, command: "ls" }));
		expect(gone.ok).toBe(false);
		expect(gone.error).toContain("worktree is missing");
		vi.mocked(data.loadTasks).mockResolvedValue([makeTask({ worktreePath: "" })]);
		const none = await handleRequest(makeRequest("pane.run", { taskId: makeTask().id, command: "ls" }));
		expect(none.ok).toBe(false);
		expect(none.error).toContain("no worktree");
		expect(startPaneRun).not.toHaveBeenCalled();
	});
});

describe("agent.spawn account boundary", () => {
	it("rejects a socket-supplied account override, even an empty or null one", async () => {
		for (const accountId of ["account-b", "", null]) {
			const resp = await handleRequest(makeRequest("agent.spawn", {
				taskId: "test-task", agentId: "builtin-codex", configId: "codex-default", accountId,
			}));
			expect(resp, String(accountId)).toMatchObject({ ok: false, error: expect.stringContaining("Account selection is not supported") });
		}
	});
});

describe("handleRequest dispatch", () => {
	it("never writes a chat's mode or its bypass mark from a task request, whatever fields it carries", async () => {
		const project = makeProject();
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.loadTasks).mockResolvedValue([makeTask({ foreignCode: true })]);
		const forged = { foreignBypass: true, foreignCode: false, harnessChats: [{ foreignBypass: true }] };
		const ids = { taskId: "task-abc12345", projectId: "proj-1" };
		expect(await handleRequest(makeRequest("task.update", { ...ids, ...forged }))).toMatchObject({ ok: false, error: expect.stringContaining("Nothing to update") });
		vi.mocked(data.updateTask).mockClear().mockResolvedValue(makeTask());
		vi.mocked(data.updateTaskWith).mockClear();
		await handleRequest(makeRequest("task.update", { ...ids, ...forged, description: "New text" }));
		vi.mocked(createTask).mockClear().mockResolvedValue(makeTask());
		await handleRequest(makeRequest("task.create", { projectId: "proj-1", title: "X", ...forged }));
		expect(createTask).toHaveBeenCalledOnce();
		const written = JSON.stringify([vi.mocked(data.updateTask).mock.calls, vi.mocked(createTask).mock.calls]);
		expect(written).toContain("New text");
		for (const field of ["foreignBypass", "foreignCode"]) expect(written).not.toContain(field);
	});
});

describe("task.agentHook", () => {
	function mockAtomicHookUpdate(project: Project, initialTask: Task): void {
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.loadTasks).mockResolvedValue([initialTask]);
		vi.mocked(data.updateTaskWith).mockImplementation(async (_project, _taskId, mutator: any) => {
			const { updates, result } = await mutator(initialTask);
			return { task: { ...initialTask, ...updates }, result };
		});
	}

	it("gates an omp pane until the extension marks the approval's end; frees an agy pane on its own approval's end", async () => {
		{
			const project = makeProject();
			const task = makeTask({ status: "in-progress" });
			mockAtomicHookUpdate(project, task);
			const hook = (event: string, extra: Record<string, unknown> = {}) => handleRequest(makeRequest("task.agentHook", {
				taskId: task.id, projectId: project.id, harness: "omp", paneId: "%7", event, ...extra,
			}));
			try {
				await hook("PermissionRequest");
				expect(agentPromptLedger.isPromptOpen(task.id, "%7")).toBe(true);
				await hook("PostToolUse");
				expect(agentPromptLedger.isPromptOpen(task.id, "%7")).toBe(true);
				await hook("PostToolUse", { promptEnd: true });
				expect(agentPromptLedger.isPromptOpen(task.id, "%7")).toBe(false);
			} finally {
				agentPromptLedger.reset();
			}
		}
		vi.clearAllMocks();
		{
			const project = makeProject();
			const task = makeTask({ status: "in-progress" });
			mockAtomicHookUpdate(project, task);
			const hook = (paneId: string, event: string) => handleRequest(makeRequest("task.agentHook", {
				taskId: task.id, projectId: project.id, harness: "agy", paneId, event,
			}));
			try {
				await hook("%7", "PermissionRequest");
				await hook("%8", "PermissionRequest");
				await hook("%7", "PostToolUse");
				expect(agentPromptLedger.isPromptOpen(task.id, "%7")).toBe(false);
				expect(agentPromptLedger.isPromptOpen(task.id, "%8")).toBe(true);
			} finally {
				agentPromptLedger.reset();
				removeAgyPending(task.id, "%8");
			}
		}
	});

	describe("a Codex turn that ends on an API error", () => {
		const ERROR = "unexpected status 403 Forbidden: This reasoning level isn't available for the selected model.";

		async function armAndFail(sessionId: string, interactive = true, message = ERROR): Promise<Task> {
			const project = makeProject();
			const task = makeTask({ status: "in-progress" });
			mockAtomicHookUpdate(project, task);
			await handleRequest(makeRequest("task.agentHook", {
				taskId: task.id, projectId: project.id, sessionId, event: "UserPromptSubmit", transcriptPath: `/tmp/rollout-${sessionId}.jsonl`,
			}));
			const calls = vi.mocked(codexTurnWatches.observe).mock.calls;
			const [input, onFailure] = calls[calls.length - 1]!;
			expect(input).toMatchObject({ taskId: task.id, sessionId, transcriptPath: `/tmp/rollout-${sessionId}.jsonl` });
			vi.mocked(isInteractiveCodexConversation).mockResolvedValueOnce(interactive);
			await onFailure({ ...input, message });
			return task;
		}

		it("parks the task in user-questions and names the error", async () => {
			const task = await armAndFail("errored-turn");
			expect(moveTask).toHaveBeenCalledWith(expect.objectContaining({ taskId: task.id, newStatus: "user-questions", skipQuestionsBadge: true }));
			expect(notifyFromCliDesktop).toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringContaining("403 Forbidden") }));
		});
	});

	it("logs hook order and status decisions without question or answer content", async () => {
		const project = makeProject();
		const task = makeTask({ status: "in-progress" });
		mockAtomicHookUpdate(project, task);
		await handleRequest(makeRequest("task.agentHook", {
			taskId: task.id, projectId: project.id, sessionId: "log-test",
			event: "PostToolUse", toolName: "request_user_input_async", toolUseId: "q",
			questionIds: ["fingerprint"], prompt: "private answer", toolInput: "private question",
		}));
		expect(hookInfo).toHaveBeenCalledWith("Codex lifecycle hook", {
			taskId: task.id, harness: "codex", sessionId: "log-test", event: "PostToolUse",
			toolName: "request_user_input_async", toolUseId: "q", pendingQuestions: true,
			previousStatus: "in-progress", targetStatus: "user-questions",
			actualStatus: "user-questions", moveAccepted: true, heldByOtherPane: false,
		});
		expect(JSON.stringify(hookInfo.mock.calls)).not.toContain("private");
		mockAtomicHookUpdate(project, makeTask({ status: "user-questions" }));
		await handleRequest(makeRequest("task.agentHook", {
			taskId: task.id, projectId: project.id, sessionId: "log-test", event: "SessionEnd",
		}));
	});

	it("maps each plain lifecycle event to its column", async () => {
		const cases: Array<[event: string, from: Task["status"], autoReview: boolean, to: Task["status"]]> = [
			["UserPromptSubmit", "review-by-user", false, "in-progress"],
			["PermissionRequest", "in-progress", false, "user-questions"],
			["PostToolUse", "user-questions", false, "in-progress"],
			["Stop", "in-progress", false, "review-by-user"],
			["Stop", "in-progress", true, "review-by-ai"],
			["Stop", "review-by-ai", true, "review-by-user"],
			["Stop", "user-questions", true, "user-questions"],
		];
		for (const [event, from, autoReviewEnabled, to] of cases) {
			const project = makeProject({ autoReviewEnabled });
			const task = makeTask({ status: from });
			mockAtomicHookUpdate(project, task);
			const response = await handleRequest(makeRequest("task.agentHook", { taskId: task.id, projectId: project.id, event }));
			expect((response.data as Task).status, `${event} from ${from}, autoReview=${autoReviewEnabled}`).toBe(to);
		}
		// The automatic-review Stop goes through moveTask's guarded move.
		expect(moveTask).toHaveBeenCalledWith(expect.objectContaining({ newStatus: "review-by-ai", ifStatus: "in-progress,user-questions" }));
	});
});

// B1 (Seq 2003 review): no hook path may start a To Do card again — a hook from an
// agent that outlived a reset would otherwise launch a fresh, unconsented run.
describe("hooks never activate a To Do task", () => {
	function stubTodo(): { project: Project; task: Task } {
		const project = makeProject();
		const task = makeTask({ status: "todo", worktreePath: null, branchName: null });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		vi.mocked(data.updateTaskWith).mockImplementation(async (_project, _taskId, mutator: any) => {
			const { updates, result } = await mutator(task);
			return { task: { ...task, ...updates }, result };
		});
		return { project, task };
	}

	it("no task.agentHook event, a pending question included, moves a To Do task (Codex/OMP/Copilot)", async () => {
		const events: Array<[string, string]> = [
			...["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PermissionRequest", "Stop"].map((e) => [e, "Bash"] as [string, string]),
			["PreToolUse", "request_user_input"],
		];
		for (const [event, toolName] of events) {
			const { project, task } = stubTodo();
			const response = await handleRequest(makeRequest("task.agentHook", {
				taskId: task.id, projectId: project.id, sessionId: `todo-${event}-${toolName}`, event, toolName, toolUseId: "t1",
			}));
			expect(response.ok, `${event} ${toolName}`).toBe(true);
		}
		expect(moveTask).not.toHaveBeenCalled();
		expect(activateTask).not.toHaveBeenCalled();
	});
});

describe("task.claudeStopFailure", () => {
	const LIMIT_MESSAGE = "You've hit your session limit · resets 3:40pm (Asia/Jerusalem)";

	function stub(project: Project, task: Task): void {
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
	}

	it("parks a rate-limited turn in user-questions and names the reset time", async () => {
		const project = makeProject();
		const task = makeTask({ status: "in-progress" });
		stub(project, task);

		const response = await handleRequest(makeRequest("task.claudeStopFailure", {
			taskId: task.id,
			projectId: project.id,
			error: "rate_limit",
			lastAssistantMessage: LIMIT_MESSAGE,
		}));

		expect((response.data as { task: Task }).task.status).toBe("user-questions");
		expect(moveTask).toHaveBeenCalledWith(expect.objectContaining({ newStatus: "user-questions", skipQuestionsBadge: true, usageLimit: expect.any(Object) }));
		expect(pushCliAttention).not.toHaveBeenCalled(); // not suppressed → pushed live
		expect(notifyFromCliDesktop).toHaveBeenCalledWith(expect.objectContaining({ body: LIMIT_MESSAGE }));
	});
});

describe("task.update: start branch", () => {
	const project = makeProject();
	const stranded = makeTask({ id: "stranded-11111111", seq: 21, status: "todo", worktreePath: null, branchName: null, existingBranch: "origin/gone" });

	beforeEach(() => {
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.loadTasks).mockResolvedValue([stranded]);
		vi.mocked(setTaskStartBranch).mockReset();
		vi.mocked(setTaskStartBranch).mockResolvedValue({ ...stranded, existingBranch: null } as Task);
	});

	it("--no-branch clears the ref and --branch sets it, both through the shared operation", async () => {
		const cleared = await handleRequest(makeRequest("task.update", { taskId: "seq:21", projectId: "proj-1", noBranch: true }));
		expect(cleared.ok).toBe(true);
		expect(setTaskStartBranch).toHaveBeenLastCalledWith(project, stranded.id, null);

		const set = await handleRequest(makeRequest("task.update", { taskId: "seq:21", projectId: "proj-1", branch: " origin/feat/x " }));
		expect(set.ok).toBe(true);
		expect(setTaskStartBranch).toHaveBeenLastCalledWith(project, stranded.id, " origin/feat/x ");
	});
});

describe("task.update / task.create: start after", () => {
	const project = makeProject();
	const prereq = makeTask({ id: "prereq-11111111", seq: 12, status: "in-progress" });
	const waiting = makeTask({ id: "waiting-22222222", seq: 13, status: "todo", worktreePath: null, branchName: null });

	beforeEach(() => {
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.updateTask).mockImplementation(async (_p, _id, updates) => ({ ...waiting, ...updates }) as Task);
		vi.mocked(getPushMessage).mockReturnValue(vi.fn());
	});

	it("arms the condition from a person at a terminal, with no agent recorded", async () => {
		vi.mocked(data.loadTasks).mockResolvedValue([prereq, waiting]);
		const resp = await handleRequest(makeRequest("task.update", { taskId: "seq:13", projectId: "proj-1", startAfter: "seq:12", until: "merged" }));
		expect(resp.ok).toBe(true);
		const patch = vi.mocked(data.updateTask).mock.calls[0]![2] as Partial<Task>;
		expect(patch.launchAfter).toMatchObject({ taskId: prereq.id, seq: 12, until: "merged" });
		expect(patch.launchAfter?.armedBy).toBeUndefined();
	});

	it("task.create arms the condition on the new task", async () => {
		vi.mocked(data.loadTasks).mockResolvedValue([prereq]);
		vi.mocked(createTask).mockResolvedValue(waiting);
		const resp = await handleRequest(makeRequest("task.create", { projectId: "proj-1", title: "Next", startAfter: "seq:12", until: "merged" }));
		expect(resp.ok).toBe(true);
		const patch = vi.mocked(data.updateTask).mock.lastCall![2] as Partial<Task>;
		expect(patch.launchAfter).toMatchObject({ taskId: prereq.id, seq: 12, until: "merged" });
	});
});

describe("task.show", () => {
	it("resolves an id, an 8+ char prefix and a seq:<N> across projects; refuses short, ambiguous and unknown refs", async () => {
		const project = makeProject();
		const task = makeTask({ id: "task-abc12345-aaaa-uuid", seq: 42 });
		const sibling = makeTask({ id: "task-abc12345-bbbb-uuid", seq: 2 });
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadVirtualProjects).mockResolvedValue([]);
		vi.mocked(data.loadTasks).mockResolvedValue([task, sibling]);

		for (const ref of [task.id, "task-abc12345-a", "seq:42"]) {
			const resp = await handleRequest(makeRequest("task.show", { taskId: ref }));
			expect(resp.data, ref).toEqual(task);
		}
		const misses: Array<[string, string]> = [["task-ab", "Task not found"], ["task-abc12345", "Ambiguous"], ["nonexistent", "Task not found"]];
		for (const [ref, error] of misses) {
			const resp = await handleRequest(makeRequest("task.show", { taskId: ref }));
			expect(resp, ref).toMatchObject({ ok: false, error: expect.stringContaining(error) });
		}

		// A task that lives only on a virtual (Operations) board is scanned too.
		const ops = makeProject({ id: "ops", kind: "virtual", builtin: true });
		vi.mocked(data.loadProjects).mockResolvedValue([]);
		vi.mocked(data.loadVirtualProjects).mockResolvedValue([ops]);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		expect((await handleRequest(makeRequest("task.show", { taskId: "task-abc12345" }))).data).toEqual(task);
	});
});

describe("devServer.*", () => {
	it("starts a dev server in the background, and restarts via restartDevServer, not a bare start", async () => {
		{
			const project = makeProject();
			const task = makeTask({ id: "task-abc12345-1111-2222-3333-444444444444" });
			const status = { taskId: task.id, running: true, devSessionName: "dev3-dev-task-abc1" };
			vi.mocked(data.getProject).mockResolvedValue(project);
			vi.mocked(data.loadTasks).mockResolvedValue([task]);
			vi.mocked(runDevServer).mockResolvedValue(status as any);

			const resp = await handleRequest(makeRequest("devServer.start", {
				projectId: "proj-1",
				taskId: "task-abc1",
			}));

			expect(resp.ok).toBe(true);
			expect(runDevServer).toHaveBeenCalledWith({ taskId: task.id, projectId: project.id });
			// A CLI start never carries `focus`, so its pane opens in the background.
			expect(vi.mocked(runDevServer).mock.calls[0][0]).not.toHaveProperty("focus");
			expect(resp.data).toEqual(status);
		}
		vi.clearAllMocks();
		{
			const project = makeProject();
			const task = makeTask({ id: "task-abc12345-1111-2222-3333-444444444444" });
			const status = { taskId: task.id, running: true, devSessionName: "dev3-dev-task-abc1" };
			vi.mocked(data.getProject).mockResolvedValue(project);
			vi.mocked(data.loadTasks).mockResolvedValue([task]);
			vi.mocked(restartDevServer).mockResolvedValue(status as any);

			const resp = await handleRequest(makeRequest("devServer.restart", {
				projectId: "proj-1",
				taskId: "task-abc1",
			}));

			expect(resp.ok).toBe(true);
			expect(restartDevServer).toHaveBeenCalledWith({ taskId: task.id, projectId: project.id });
			expect(runDevServer).not.toHaveBeenCalled();
			expect(resp.data).toEqual(status);
		}
	});
});

describe("task.create", () => {
	it("creates task with title only (no description) and pushes message", async () => {
		const project = makeProject();
		const task = makeTask({ status: "todo" });
		const pushFn = vi.fn();

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(createTask).mockResolvedValue(task);
		vi.mocked(getPushMessage).mockReturnValue(pushFn);

		const resp = await handleRequest(
			makeRequest("task.create", { projectId: "proj-1", title: "New task" }),
		);
		expect(resp.ok).toBe(true);
		expect(createTask).toHaveBeenCalledWith({ projectId: "proj-1", description: "New task", createSource: "cli" });
		expect(pushFn).toHaveBeenCalledWith("taskUpdated", { projectId: "proj-1", task });

		// No window to push to is not an error.
		vi.mocked(getPushMessage).mockReturnValue(null);
		expect((await handleRequest(makeRequest("task.create", { projectId: "proj-1", title: "New task" }))).ok).toBe(true);
	});

	describe("epic", () => {
		const parentProject = makeProject({ id: "proj-2", name: "Backend" });
		const payments = { id: "epicpay1-0000-1111-2222-333333333333", name: "Payments v2", color: "#3b82f6", archived: false, createdAt: 0 };
		const closed = { id: "epicold1-0000-1111-2222-333333333333", name: "Old effort", color: "#ef4444", archived: true, createdAt: 0 };

		function wire(parentEpicId?: string) {
			epicStore.epics = [{ ...payments }, { ...closed }];
			const parent = makeTask({ id: "parent-0000-1111-2222-333333333333", projectId: "proj-2", seq: 7, ...(parentEpicId ? { epicId: parentEpicId } : {}) });
			const project = makeProject();
			vi.mocked(data.getProject).mockResolvedValue(project);
			vi.mocked(data.loadProjects).mockResolvedValue([project, parentProject]);
			vi.mocked(data.loadVirtualProjects).mockResolvedValue([]);
			vi.mocked(data.loadTasks).mockImplementation(async (p) => (p.id === "proj-2" ? [parent] : []));
			vi.mocked(createTask).mockResolvedValue(makeTask({ status: "todo" }));
			vi.mocked(getPushMessage).mockReturnValue(vi.fn());
			return parent;
		}

		it("lets a dev3 coordinator create epics only through its own proven agent", async ({ onTestFinished }) => {
			setOwnHarnessEnabled(true);
			onTestFinished(() => setOwnHarnessEnabled(false));
			const parent = { ...wire(undefined), taskType: "coordinator" as const, agentId: "builtin-dev3" };
			vi.mocked(data.loadTasks).mockImplementation(async (p) => (p.id === "proj-2" ? [parent] : []));
			const asTerminal = await handleRequest(makeRequest("epic.create", { name: "Joined", sourceTaskId: "parent-0", sourcePaneId: "%5", sourcePid: 7 }));
			expect(asTerminal.error).toMatch(/^epic-create-forbidden: /);
			const noSigns = await handleRequest(makeRequest("epic.create", { name: "Unproven", sourceTaskId: "parent-0" }));
			expect(noSigns.error).toMatch(/^epic-create-forbidden: /);
			const proof = dev3AgentProofEnv(parent.id).DEV3_AGENT_PROOF;
			const asOwn = await handleRequest(makeRequest("epic.create", { name: "Own", sourceTaskId: "parent-0", sourceDev3Proof: proof }));
			expect(asOwn.ok).toBe(true);
			expect(epicStore.epics.map((e) => e.name)).toEqual(["Payments v2", "Old effort", "Own"]);
		});
	});
});

describe("ui.show-image", () => {
	it("retains image history beyond the previous per-task cap", async () => {
		const project = makeProject();
		const existing: SharedImage[] = Array.from({ length: 50 }, (_, index) => ({
			id: `old-${index}`,
			storedPath: `/wt/shared-images/old-${index}.png`,
			originalPath: `/tmp/old-${index}.png`,
			name: `old-${index}.png`,
			mime: "image/png",
			bytes: 10,
			createdAt: index,
		}));
		const task = makeTask({ sharedImages: existing });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		let persisted: Task | undefined;
		vi.mocked(data.updateTaskWith).mockImplementation(async (_project, _taskId, mutator) => {
			const { updates, result } = await (mutator as (t: Task) => { updates: Partial<Task>; result: unknown })(task);
			persisted = { ...task, ...updates };
			return { task: persisted, result } as never;
		});

		await handleRequest(makeRequest("ui.show-image", { taskId: task.id, projectId: project.id, paths: ["/tmp/new.png"] }));

		expect(persisted?.sharedImages?.map((image) => image.id)).toEqual([
			...existing.map((image) => image.id),
			"img-/tmp/new.png",
		]);
	});
});

describe("ui.show-artifact", () => {
	it("stores HTML plus local assets and pushes taskUpdated + cliShowArtifact", async () => {
		const project = makeProject();
		const task = makeTask({ seq: 14 });
		const pushFn = vi.fn();
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		vi.mocked(getPushMessage).mockReturnValue(pushFn as never);
		vi.mocked(data.updateTaskWith).mockImplementation(async (_project, _taskId, mutator) => {
			const { updates, result } = await (mutator as (t: Task) => { updates: Partial<Task>; result: unknown })(task);
			return { task: { ...task, ...updates }, result } as never;
		});

		const response = await handleRequest(makeRequest("ui.show-artifact", {
			taskId: task.id,
			projectId: project.id,
			htmlPath: "/tmp/report.html",
			assetPaths: ["/tmp/app.css", "/tmp/app.js", "/tmp/chart.png"],
			title: "Metrics",
		}));

		expect(response.ok).toBe(true);
		expect(saveSharedArtifact).toHaveBeenCalledWith(
			project,
			"/tmp/report.html",
			["/tmp/app.css", "/tmp/app.js", "/tmp/chart.png"],
			"Metrics",
			expect.objectContaining({ artifactId: undefined, forceNew: false }),
		);
		expect(pushFn).toHaveBeenCalledWith("taskUpdated", expect.objectContaining({ projectId: project.id }));
		expect(pushFn).toHaveBeenCalledWith(
			"cliShowArtifact",
			expect.objectContaining({ taskId: task.id, newCount: 1, taskSeq: task.seq, dev3Agent: false }),
		);

		task.agentId = "builtin-dev3";
		await handleRequest(makeRequest("ui.show-artifact", { taskId: task.id, projectId: project.id, htmlPath: "/tmp/report.html", title: "Metrics" }));
		expect(pushFn).toHaveBeenLastCalledWith("cliShowArtifact", expect.objectContaining({ dev3Agent: true }));
	});
});

describe("task.update", () => {
	it("opts a task in to self-completion when another task asks, and tells the user", async () => {
		const project = makeProject();
		const task = makeTask();
		const pushFn = vi.fn();
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		vi.mocked(data.updateTask).mockResolvedValue({ ...task, selfCompletion: true });
		vi.mocked(getPushMessage).mockReturnValue(pushFn);

		const resp = await handleRequest(makeRequest("task.update", {
			taskId: task.id, projectId: project.id, selfCompletion: true, sourceTaskId: "some-coordinator-task",
		}));

		expect(resp.ok).toBe(true);
		expect(data.updateTask).toHaveBeenCalledWith(project, task.id, { selfCompletion: true });
		expect(pushFn).toHaveBeenCalledWith("manualCompletionChanged", expect.objectContaining({ taskId: task.id, selfCompletion: true }));
		expect(clearMergeNotification).toHaveBeenCalledWith(task.id);
	});

	it("refuses a task opting itself in to self-completion", async () => {
		const project = makeProject();
		const task = makeTask();
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);

		const resp = await handleRequest(makeRequest("task.update", {
			taskId: task.id, projectId: project.id, selfCompletion: true, sourceTaskId: task.id,
		}));

		expect(resp.ok).toBe(false);
		expect(resp.error).toContain("cannot opt itself in");
		expect(data.updateTask).not.toHaveBeenCalled();
	});

	it("qualifies refs in a description written from a task on another board", async () => {
		const project = makeProject();
		const task = makeTask({ customTitle: "Mine" });
		const writer = makeTask({ id: "writer-00-1111-2222-333333333333", projectId: "proj-2", seq: 9 });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.loadProjects).mockResolvedValue([project, makeProject({ id: "proj-2", name: "Other" })]);
		vi.mocked(data.loadVirtualProjects).mockResolvedValue([]);
		vi.mocked(data.loadTasks).mockImplementation(async (p) => (p.id === "proj-2" ? [writer] : [task]));
		vi.mocked(data.updateTask).mockImplementation(async (_p, _id, change) => ({ ...task, ...change }));
		vi.mocked(getPushMessage).mockReturnValue(null);

		await handleRequest(makeRequest("task.update", { taskId: task.id, projectId: "proj-1", description: "blocked on seq:60", sourceTaskId: writer.id }));
		await handleRequest(makeRequest("task.update", { taskId: task.id, projectId: "proj-1", description: "blocked on seq:60", sourceTaskId: task.id }));
		await handleRequest(makeRequest("task.update", { taskId: task.id, projectId: "proj-1", description: "blocked on seq:60" }));
		expect(vi.mocked(data.updateTask).mock.calls.map((c) => c[2].description))
			.toEqual(["blocked on seq:proj-2/60", "blocked on seq:60", "blocked on seq:60"]);
	});

	it("leaves the target board's own refs alone when another board's agent edits its description", async () => {
		const project = makeProject();
		const task = makeTask({ customTitle: "Mine", description: "Goal.\nAfter seq:3 lands." });
		const writer = makeTask({ id: "writer-00-1111-2222-333333333333", projectId: "proj-2", seq: 9 });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.loadProjects).mockResolvedValue([project, makeProject({ id: "proj-2", name: "Other" })]);
		vi.mocked(data.loadVirtualProjects).mockResolvedValue([]);
		vi.mocked(data.loadTasks).mockImplementation(async (p) => (p.id === "proj-2" ? [writer] : [task]));
		vi.mocked(data.updateTask).mockImplementation(async (_p, _id, change) => ({ ...task, ...change }));
		vi.mocked(getPushMessage).mockReturnValue(null);

		await handleRequest(makeRequest("task.update", {
			taskId: task.id, projectId: "proj-1", description: "Goal.\nAfter seq:3 lands.\nAlso waits on seq:60.", sourceTaskId: writer.id,
		}));
		expect(vi.mocked(data.updateTask).mock.calls[0]![2].description).toBe("Goal.\nAfter seq:3 lands.\nAlso waits on seq:proj-2/60.");
	});

	// Issue #564 — agent following its skill must not overwrite a title the user
	// already set via the UI. The CLI is the agent-facing entry point; refuse to
	// overwrite the title when titleEditedByUser is true, unless --force is passed.
	it("preserves user-edited title when --title is provided without --force", async () => {
		const project = makeProject();
		const task = makeTask({ customTitle: "User-set title", titleEditedByUser: true });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		vi.mocked(getPushMessage).mockReturnValue(null);

		const resp = await handleRequest(
			makeRequest("task.update", {
				taskId: task.id,
				projectId: "proj-1",
				title: "Agent-proposed rename",
			}),
		);
		expect(resp.ok).toBe(true);
		// updateTask must NOT be called — nothing to write.
		expect(data.updateTask).not.toHaveBeenCalled();
		const result = resp.data as { task: Task; titlePreserved: boolean };
		expect(result.titlePreserved).toBe(true);
		expect(result.task.customTitle).toBe("User-set title");
	});
});

describe("cross-board note and overview refs", () => {
	const writerProject = makeProject({ id: "proj-2", name: "Coordinators" });
	const writer = makeTask({ id: "writer-0000-1111-2222-333333333333", projectId: "proj-2", seq: 40 });

	function wire(target: Task): void {
		const project = makeProject();
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.loadProjects).mockResolvedValue([project, writerProject]);
		vi.mocked(data.loadVirtualProjects).mockResolvedValue([]);
		vi.mocked(data.loadTasks).mockImplementation(async (p) => (p.id === "proj-2" ? [writer] : [target]));
		vi.mocked(data.updateTaskWith).mockImplementation(async (_project, _taskId, mutator) => {
			const { updates, result } = await (mutator as (t: Task) => { updates: Partial<Task>; result: unknown })(target);
			return { task: { ...target, ...updates }, result } as never;
		});
		vi.mocked(getPushMessage).mockReturnValue(null);
	}

	it("note.add from another board qualifies its bare refs", async () => {
		const target = makeTask({ notes: [] });
		wire(target);
		const resp = await handleRequest(makeRequest("note.add", { taskId: target.id, projectId: "proj-1", content: "See seq:7 and <pr:3>", sourceTaskId: writer.id }));
		expect(resp.ok).toBe(true);
		expect((resp.data as Task).notes?.[0]?.content).toBe("See seq:proj-2/7 and <pr:proj-2/3>");
	});
});

// moveTask itself is mocked here (see the top-level beforeEach); these pin what
// the socket hands it and the checks the adapter makes before calling it.
describe("task.move", () => {
	function wire(task: Task, project = makeProject()): void {
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		vi.mocked(getPushMessage).mockReturnValue(vi.fn());
	}

	it("hands moveTask an enforced, explicit move from any column, touching no worktree itself", async () => {
		const moves: Array<[Task["status"], Task["status"]]> = [
			["in-progress", "review-by-user"], ["todo", "in-progress"], ["completed", "in-progress"], ["cancelled", "in-progress"],
		];
		for (const [from, to] of moves) {
			vi.mocked(moveTask).mockClear();
			const task = makeTask({ status: from });
			wire(task);
			const resp = await handleRequest(makeRequest("task.move", { taskId: task.id, projectId: "proj-1", newStatus: to }));
			expect(resp.ok, `${from} → ${to}`).toBe(true);
			expect(moveTask).toHaveBeenCalledWith({
				taskId: task.id, projectId: "proj-1", newStatus: to,
				ifStatus: undefined, ifStatusNot: undefined, enforceAllowedTransition: true, explicitLaunch: true,
			});
		}
		expect(git.createWorktree).not.toHaveBeenCalled();
		expect(pty.destroySession).not.toHaveBeenCalled();
	});
});

describe("startSocketServer", () => {
	beforeAll(() => {
		(globalThis as any).Bun.listen = vi.fn();
	});

	it("keeps sockets for alive processes", () => {
		// Use a PID different from current process to avoid collision with socketPath cleanup
		const alivePid = 77777;
		const killSpy = vi.spyOn(process, "kill").mockReturnValue(true);

		vi.mocked(existsSync).mockReturnValue(true);
		vi.mocked(readdirSync).mockReturnValue([`${alivePid}.sock`] as any);

		startSocketServer();

		// Should have checked if process is alive (no throw = alive)
		expect(killSpy).toHaveBeenCalledWith(alivePid, 0);
		// Should NOT have removed the socket for the alive process via stale cleanup
		const unlinkCalls = vi.mocked(unlinkSync).mock.calls.map((c) => String(c[0]));
		const staleCalls = unlinkCalls.filter((p) => p.includes(`${alivePid}.sock`));
		expect(staleCalls).toHaveLength(0);

		killSpy.mockRestore();
	});
});

describe("vent.add", () => {
	it("takes nothing but the two agent families from the request", async () => {
		await handleRequest(makeRequest("vent.add", { name: "n", content: "c", agent: "acme-project", taskId: "t" }));
		expect(addVent).toHaveBeenCalledWith("n", "c", { version: "1.70.0", agent: undefined });
	});
});

// ---- `dev3 message --variant <i>` ----

describe("message.send — --variant narrows a variant group", () => {
	const V1 = "aaaaaaaa-1111-2222-3333-444444444444";
	const V2 = "bbbbbbbb-1111-2222-3333-444444444444";

	function group() {
		return [
			makeTask({ id: V1, seq: 42, groupId: "g1", variantIndex: 1 }),
			makeTask({ id: V2, seq: 42, groupId: "g1", variantIndex: 2 }),
		];
	}

	function scopeTo(tasks: Task[]) {
		vi.mocked(data.getProject).mockResolvedValue(makeProject());
		vi.mocked(data.loadTasks).mockResolvedValue(tasks);
	}

	it("resolves the member carrying that index instead of rejecting the shared seq", async () => {
		scopeTo(group());

		const resp = await handleRequest(
			makeRequest("message.send", { subject: "test subject", taskId: "seq:42", projectId: "proj-1", variantIndex: 2, text: "hi" }),
		);

		expect(resp.ok).toBe(true);
		expect(resp.data).toMatchObject({ taskId: V2 });
		expect(vi.mocked(sendMessageImmediately).mock.calls[0]?.[0]).toMatchObject({ id: V2 });
	});
});

describe("message.send — the sender's role travels to the envelope", () => {
	// The receiver's auto-mode classifier treats a coordinator's order as the
	// user's own words; it keys on this role, so the app must stamp it.
	const SENDER = "cccccccc-1111-2222-3333-444444444444";
	const TARGET = "dddddddd-1111-2222-3333-444444444444";

	function sendFrom(sender: Task, extra: Record<string, unknown> = {}) {
		const tasks = [sender, makeTask({ id: TARGET, seq: 2 })];
		vi.mocked(data.loadProjects).mockResolvedValue([makeProject()]);
		vi.mocked(data.loadVirtualProjects).mockResolvedValue([]);
		vi.mocked(data.getProject).mockResolvedValue(makeProject());
		vi.mocked(data.loadTasks).mockResolvedValue(tasks);
		vi.mocked(data.getTask).mockImplementation(async (_p, id) => tasks.find((t) => t.id === id)!);
		return handleRequest(
			makeRequest("message.send", { subject: "merge it", taskId: TARGET, projectId: "proj-1", sourceTaskId: SENDER, text: "merge", remindNever: true, ...extra }),
		);
	}

	it("grants a mixed coordinator's authority only to its verified primary, never the old pane or a forged chat handle", async ({ onTestFinished }) => {
		setOwnHarnessEnabled(true);
		onTestFinished(() => setOwnHarnessEnabled(false));
		const first = crypto.randomUUID();
		const second = crypto.randomUUID();
		const harnessChats = [first, second].map((id) => ({ id, accountId: "a", accountLabel: "A", configId: "c" }));
		const sender = makeTask({ id: SENDER, seq: 1, taskType: "coordinator", harnessChats, primaryChatId: second });
		const claim = (id: string) => ({ sourceChatId: id, sourceChatProof: harnessSenderEnv(SENDER, id).DEV3_CHAT_PROOF });
		for (const extra of [{}, { sourcePaneId: "%5", sourcePid: 777 }, claim(first), { ...claim(first), sourceChatId: second }]) {
			expect((await sendFrom(sender, extra)).ok).toBe(true);
			expect(vi.mocked(sendMessageImmediately).mock.lastCall?.[3]?.role).toBeUndefined();
		}
		expect((await sendFrom(sender, claim(second))).ok).toBe(true);
		const source = vi.mocked(sendMessageImmediately).mock.lastCall?.[3];
		expect(source).toMatchObject({ chatId: second, role: "coordinator" });
		expect(JSON.stringify(source)).not.toContain(claim(second).sourceChatProof);
		expect((await sendFrom(sender, { ...claim(second), agentHandle: `dev3-${first}`, taskId: sender.id })).ok).toBe(true);
		expect(vi.mocked(sendMessageImmediately).mock.lastCall?.[2]).toEqual({ kind: "pane", paneId: `dev3-${first}` });
		expect(vi.mocked(sendMessageImmediately).mock.lastCall?.[3]).toMatchObject({ chatId: second, role: "coordinator" });
		expect((await sendFrom(sender, { ...claim(second), agentHandle: `dev3-${first}` })).ok).toBe(false);
		expect((await sendFrom(sender, { ...claim(first), taskId: sender.id })).ok).toBe(true);
		expect(vi.mocked(sendMessageImmediately).mock.lastCall?.[3]).toMatchObject({ chatId: first });
		expect((await sendFrom(sender, { ...claim(second), taskId: sender.id })).ok).toBe(true);
		expect(vi.mocked(sendMessageImmediately).mock.lastCall?.[3]).toBeNull();
	});

	it("queues a dev3 coordinator's scheduled message with its role only on proof, and never stores the proof", async ({ onTestFinished }) => {
		setOwnHarnessEnabled(true);
		onTestFinished(() => setOwnHarnessEnabled(false));
		const sender = makeTask({ id: SENDER, seq: 1, taskType: "coordinator", agentId: "builtin-dev3" });
		const proof = dev3AgentProofEnv(SENDER).DEV3_AGENT_PROOF;
		const at = new Date(Date.now() + 3_600_000).toISOString();
		vi.mocked(scheduleMessage).mockImplementation(async (_project, task) => task as never);
		const queue = async (extra: Record<string, unknown>) => {
			const tasks = [sender, makeTask({ id: TARGET, seq: 2 })];
			vi.mocked(data.loadProjects).mockResolvedValue([makeProject()]);
			vi.mocked(data.loadVirtualProjects).mockResolvedValue([]);
			vi.mocked(data.getProject).mockResolvedValue(makeProject());
			vi.mocked(data.loadTasks).mockResolvedValue(tasks);
			vi.mocked(data.getTask).mockImplementation(async (_p, id) => tasks.find((t) => t.id === id)!);
			const resp = await handleRequest(makeRequest("message.schedule", { subject: "later", taskId: TARGET, projectId: "proj-1", sourceTaskId: SENDER, text: "merge", remindNever: true, at, ...extra }));
			if (resp.error) throw new Error(resp.error);
			return vi.mocked(scheduleMessage).mock.lastCall?.[2];
		};
		expect((await queue({}))?.source?.role).toBeUndefined();
		const queued = await queue({ sourceDev3Proof: proof });
		expect(queued?.source).toMatchObject({ taskId: SENDER, dev3Agent: true, role: "coordinator" });
		expect(JSON.stringify(vi.mocked(scheduleMessage).mock.calls)).not.toContain(proof);
	});

	it("stamps a dev3 agent's own reminder only on proof: a forged or missing one, or another task's, stays unsigned", async ({ onTestFinished }) => {
		setOwnHarnessEnabled(true);
		onTestFinished(() => setOwnHarnessEnabled(false));
		const own = makeTask({ id: SENDER, seq: 1, agentId: "builtin-dev3" });
		vi.mocked(data.loadProjects).mockResolvedValue([makeProject()]);
		vi.mocked(data.loadVirtualProjects).mockResolvedValue([]);
		vi.mocked(data.getProject).mockResolvedValue(makeProject());
		vi.mocked(data.loadTasks).mockResolvedValue([own]);
		vi.mocked(data.getTask).mockResolvedValue(own);
		vi.mocked(scheduleMessage).mockImplementation(async (_project, task) => task as never);
		const at = new Date(Date.now() + 3_600_000).toISOString();
		const stamped = async (extra: Record<string, unknown>) => {
			const params = { subject: "later", taskId: SENDER, projectId: "proj-1", sourceTaskId: SENDER, text: "check CI", ...extra };
			expect((await handleRequest(makeRequest("message.schedule", { ...params, at }))).ok).toBe(true);
			expect((await handleRequest(makeRequest("message.send", params))).ok).toBe(true);
			return [vi.mocked(scheduleMessage).mock.lastCall?.[2]?.selfReminder, vi.mocked(sendMessageImmediately).mock.lastCall?.[4]?.selfReminder];
		};
		expect(await stamped({ sourceDev3Proof: dev3AgentProofEnv(SENDER).DEV3_AGENT_PROOF })).toEqual([true, true]);
		for (const unproven of [{}, { sourceDev3Proof: "f".repeat(64) }, { sourceDev3Proof: dev3AgentProofEnv(TARGET).DEV3_AGENT_PROOF }, { sourceTaskId: undefined, sourceDev3Proof: dev3AgentProofEnv(SENDER).DEV3_AGENT_PROOF }]) {
			expect(await stamped(unproven), JSON.stringify(unproven)).toEqual([undefined, undefined]);
		}
	});
});

