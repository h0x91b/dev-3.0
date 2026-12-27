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
	dispatchLifecycleEvent: vi.fn((_project: string, _id: string, _event: unknown, snapshot: { task: Task }) => Promise.resolve(snapshot.task)),
}));

import * as data from "../../data";
import * as git from "../../git";
import * as pty from "../../pty-server";
import { discoverPeerSockets } from "../../instance-broadcast";
import { peerEndpointForPid } from "../../native-pane-owner";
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
});

describe("harness tasks at boot", () => {
	beforeEach(() => {
		vi.clearAllMocks();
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
});
