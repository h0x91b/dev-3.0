/**
 * Which agent pane is the task's main agent, by the user's choice.
 *
 * The main agent is the pane a task-addressed `dev3 message` reaches, the one whose turn
 * end moves the card, and the one resume relaunches first. It starts as the launch agent;
 * this moves the role to another live agent pane. See
 * `decisions/2026/12/08/choose-the-main-agent-pane.md`.
 */

import { primaryChat } from "./harness-sender";
import { isDev3Variant } from "../shared/dev3-agent";
import { withoutPromotion } from "../shared/harness-chats";
import type { PaneSessionEntry, Project, Task } from "../shared/types";
import { DEV3_STAYS_PRIMARY_REFUSAL, MAIN_AGENT_NATIVE_REFUSAL, type MainAgentOutcome } from "../shared/main-agent";
import type { TaskAgentPane } from "../shared/task-panes";
import { getAllAgents } from "./agents";
import { mainPaneEntry, withMainPane } from "../shared/main-pane-entry";
import * as data from "./data";
import { agentLabelFrom, extraAgentLabel, scheduledExtraAgentExitWait } from "./extra-agent-exit";
import { createLogger } from "./logger";
import { getPushMessage } from "./rpc-handlers/shared-pure";
import { exitedAgentPaneIds, readPaneAgentIdentity } from "./scheduled-message-author";
import { taskTerminalBackendIdentity } from "./task-terminal-backend";
import { DEFAULT_TMUX_SOCKET, PANE_ID_FORMAT, taskSessionName, tmux } from "./tmux";

const log = createLogger("main-agent");

/** A pane that may hold the role: an agent dev3 launched as the task's own or a "+ Agent" one. */
export function canBeMainAgent(entry: PaneSessionEntry): boolean {
	return !!entry.paneId && !entry.hunter && !entry.columnAgent && !entry.parked;
}

/** Every pane of the task's tmux session, in any window. Empty when the session is gone. */
export async function liveTmuxPaneIds(task: Task): Promise<string[]> {
	try {
		const rows = await tmux.listPanes(PANE_ID_FORMAT, { target: taskSessionName(task.id), scope: "session", socket: task.tmuxSocket ?? DEFAULT_TMUX_SOCKET });
		return rows.map((row) => row.paneId).filter(Boolean);
	} catch {
		return [];
	}
}

/** How long one answer serves the pane-state poll while the task's panes stay the same. */
export const MAIN_AGENT_CHOICES_TTL_MS = 10_000;
const choicesCache = new Map<string, { signature: string; at: number; choices: TaskAgentPane[] | undefined }>();

/**
 * A task with a chat primary also needs to know when its last terminal agent exits, so
 * Stop and Make primary can disappear. Keep its liveness cache shorter than a pane poll.
 */
export async function mainAgentChoices(task: Task, live: readonly string[]): Promise<TaskAgentPane[] | undefined> {
	if (taskTerminalBackendIdentity(task) === "native" || isDev3Variant(task)) return undefined;
	const entries = task.sessionState?.panes ?? [];
	const candidates = entries.filter((entry) => canBeMainAgent(entry) && live.includes(entry.paneId!));
	const chatPrimary = !!primaryChat(task);
	if (!chatPrimary && candidates.length < 2) return undefined;
	const main = chatPrimary ? null : mainPaneEntry(entries);
	const signature = JSON.stringify([chatPrimary, candidates.map((entry) => [entry.paneId, entry === main, entry.agentId, entry.configId])]);
	const ttl = chatPrimary ? 2_000 : MAIN_AGENT_CHOICES_TTL_MS;
	const cached = choicesCache.get(task.id);
	if (cached && cached.signature === signature && Date.now() - cached.at < ttl) return cached.choices;
	const exited = new Set(await exitedAgentPaneIds(task, candidates.filter((entry) => entry !== main).map((entry) => entry.paneId!)));
	const choosable = candidates.filter((entry) => !exited.has(entry.paneId!));
	let choices: TaskAgentPane[] | undefined = chatPrimary ? [] : undefined;
	if (choosable.length >= (chatPrimary ? 1 : 2)) {
		const agents = await getAllAgents().catch(() => []);
		choices = choosable.map((entry) => ({ paneId: entry.paneId!, main: entry === main, agent: agentLabelFrom(agents, entry) }));
	}
	choicesCache.set(task.id, { signature, at: Date.now(), choices });
	return choices;
}

export function invalidateMainAgentChoices(taskId: string): void {
	choicesCache.delete(taskId);
}

/** @internal Tests only. */
export function _resetMainAgentChoicesCacheForTests(): void {
	choicesCache.clear();
}

/** Why `paneId` cannot become the main agent, or null when it can. */
export async function mainAgentRefusal(task: Task, paneId: string): Promise<string | null> {
	if (isDev3Variant(task)) return DEV3_STAYS_PRIMARY_REFUSAL;
	if (taskTerminalBackendIdentity(task) === "native") return MAIN_AGENT_NATIVE_REFUSAL;
	const entry = (task.sessionState?.panes ?? []).find((pane) => pane.paneId === paneId);
	if (!entry) return `Pane ${paneId} is not an agent pane dev3 launched for this task.`;
	if (entry.hunter) return `Pane ${paneId} is a bug hunter, a read-only helper; it cannot be the main agent.`;
	if (entry.columnAgent) return `Pane ${paneId} is the AI Review agent; it cannot be the main agent.`;
	if (!canBeMainAgent(entry) || !(await liveTmuxPaneIds(task)).includes(paneId)) return `The agent in pane ${paneId} is no longer running.`;
	if (scheduledExtraAgentExitWait(task.id, paneId) !== null) return `The agent in pane ${paneId} is closing after its current turn; it cannot become the main agent.`;
	const identity = await readPaneAgentIdentity(task, paneId).catch(() => null);
	if (identity && !identity.ok && identity.reason === "no-agent") return `The agent in pane ${paneId} has exited; its pane is a plain shell now.`;
	if (primaryChat(task) && !identity?.ok) return `Could not verify the terminal agent in pane ${paneId}.`;
	return null;
}

/**
 * Make `paneId` the task's main agent. The task-level agent follows it, the same way a
 * "+ Agent" launch writes it, so Start Fresh and a later restore launch that agent.
 */
export async function setMainAgentPane(project: Project, task: Task, paneId: string): Promise<MainAgentOutcome> {
	const refusal = await mainAgentRefusal(task, paneId);
	if (refusal) return { outcome: "refused", message: refusal };
	const { task: updated, result } = await data.updateTaskWith(project, task.id, (current) => {
		const panes = current.sessionState?.panes ?? [];
		// Re-checked under the lock: the refusal above read the task before it.
		const target = panes.find((pane) => pane.paneId === paneId);
		if (!target || !canBeMainAgent(target)) return { updates: {}, result: null };
		const previous = mainPaneEntry(panes);
		// This choice outranks a chat still waiting on its summary to take the role.
		const cleared = current.harnessChats?.some((chat) => chat.promoteOnHandoff)
			? { harnessChats: current.harnessChats.map(withoutPromotion) }
			: null;
		if (previous?.paneId === paneId) {
			if (primaryChat(current)) return { updates: { ...cleared, primaryChatId: null }, result: { previousPaneId: null, already: false, cleared, entry: previous } };
			return { updates: { ...cleared }, result: { previousPaneId: paneId, already: true, cleared, entry: previous } };
		}
		const next = withMainPane(panes, paneId);
		if (!next) return { updates: {}, result: null };
		return {
			updates: { ...cleared, ...(primaryChat(current) ? { primaryChatId: null } : {}), sessionState: { panes: next }, agentId: next[0].agentId, configId: next[0].configId },
			result: { previousPaneId: primaryChat(current) ? null : previous?.paneId ?? null, already: false, cleared, entry: next[0] },
		};
	});
	if (!result) return { outcome: "refused", message: `Pane ${paneId} can no longer be the main agent: it changed while it was being chosen.` };
	if (!result.already || result.cleared) getPushMessage()?.("taskUpdated", { projectId: project.id, task: updated });
	if (!result.already) log.info("main agent moved", { taskId: task.id.slice(0, 8), from: result.previousPaneId, to: paneId });
	return {
		outcome: "made-main",
		taskId: task.id,
		seq: task.seq,
		paneId,
		previousPaneId: result.previousPaneId,
		agent: await extraAgentLabel(result.entry),
		already: result.already,
	};
}
