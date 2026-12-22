import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Task } from "../../../shared/types";

vi.mock("node:fs", () => ({
	existsSync: vi.fn(() => true),
}));

vi.mock("../../data", () => ({
	loadProjects: vi.fn(),
	loadVirtualProjects: vi.fn(() => Promise.resolve([])),
	loadTasksUnfiltered: vi.fn(),
	importLegacyHarnessTasks: vi.fn(() => Promise.resolve()),
}));

vi.mock("../../git", () => ({
	taskDir: vi.fn((_project: Project, task: Task) => `/managed/${task.id.slice(0, 8)}`),
	virtualWorkDir: vi.fn(),
	getCurrentBranch: vi.fn(() => Promise.resolve("fix/active")),
	recoverStaleInitializingWorktrees: vi.fn(() => Promise.resolve([])),
	lockTaskWorktree: vi.fn(() => Promise.resolve(true)),
}));

vi.mock("../../pty-server", () => ({
	tmuxSessionExists: vi.fn(() => Promise.resolve(true)),
	reattachNativeTaskSession: vi.fn(() => Promise.resolve(true)),
}));

vi.mock("../../native-task-panes", () => ({
	nativeTaskPanesAlive: vi.fn(() => Promise.resolve(true)),
}));

vi.mock("../../tmux", () => ({
	DEFAULT_TMUX_SOCKET: "dev3",
}));

vi.mock("../../rpc-handlers/shared", () => ({
	log: {
		info: vi.fn(),
		warn: vi.fn(),
	},
}));

vi.mock("../../instance-broadcast", () => ({
	discoverPeerSockets: vi.fn(() => []),
}));

vi.mock("../../native-pane-owner", () => ({
	peerEndpointForPid: vi.fn(() => null),
}));

vi.mock("../../rpc-handlers/harness-chats", () => ({
	recoverAddedChats: vi.fn(async () => {}),
}));

vi.mock("../../harness-turn-status", () => ({
	recoverHarnessTask: vi.fn(() => Promise.resolve()),
}));

vi.mock("../service", () => ({
	dispatchLifecycleEvent: vi.fn(() => Promise.resolve()),
}));

import * as data from "../../data";
import * as git from "../../git";
import { nativeTaskPanesAlive } from "../../native-task-panes";
import * as pty from "../../pty-server";
import { discoverPeerSockets } from "../../instance-broadcast";
import { peerEndpointForPid } from "../../native-pane-owner";
import { recoverAddedChats } from "../../rpc-handlers/harness-chats";
import { recoverHarnessTask } from "../../harness-turn-status";
import { dispatchLifecycleEvent } from "../service";
import { rehydrateTaskLifecycles } from "../rehydrate";

function project(): Project {
	return {
		id: "project-1",
		name: "Project",
		path: "/repo",
		setupScript: "",
		devScript: "",
		cleanupScript: "",
		defaultBaseBranch: "main",
		createdAt: "2026-07-22T00:00:00.000Z",
	};
}

function task(overrides: Partial<Task>): Task {
	return {
		id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
		seq: 1,
		projectId: "project-1",
		title: "Task",
		description: "Task",
		status: "todo",
		baseBranch: "main",
		worktreePath: null,
		branchName: null,
		groupId: null,
		variantIndex: null,
		agentId: null,
		configId: null,
		createdAt: "2026-07-22T00:00:00.000Z",
		updatedAt: "2026-07-22T00:00:00.000Z",
		...overrides,
	};
}

describe("rehydrateTaskLifecycles", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("recovers unowned initializing entries while protecting active worktrees", async () => {
		const currentProject = project();
		const activePath = "/managed/active/worktree";
		const activeTask = task({
			id: "active00-bbbb-cccc-dddd-eeeeeeeeeeee",
			status: "in-progress",
			worktreePath: activePath,
			branchName: "fix/active",
			runtimeState: { runtime: "running", updatedAt: 1 },
		});
		const staleTask = task({ id: "stale000-bbbb-cccc-dddd-eeeeeeeeeeee" });
		vi.mocked(data.loadProjects).mockResolvedValue([currentProject]);
		vi.mocked(data.loadTasksUnfiltered).mockResolvedValue([activeTask, staleTask]);

		await rehydrateTaskLifecycles();

		expect(git.recoverStaleInitializingWorktrees).toHaveBeenCalledTimes(1);
		const [recoveryProject, protectedPaths] = vi.mocked(git.recoverStaleInitializingWorktrees).mock.calls[0];
		expect(recoveryProject).toBe(currentProject);
		expect([...protectedPaths]).toEqual([activePath]);
	});
});

// Worktrees made before open tasks were locked get the lock on the first boot (h0x91b/dev-3.0#2552).
describe("boot locks open task worktrees", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	async function bootWith(tasks: Task[]): Promise<void> {
		vi.mocked(data.loadProjects).mockResolvedValue([project()]);
		vi.mocked(data.loadTasksUnfiltered).mockResolvedValue(tasks);
		await rehydrateTaskLifecycles();
	}

	it("locks the worktree of an open task that is waiting for review", async () => {
		await bootWith([task({ status: "review-by-user", worktreePath: "/managed/open/worktree", branchName: "fix/open" })]);

		expect(git.lockTaskWorktree).toHaveBeenCalledWith(expect.objectContaining({ id: "project-1" }), "/managed/open/worktree");
	});

	it("leaves a worktree that is being torn down or prepared unlocked", async () => {
		await bootWith([
			task({ id: "teardown-bbbb-cccc-dddd-eeeeeeeeeeee", status: "in-progress", worktreePath: "/managed/a/worktree", runtimeState: { runtime: "tearing-down", updatedAt: 1 } as Task["runtimeState"] }),
			task({ id: "prepare0-bbbb-cccc-dddd-eeeeeeeeeeee", status: "in-progress", worktreePath: "/managed/b/worktree", preparing: true }),
		]);

		expect(git.lockTaskWorktree).not.toHaveBeenCalled();
	});
});

// The boot probe only READS. Attaching here bound a writer client and started an
// idle timer for a session nobody was looking at; the real reattach belongs to
// opening the task.
describe("boot terminal probe", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	function bootReality(): { terminalAlive: boolean } {
		const [, , event] = vi.mocked(dispatchLifecycleEvent).mock.calls[0];
		return (event as { type: "bootObserved"; reality: { terminalAlive: boolean } }).reality;
	}

	async function bootWith(overrides: Partial<Task>): Promise<void> {
		vi.mocked(data.loadProjects).mockResolvedValue([project()]);
		vi.mocked(data.loadTasksUnfiltered).mockResolvedValue([
			task({ status: "in-progress", worktreePath: "/managed/active/worktree", branchName: "fix/active", ...overrides }),
		]);
		await rehydrateTaskLifecycles();
	}

	it("probes a native task for presence instead of reattaching to it, and reports what it found", async () => {
		await bootWith({ terminalBackend: "native" });

		expect(nativeTaskPanesAlive).toHaveBeenCalledTimes(1);
		expect(pty.reattachNativeTaskSession).not.toHaveBeenCalled();

		// It reports what the native probe found.
		vi.clearAllMocks();
		vi.mocked(nativeTaskPanesAlive).mockResolvedValueOnce(false);
		await bootWith({ terminalBackend: "native" });
		expect(bootReality().terminalAlive).toBe(false);
		expect(pty.tmuxSessionExists).not.toHaveBeenCalled();
	});

	it("keeps tmux has-session as the only probe for an unmarked task", async () => {
		await bootWith({});

		expect(pty.tmuxSessionExists).toHaveBeenCalledTimes(1);
		expect(nativeTaskPanesAlive).not.toHaveBeenCalled();
		expect(pty.reattachNativeTaskSession).not.toHaveBeenCalled();
		expect(bootReality().terminalAlive).toBe(true);
	});
});

// Incident 2026-11-01: a dev build booted while the installed app was creating a
// task's worktree, judged the run "interrupted by app restart", and deleted the
// worktree under it. Boot recovery must leave a live peer's run alone.
describe("boot recovery and runs owned by another instance", () => {
	const PEER_PID = 46641;

	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(false);
	});

	async function bootPreparing(runtimeState: Task["runtimeState"]): Promise<void> {
		vi.mocked(data.loadProjects).mockResolvedValue([project()]);
		vi.mocked(data.loadTasksUnfiltered).mockResolvedValue([
			task({ status: "in-progress", preparing: true, preparingStage: "creating-worktree", runtimeState }),
		]);
		await rehydrateTaskLifecycles();
	}

	it("does not touch a preparation or a tear-down stamped by a live peer", async () => {
		vi.mocked(peerEndpointForPid).mockReturnValue(`/sockets/${PEER_PID}.sock`);

		await bootPreparing({ runtime: "preparing", stage: "creating-worktree", runId: "r1", ownerPid: PEER_PID, updatedAt: 1 });

		expect(peerEndpointForPid).toHaveBeenCalledWith(PEER_PID);
		expect(dispatchLifecycleEvent).not.toHaveBeenCalled();

		// Nor a tear-down.
		await bootPreparing({ runtime: "tearing-down", stage: "completed", runId: "r1", ownerPid: PEER_PID, updatedAt: 1 });

		expect(dispatchLifecycleEvent).not.toHaveBeenCalled();
	});

	it("recovers a preparation whose owner is gone", async () => {
		vi.mocked(peerEndpointForPid).mockReturnValue(null);

		await bootPreparing({ runtime: "preparing", stage: "creating-worktree", runId: "r1", ownerPid: PEER_PID, updatedAt: 1 });

		expect(dispatchLifecycleEvent).toHaveBeenCalledTimes(1);
		expect(discoverPeerSockets).not.toHaveBeenCalled();
	});

	it("leaves an unstamped preparation alone while any peer is alive", async () => {
		vi.mocked(discoverPeerSockets).mockReturnValue([`/sockets/${PEER_PID}.sock`]);

		await bootPreparing({ runtime: "preparing", stage: "creating-worktree", runId: "r1", updatedAt: 1 });

		expect(dispatchLifecycleEvent).not.toHaveBeenCalled();
	});

	it("recovers an unstamped preparation when no peer is alive", async () => {
		vi.mocked(discoverPeerSockets).mockReturnValue([]);

		await bootPreparing({ runtime: "preparing", stage: "creating-worktree", runId: "r1", updatedAt: 1 });

		expect(dispatchLifecycleEvent).toHaveBeenCalledTimes(1);
	});

	it("still protects a skipped run's worktree from stale-entry recovery", async () => {
		vi.mocked(peerEndpointForPid).mockReturnValue(`/sockets/${PEER_PID}.sock`);

		await bootPreparing({ runtime: "preparing", stage: "creating-worktree", runId: "r1", ownerPid: PEER_PID, updatedAt: 1 });

		const [, protectedPaths] = vi.mocked(git.recoverStaleInitializingWorktrees).mock.calls[0];
		expect([...protectedPaths]).toEqual(["/managed/aaaaaaaa/worktree"]);
	});

	it("never consults peers for a running task", async () => {
		await bootPreparing({ runtime: "running", updatedAt: 1 });

		expect(discoverPeerSockets).not.toHaveBeenCalled();
		expect(peerEndpointForPid).not.toHaveBeenCalled();
		expect(dispatchLifecycleEvent).toHaveBeenCalledTimes(1);
	});
});

describe("harness tasks at boot", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("recovers added chats alongside a built-in coordinator without touching a terminal", async () => {
		const owner = task({
			agentId: "builtin-dev3", status: "in-progress", worktreePath: "/work", taskType: "coordinator",
			harnessChats: [{ id: "other", accountId: "a", accountLabel: "A", configId: "model" }],
		});
		vi.mocked(data.loadProjects).mockResolvedValue([project()]);
		vi.mocked(data.loadTasksUnfiltered).mockResolvedValue([owner]);
		await rehydrateTaskLifecycles();
		expect(recoverHarnessTask).toHaveBeenCalledTimes(1);
		expect(recoverAddedChats).toHaveBeenCalledWith(project(), owner);
		expect(pty.tmuxSessionExists).not.toHaveBeenCalled();
	});

	it("never treats a harness task as a lost terminal run, and keeps its worktree protected even while hidden", async () => {
		const harnessPath = "/harness/12345678/worktree";
		const harnessTask = task({
			id: "12345678-bbbb-cccc-dddd-eeeeeeeeeeee",
			status: "in-progress",
			worktreePath: harnessPath,
			agentId: "builtin-dev3",
			runtimeState: { runtime: "running", updatedAt: 1 },
		});
		vi.mocked(data.loadProjects).mockResolvedValue([project()]);
		vi.mocked(data.loadTasksUnfiltered).mockResolvedValue([harnessTask]);

		await rehydrateTaskLifecycles();

		expect(dispatchLifecycleEvent).not.toHaveBeenCalled();
		expect(pty.tmuxSessionExists).not.toHaveBeenCalled();
		const [, protectedPaths] = vi.mocked(git.recoverStaleInitializingWorktrees).mock.calls[0];
		expect([...protectedPaths]).toEqual([harnessPath]);
	});

	it.each(["preparing", "tearing-down"] as const)("puts right a harness run a restart cut short in %s", async (runtime) => {
		const harnessTask = task({
			id: "12345678-bbbb-cccc-dddd-eeeeeeeeeeee",
			status: "in-progress",
			worktreePath: "/harness/12345678/worktree",
			agentId: "builtin-dev3",
			runtimeState: { runtime, updatedAt: 1, runId: "run-1", targetStatus: "completed" } as Task["runtimeState"],
		});
		vi.mocked(data.loadProjects).mockResolvedValue([project()]);
		vi.mocked(data.loadTasksUnfiltered).mockResolvedValue([harnessTask]);

		await rehydrateTaskLifecycles();

		expect(dispatchLifecycleEvent).toHaveBeenCalledWith("project-1", harnessTask.id, expect.objectContaining({
			type: "bootObserved",
			reality: expect.objectContaining({ terminalAlive: false }),
		}), expect.anything());
		expect(pty.tmuxSessionExists).not.toHaveBeenCalled();
		expect(recoverHarnessTask).toHaveBeenCalledWith({ projectId: "project-1", taskId: harnessTask.id });
	});

	it("asks to put each harness card right, and only harness cards", async () => {
		const harnessTask = task({ id: "12345678-bbbb-cccc-dddd-eeeeeeeeeeee", status: "in-progress", agentId: "builtin-dev3" });
		const terminalTask = task({
			id: "87654321-bbbb-cccc-dddd-eeeeeeeeeeee",
			status: "in-progress",
			worktreePath: "/managed/87654321",
			runtimeState: { runtime: "running", updatedAt: 1 },
		});
		vi.mocked(data.loadProjects).mockResolvedValue([project()]);
		vi.mocked(data.loadTasksUnfiltered).mockResolvedValue([harnessTask, terminalTask]);

		await rehydrateTaskLifecycles();

		expect(recoverHarnessTask).toHaveBeenCalledTimes(1);
		expect(recoverHarnessTask).toHaveBeenCalledWith({ projectId: "project-1", taskId: harnessTask.id });
		// The terminal task in the same pass still goes through its own rehydration (review 2573 N5).
		expect(pty.tmuxSessionExists).toHaveBeenCalled();
	});
});
