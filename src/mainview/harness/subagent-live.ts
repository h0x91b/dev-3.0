/**
 * What the pushes said about each subagent (H9), for its details: a store of its own, fed by one window
 * listener installed at import, so a child that starts before anything shows it is not missed.
 */
import type { HarnessSubagentRole, OwnSubagentRef } from "../../shared/harness-subagent-roles";
import { useSyncExternalStore } from "react";
import type { HarnessActiveSubagent, HarnessConversationEvent, HarnessSubagentUsage, HarnessToolResult, HarnessTurnOutcome } from "../../shared/harness-conversation";
import { HARNESS_EVENT } from "./useHarnessConversation";

export interface SubagentLiveTool {
	id: string;
	name: string;
	args: Record<string, unknown>;
	tail?: string;
	result?: HarnessToolResult;
}

export interface SubagentLive {
	subagentId: string;
	runId: string;
	label: string;
	role: HarnessSubagentRole;
	own?: OwnSubagentRef;
	model: string | null;
	modelLabel: string | null;
	task: string;
	tools: SubagentLiveTool[];
	/** This view opened after it began: its earlier steps are only in its session file. */
	joined?: true;
	end?: { outcome: HarnessTurnOutcome; usage?: HarnessSubagentUsage; durationMs?: number };
}

/** Tasks whose subagents are kept; the oldest goes first. */
const MAX_TASKS = 20;
/** Finished subagents kept per task: past it the oldest read their steps from their session file. */
export const MAX_ENDED = 24;
/** Tool calls kept per subagent; the newest are kept. */
export const MAX_LIVE_TOOLS = 200;

const tasks = new Map<string, Map<string, SubagentLive>>();
const listeners = new Set<() => void>();

const taskKey = (projectId: string, taskId: string) => `${projectId}\u0000${taskId}`;

function notify(): void {
	for (const listener of listeners) listener();
}

function update(key: string, subagentId: string, change: (current: SubagentLive) => SubagentLive): void {
	const current = tasks.get(key)?.get(subagentId);
	if (!current) return;
	tasks.get(key)!.set(subagentId, change(current));
	notify();
}

function changeTool(current: SubagentLive, toolCallId: string, change: (tool: SubagentLiveTool) => SubagentLiveTool): SubagentLive {
	return { ...current, tools: current.tools.map((tool) => (tool.id === toolCallId ? change(tool) : tool)) };
}

/** The task's children, the task now the newest one kept. */
function childrenOf(key: string): Map<string, SubagentLive> {
	const children = tasks.get(key) ?? new Map<string, SubagentLive>();
	tasks.delete(key);
	tasks.set(key, children);
	while (tasks.size > MAX_TASKS) tasks.delete(tasks.keys().next().value as string);
	const ended = [...children.values()].filter((child) => child.end);
	for (const child of ended.slice(0, Math.max(0, ended.length - MAX_ENDED))) children.delete(child.subagentId);
	return children;
}

/** The children a read of the conversation says are at work: one whose start this window missed is followed from here on. */
export function joinSubagents(projectId: string, taskId: string, active: readonly HarnessActiveSubagent[]): void {
	const known = tasks.get(taskKey(projectId, taskId));
	const missed = active.filter((child) => child.state !== "queued" && child.state !== "setup" && child.state !== "choosing" && !known?.has(child.subagentId));
	if (missed.length === 0) return;
	const children = childrenOf(taskKey(projectId, taskId));
	for (const { subagentId, label, role, own, model, modelLabel, task } of missed) children.set(subagentId, { subagentId, runId: "", label, role, ...(own ? { own } : {}), model, modelLabel, task, tools: [], joined: true });
	notify();
}

/** One conversation push into the store; exported for tests, the listener below is the only other caller. */
export function applySubagentEvent(event: HarnessConversationEvent): void {
	const key = taskKey(event.projectId, event.taskId);
	if (event.kind === "restarted") {
		if (tasks.delete(key)) notify();
		return;
	}
	if (event.kind === "subagent-started") {
		const children = childrenOf(key);
		// One that goes on after a wait starts again under its own id: what it finished before stays.
		const before = children.get(event.subagentId);
		const kept = before && !before.end ? before : undefined;
		children.set(event.subagentId, { subagentId: event.subagentId, runId: event.runId, label: event.label, role: event.role, ...(event.own ? { own: event.own } : {}), model: event.model, modelLabel: event.modelLabel, task: event.task, tools: kept?.tools.filter((tool) => tool.result) ?? [], ...(kept?.joined ? { joined: true as const } : {}) });
		notify();
		return;
	}
	if (event.kind === "subagent-tool-started") {
		update(key, event.subagentId, (current) =>
			current.tools.some((tool) => tool.id === event.toolCallId) ? current : { ...current, tools: [...current.tools, { id: event.toolCallId, name: event.name, args: event.args }].slice(-MAX_LIVE_TOOLS) },
		);
	} else if (event.kind === "subagent-tool-progress") {
		update(key, event.subagentId, (current) => changeTool(current, event.toolCallId, (tool) => ({ ...tool, tail: event.tail })));
	} else if (event.kind === "subagent-tool-ended") {
		update(key, event.subagentId, (current) => changeTool(current, event.toolCallId, (tool) => ({ ...tool, result: event.result })));
	} else if (event.kind === "subagent-ended") {
		update(key, event.subagentId, (current) => ({ ...current, end: { outcome: event.outcome, usage: event.usage, durationMs: event.durationMs } }));
	}
}

export function subagentFor(projectId: string, taskId: string, subagentId: string | undefined): SubagentLive | null {
	return (subagentId !== undefined && tasks.get(taskKey(projectId, taskId))?.get(subagentId)) || null;
}

export function subscribeSubagents(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function useSubagentLive(projectId: string, taskId: string, subagentId: string | undefined): SubagentLive | null {
	return useSyncExternalStore(subscribeSubagents, () => subagentFor(projectId, taskId, subagentId));
}

/** Tests start from an empty store. */
export function _resetSubagentLive(): void {
	tasks.clear();
	notify();
}

const SUBAGENT_KINDS: ReadonlySet<string> = new Set(["restarted", "subagent-started", "subagent-tool-started", "subagent-tool-progress", "subagent-tool-ended", "subagent-ended"]);

if (typeof window !== "undefined") {
	window.addEventListener(HARNESS_EVENT, (e) => {
		const event = (e as CustomEvent<HarnessConversationEvent>).detail;
		if (event && SUBAGENT_KINDS.has(event.kind)) applySubagentEvent(event);
	});
}
