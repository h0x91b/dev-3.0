/**
 * The optional terminal of a dev3 task: a tmux session that exists only while terminal agents
 * joined through `+ Agent` (or `dev3 agent spawn`) run in it. dev3's own conversation stays the
 * task's primary agent throughout; this session never decides the card, its agent or its life.
 * Why: decisions/2026/12/21/external-agents-in-dev3-tasks.md.
 */

import type { Project, Task } from "../../../shared/types";
import { hasExternalAgents, isDev3Variant } from "../../../shared/dev3-agent";
import * as data from "../../data";
import * as pty from "../../pty-server";
import type { AuxPaneHandle } from "../../task-aux-panes";
import { DEFAULT_TMUX_SOCKET } from "../../tmux";
import { getPushMessage, log } from "../shared-pure";
import { setTmuxSessionPortEnv } from "./dev-servers";
import { findTaskAcrossProjects } from "./task-state";
import { waitForTaskTmuxSession } from "./task-launch";

const locks = new Map<string, Promise<unknown>>();

/** One terminal change at a time per dev3 task: two agents joining at once must not both open the session. */
export function withDev3TerminalLock<T>(taskId: string, run: () => Promise<T>): Promise<T> {
	const previous = locks.get(taskId) ?? Promise.resolve();
	const next = previous.catch(() => {}).then(run);
	const tail = next.catch(() => {});
	locks.set(taskId, tail);
	void tail.then(() => {
		if (locks.get(taskId) === tail) locks.delete(taskId);
	});
	return next;
}

function socketOf(task: Task): string {
	return task.tmuxSocket ?? DEFAULT_TMUX_SOCKET;
}

export async function dev3TerminalAlive(task: Task): Promise<boolean> {
	return pty.tmuxSessionExists(task.id, socketOf(task));
}

/** Start the dev3 task's session with the joining agent as its first and only pane. */
export async function openDev3TerminalSession(project: Project, task: Task, worktreePath: string, tmuxCommand: string): Promise<AuxPaneHandle> {
	const socket = socketOf(task);
	// A session that ended still sits in memory as dead; `-A` would attach to nothing.
	if (pty.hasSession(task.id)) await pty.destroySessionAwaited(task.id, socket);
	pty.createSession(task.id, project.id, worktreePath, tmuxCommand, { DEV3_TASK_ID: task.id, DEV3_WORKTREE_ROOT: worktreePath }, socket);
	await waitForTaskTmuxSession(task.id, socket);
	await setTmuxSessionPortEnv(task.id, socket);
	const [paneId] = await pty.listPaneIds(task.id, socket);
	if (!paneId) throw new Error("the new terminal session has no pane");
	log.info("Opened a dev3 task's terminal for a joining agent", { taskId: task.id.slice(0, 8), paneId });
	return { backend: "tmux", paneId };
}

/**
 * Reattach the view to a session that outlived the app. The command only runs if the session
 * vanished in between, and then exits at once rather than leaving a stray shell.
 */
export async function attachDev3TerminalSession(project: Project, task: Task): Promise<boolean> {
	if (!task.worktreePath || !hasExternalAgents(task) || !(await dev3TerminalAlive(task))) return false;
	pty.createSession(task.id, project.id, task.worktreePath, "true", { DEV3_TASK_ID: task.id, DEV3_WORKTREE_ROOT: task.worktreePath }, socketOf(task));
	return true;
}

/**
 * The session is gone (last agent exited, hibernate, reboot): the task is native-only again.
 * Clears the agents' entries and nothing else — status, primary and conversation stay as they are.
 */
export async function forgetEndedDev3Terminal(taskId: string): Promise<void> {
	try {
		const { project, task } = await findTaskAcrossProjects(taskId);
		if (!project || !task || !isDev3Variant(task) || !task.sessionState?.panes?.length) return;
		await withDev3TerminalLock(taskId, async () => {
			if (await dev3TerminalAlive(task)) return;
			const { task: updated, result: changed } = await data.updateTaskWith(project, taskId, (current) => (
				isDev3Variant(current) && current.sessionState?.panes?.length
					? { updates: { sessionState: { panes: [] } }, result: true }
					: { updates: {}, result: false }
			));
			if (!changed) return;
			log.info("A dev3 task's terminal ended: back to its own agent only", { taskId: taskId.slice(0, 8) });
			getPushMessage()?.("taskUpdated", { projectId: project.id, task: updated });
		});
	} catch (error) {
		log.warn("Could not clear an ended dev3 terminal (non-fatal)", { taskId: taskId.slice(0, 8), error: String(error) });
	}
}
