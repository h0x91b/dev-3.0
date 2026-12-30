/**
 * The optional terminal of a dev3 task: a tmux session (a native one on Windows) opened by a terminal agent that joined
 * (`+ Agent`, `dev3 agent spawn`) or by the user for a plain shell (`New terminal`). dev3's own
 * conversation stays the task's primary agent; this session never decides the card or its agent.
 * Why: decisions/2026/12/21/external-agents-in-dev3-tasks.md, decisions/2026/12/25/user-terminal-in-dev3-tasks.md.
 */

import { ACTIVE_STATUSES, type Project, type Task } from "../../../shared/types";
import { hasDev3Terminal, hasUserTerminal, isDev3Variant, newUserTerminal } from "../../../shared/dev3-agent";
import { listPaneIds, NATIVE_FIRST_PANE_ID } from "../../../shared/split-tree";
import { assertCanOpenUserTerminal } from "../../dev3-task-terminal";
import { nativeShellLaunch, nativeTaskPaneLayout, nativeTaskPanesAlive, splitNativeTaskPane } from "../../native-task-panes";
import { dev3ShellPromptEnv } from "../../shell-init";
import { openTerminalBackend } from "../../task-terminal-backend";
import { userShellEnv } from "../../harness-task-env";
import { getUserShell } from "../../shell-env";
import { assertTaskWorkspacePresent } from "../../task-workspace-guard";
import * as data from "../../data";
import * as pty from "../../pty-server";
import type { AuxPaneHandle } from "../../task-aux-panes";
import type { TerminalLaunchSpec } from "../../task-terminal-backend";
import { DEFAULT_TMUX_SOCKET, taskSessionName, tmux } from "../../tmux";
import { getPushMessage, log } from "../shared-pure";
import { setTmuxSessionPortEnv } from "./dev-servers";
import { findTaskAcrossProjects, markTerminalAttached } from "./task-state";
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
	if (openTerminalBackend(task) === "native") return pty.isNativeSessionSettling(task.id) || await nativeTaskPanesAlive(task.id);
	return pty.tmuxSessionExists(task.id, socketOf(task));
}

/**
 * The user's own shell in a task a dev3 chat leads: the session's first window, or one more window of a live one. The native
 * terminal has no windows, so there one more shell is a split.
 * `cwd` is where a further window starts; the first always starts in the worktree.
 */
export async function openUserTerminal(params: { projectId: string; taskId: string }, cwd?: string): Promise<Task> {
	const project = await data.getProject(params.projectId);
	return withDev3TerminalLock(params.taskId, async () => {
		const task = await data.getTask(project, params.taskId);
		assertCanOpenUserTerminal(task);
		if (task.hibernated || task.preparing || task.shuttingDown || !ACTIVE_STATUSES.includes(task.status) || !task.worktreePath) {
			throw new Error("The task is not running: wake it before opening a terminal.");
		}
		assertTaskWorkspacePresent(project, task.worktreePath, task);
		const socket = socketOf(task);
		const env = { ...await userShellEnv(project, task, task.worktreePath), DEV3_WORKTREE_ROOT: task.worktreePath };
		const backend = openTerminalBackend(task);
		const alive = await dev3TerminalAlive(task);
		const replacesEnded = !alive && !isDev3Variant(task);
		if (replacesEnded) await parkEndedPanes(project, task.id);
		if (backend === "native") {
			await openNativeShell(task, project.id, task.worktreePath, env);
		} else if (alive) {
			// A session an agent opened has no project env yet: on the session, so later windows and splits get it too.
			const session = taskSessionName(task.id);
			await Promise.all(Object.entries(env).map(([key, value]) => tmux.setEnvironment(session, key, value, { socket, bestEffort: true })));
			await tmux.newWindow({ target: `${session}:`, cwd: cwd ?? task.worktreePath, focus: true, socket });
		} else {
			if (pty.hasSession(task.id)) await pty.destroySessionAwaited(task.id, socket);
			pty.createSession(task.id, project.id, task.worktreePath, getUserShell(), env, socket);
			await waitForTaskTmuxSession(task.id, socket);
		}
		const { task: updated } = await data.updateTaskWith(project, task.id, (current) => ({
			updates: current.userTerminal ? {} : { userTerminal: newUserTerminal(backend) },
			result: null,
		}));
		if (replacesEnded) await markTerminalAttached(project, updated);
		log.info("Opened the user's terminal beside a dev3 chat", { taskId: task.id.slice(0, 8) });
		getPushMessage()?.("taskUpdated", { projectId: project.id, task: updated });
		return updated;
	});
}

/** The ended terminal's agents keep their conversations for Resume, never their pane ids: a new terminal hands those out again. */
export async function parkEndedPanes(project: Project, taskId: string): Promise<void> {
	await data.updateTaskWith(project, taskId, (current) => ({
		updates: current.sessionState?.panes.length
			? { sessionState: { panes: current.sessionState.panes.filter((pane) => !pane.hunter && !pane.columnAgent).map((pane) => ({ ...pane, paneId: null, parked: true })) } }
			: {},
		result: null,
	}));
}

async function openNativeShell(task: Task, projectId: string, cwd: string, env: Record<string, string>): Promise<void> {
	const tree = await nativeTaskPaneLayout(task.id);
	const from = tree && (tree.activePaneId ?? listPaneIds(tree)[0]);
	if (from) {
		await splitNativeTaskPane(task.id, from, "horizontal", { cwd, env, mainHalf: "manual" });
		return;
	}
	if (pty.hasSession(task.id)) await pty.destroySessionAwaited(task.id);
	await pty.createNativeTaskSession(task.id, projectId, cwd, nativeShellLaunch(cwd), { ...dev3ShellPromptEnv(cwd), ...env });
}

/** Start the session of a task a dev3 chat leads, with the joining agent as its first and only pane. */
export async function openAgentTerminalSession(project: Project, task: Task, worktreePath: string, launch: { tmux: string; native: TerminalLaunchSpec }): Promise<AuxPaneHandle> {
	const socket = socketOf(task);
	const env = { DEV3_TASK_ID: task.id, DEV3_WORKTREE_ROOT: worktreePath };
	// A session that ended still sits in memory as dead; `-A` would attach to nothing.
	if (pty.hasSession(task.id)) await pty.destroySessionAwaited(task.id, socket);
	if (openTerminalBackend(task) === "native") {
		await pty.createNativeTaskSession(task.id, project.id, worktreePath, launch.native, { ...dev3ShellPromptEnv(worktreePath), ...env });
		log.info("Opened a native terminal for a joining agent", { taskId: task.id.slice(0, 8) });
		return { backend: "native", paneId: NATIVE_FIRST_PANE_ID };
	}
	pty.createSession(task.id, project.id, worktreePath, launch.tmux, env, socket);
	await waitForTaskTmuxSession(task.id, socket);
	await setTmuxSessionPortEnv(task.id, socket);
	const [paneId] = await pty.listPaneIds(task.id, socket);
	if (!paneId) throw new Error("the new terminal session has no pane");
	log.info("Opened a terminal for a joining agent", { taskId: task.id.slice(0, 8), paneId });
	return { backend: "tmux", paneId };
}

/**
 * Reattach the view to a session that outlived the app. The command only runs if the session
 * vanished in between, and then exits at once rather than leaving a stray shell.
 */
export async function attachDev3TerminalSession(project: Project, task: Task): Promise<boolean> {
	if (!task.worktreePath || !hasDev3Terminal(task) || !(await dev3TerminalAlive(task))) return false;
	// Two views may ask at once: the first one's session serves both.
	if (pty.hasSession(task.id)) return true;
	if (openTerminalBackend(task) === "native") return pty.reattachNativeTaskSession(task.id, project.id, task.worktreePath);
	pty.createSession(task.id, project.id, task.worktreePath, "true", { DEV3_TASK_ID: task.id, DEV3_WORKTREE_ROOT: task.worktreePath }, socketOf(task));
	return true;
}

/** Parked entries count too: unlike {@link hasDev3Terminal}, this asks whether anything is left to clear. */
function hasTerminalRecord(task: Task): boolean {
	return hasUserTerminal(task) || (isDev3Variant(task) && !!task.sessionState?.panes?.length);
}

/**
 * The session is gone (last pane closed, hibernate, reboot): the task is native-only again.
 * Clears the user's terminal and, in a dev3 task, the agents' entries, which nothing resumes there. Status, primary and
 * conversation stay as they are.
 */
export async function forgetEndedDev3Terminal(taskId: string): Promise<void> {
	try {
		const { project, task } = await findTaskAcrossProjects(taskId);
		if (!project || !task || !hasTerminalRecord(task)) return;
		await withDev3TerminalLock(taskId, async () => {
			if (await dev3TerminalAlive(task)) return;
			const { task: updated, result: changed } = await data.updateTaskWith(project, taskId, (current) => (
				hasTerminalRecord(current)
					? { updates: { ...(isDev3Variant(current) ? { sessionState: { panes: [] } } : {}), ...(current.userTerminal ? { userTerminal: null } : {}) }, result: true }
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
