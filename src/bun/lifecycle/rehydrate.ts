import { existsSync } from "node:fs";
import { taskUsesWorktree, type Project, type Task } from "../../shared/types";
import * as data from "../data";
import * as git from "../git";
import { folderWorkDir } from "../task-folder";
import * as pty from "../pty-server";
import { DEFAULT_TMUX_SOCKET } from "../tmux";
import { log } from "../rpc-handlers/shared";
import { taskTerminalBackendIdentity } from "../task-terminal-backend";
import { nativeTaskPanesAlive } from "../native-task-panes";
import { dispatchLifecycleEvent } from "./service";
import { isHarnessTask } from "../harness-visibility";
import { foreignRunOwner } from "./run-ownership";
import { recoverHarnessTask } from "../harness-turn-status";

function shouldRehydrate(task: Task): boolean {
	return (!!task.runtimeState && task.runtimeState.runtime !== "idle")
		|| task.preparing === true
		|| (!!task.worktreePath && task.status !== "completed" && task.status !== "cancelled");
}

function holdsLiveWorktree(task: Task): boolean {
	const runtime = task.runtimeState?.runtime;
	return !!task.worktreePath
		&& task.status !== "completed"
		&& task.status !== "cancelled"
		&& runtime !== "tearing-down"
		&& runtime !== "preparing"
		&& task.preparing !== true;
}

function expectedWorktreePath(project: Project, task: Task): string | null {
	if (task.worktreePath) return task.worktreePath;
	if (
		!task.preparing
		&& task.runtimeState?.runtime !== "preparing"
		&& task.runtimeState?.runtime !== "tearing-down"
	) return null;
	return folderWorkDir(project, task) ?? `${git.taskDir(project, task)}/worktree`;
}

/**
 * Is this task's terminal still live, on ITS backend?
 *
 * A native task must never be probed through tmux — a tmux `has-session` for it
 * would always answer "no" and the lifecycle machine would declare a perfectly
 * healthy host dead. Both branches only READ: the actual reattach happens when the
 * task is opened, so boot never binds a writer client (and never starts an idle
 * timer) for a session nobody is looking at.
 */
async function terminalStillAlive(task: Task): Promise<boolean> {
	if (taskTerminalBackendIdentity(task) === "tmux") {
		return pty.tmuxSessionExists(task.id, task.tmuxSocket ?? DEFAULT_TMUX_SOCKET);
	}
	try {
		return await nativeTaskPanesAlive(task.id);
	} catch (error) {
		log.warn("Lifecycle boot native presence probe failed", {
			taskId: task.id.slice(0, 8),
			error: String(error),
		});
		return false;
	}
}

async function rehydrateTask(project: Project, task: Task): Promise<void> {
	const worktreePath = expectedWorktreePath(project, task);
	const worktreeExists = worktreePath ? existsSync(worktreePath) : false;
	const terminalAlive = await terminalStillAlive(task);
	let branchName = task.branchName ?? null;
	// Worktrees created before open tasks were locked get their lock here, once per boot.
	if (taskUsesWorktree(project, task) && worktreeExists && worktreePath && holdsLiveWorktree(task)) {
		await git.lockTaskWorktree(project, worktreePath);
	}
	if (taskUsesWorktree(project, task) && worktreeExists && worktreePath && !branchName) {
		try {
			branchName = await git.getCurrentBranch(worktreePath);
		} catch (error) {
			log.warn("Lifecycle boot branch probe failed", {
				taskId: task.id.slice(0, 8),
				error: String(error),
			});
		}
	}
	await dispatchLifecycleEvent(project.id, task.id, {
		type: "bootObserved",
		reality: {
			worktreeExists,
			terminalAlive,
			worktreePath: worktreeExists ? worktreePath : null,
			branchName,
		},
	}, { project, task });
}

function protectedWorktreePaths(project: Project, tasks: Task[]): Set<string> {
	const paths = new Set<string>();
	for (const task of tasks) {
		// A harness task's worktree is never a stale run to recover, whether or not it is hidden.
		if (!shouldRehydrate(task) && !isHarnessTask(task)) continue;
		const path = expectedWorktreePath(project, task);
		if (path) paths.add(path);
	}
	return paths;
}

export async function rehydrateTaskLifecycles(): Promise<void> {
	const projects = [
		...await data.loadProjects(),
		...await data.loadVirtualProjects(),
	];
	const work: Promise<void>[] = [];
	for (const project of projects) {
		// Unfiltered: hidden harness tasks still own their worktrees.
		const tasks = await data.loadTasksUnfiltered(project);
		if (tasks.some((task) => taskUsesWorktree(project, task))) {
			try {
				await git.recoverStaleInitializingWorktrees(
					project,
					protectedWorktreePaths(project, tasks),
				);
			} catch (error) {
				log.warn("Lifecycle boot stale worktree recovery failed", {
					projectId: project.id.slice(0, 8),
					error: String(error),
				});
			}
		}
		for (const task of tasks) {
			// No tmux run to lose (design W7): only a card still saying a turn runs is put right.
			if (isHarnessTask(task)) {
				work.push(recoverHarnessTask({ projectId: project.id, taskId: task.id }));
				continue;
			}
			if (!shouldRehydrate(task)) continue;
			const owner = foreignRunOwner(task);
			if (owner) {
				log.info("Lifecycle boot left a run another live instance may own", {
					projectId: project.id.slice(0, 8),
					taskId: task.id.slice(0, 8),
					runtime: task.runtimeState?.runtime ?? "legacy-preparing",
					...(owner.kind === "owner" ? { ownerPid: owner.pid } : { unattributedPeers: owner.peerCount }),
				});
				continue;
			}
			work.push(rehydrateTask(project, task).catch((error) => {
				log.warn("Lifecycle boot rehydration failed", {
					projectId: project.id.slice(0, 8),
					taskId: task.id.slice(0, 8),
					error: String(error),
				});
			}));
		}
	}
	await Promise.all(work);
}
