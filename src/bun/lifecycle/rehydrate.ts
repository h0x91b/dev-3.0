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
import { isDev3Variant } from "../../shared/dev3-agent";
import { foreignRunOwner } from "./run-ownership";
import { judgeCutOffStart } from "./cut-off-start";
import { followCutOffStart, resumeHandoff } from "../cut-off-start-outcome";
import { recoverHarnessTask } from "../harness-turn-status";

function shouldRehydrate(task: Task): boolean {
	return (!!task.runtimeState && task.runtimeState.runtime !== "idle")
		|| task.preparing === true
		|| (!!task.worktreePath && task.status !== "completed" && task.status !== "cancelled");
}

/** A dev3 run cut short by a restart: its runtime must be put right like any other task's. */
function dev3RunInterrupted(task: Task): boolean {
	const runtime = task.runtimeState?.runtime;
	return task.preparing === true || runtime === "preparing" || runtime === "tearing-down";
}

function holdsLiveWorktree(task: Task): boolean {
	return !!task.worktreePath
		&& task.status !== "completed"
		&& task.status !== "cancelled"
		&& !dev3RunInterrupted(task);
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
	if (isDev3Variant(task)) return false;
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

async function rehydrateTask(project: Project, task: Task): Promise<Task> {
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
	const cutOffStart = judgeCutOffStart(task);
	const settled = await dispatchLifecycleEvent(project.id, task.id, {
		type: "bootObserved",
		reality: {
			worktreeExists,
			terminalAlive,
			worktreePath: worktreeExists ? worktreePath : null,
			branchName,
			...(cutOffStart ? { cutOffStart } : {}),
		},
	}, { project, task });
	if (task.pendingStart && cutOffStart) followCutOffStart(project, settled, task.pendingStart);
	return settled;
}

function protectedWorktreePaths(project: Project, tasks: Task[]): Set<string> {
	const paths = new Set<string>();
	for (const task of tasks) {
		// A harness task's worktree is never a stale run to recover, whether or not it is hidden.
		if (!shouldRehydrate(task) && !isDev3Variant(task)) continue;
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
		await data.importLegacyHarnessTasks(project).catch((error) => {
			log.warn("Importing legacy harness tasks failed; reads still show them", { projectId: project.id.slice(0, 8), error: String(error) });
		});
		// Unfiltered: hidden dev3 tasks still own their worktrees.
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
			const dev3 = isDev3Variant(task);
			if (task.awaitedApprovals?.length) {
				void import("../cli-socket/approval-answers").then(({ announceLostApprovals }) => announceLostApprovals(project, task))
					.catch((error) => log.warn("Could not say that an approval request was lost", { taskId: task.id.slice(0, 8), error: String(error) }));
			}
			if (task.pendingHandoff && !task.preparing && !foreignRunOwner(task)) resumeHandoff(project, task);
			const recoverChats = async () => {
				if (!task.harnessChats?.length || task.hibernated || !task.worktreePath) return;
				await (await import("../rpc-handlers/harness-chats")).recoverAddedChats(project, task)
					.catch((error) => log.warn("Chat recovery failed", { error: String(error) }));
			};
			if (dev3 && !dev3RunInterrupted(task)) {
				work.push(recoverHarnessTask({ projectId: project.id, taskId: task.id }));
				if (task.harnessChats?.length) work.push(recoverChats());
				continue;
			}
			if (!shouldRehydrate(task)) {
				if (task.harnessChats?.length) work.push(recoverChats());
				continue;
			}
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
			const rehydrated = rehydrateTask(project, task).catch((error) => {
				log.warn("Lifecycle boot rehydration failed", {
					projectId: project.id.slice(0, 8),
					taskId: task.id.slice(0, 8),
					error: String(error),
				});
				return task;
			});
			if (dev3) work.push(rehydrated.then((settled) => settled.preparing ? undefined : recoverHarnessTask({ projectId: project.id, taskId: task.id })));
			if (!dev3 || task.harnessChats?.length) work.push(rehydrated.then(recoverChats));
		}
	}
	await Promise.all(work);
	void import("../held-copies").then(({ returnHeldCopies }) => returnHeldCopies())
		.catch((error) => log.warn("Could not return the messages a closed dev3 held", { error: String(error) }));
	void import("../message-offers/service").then(({ releaseHeldOffers }) => releaseHeldOffers())
		.catch((error) => log.warn("Could not send the messages a restart held", { error: String(error) }));
}
