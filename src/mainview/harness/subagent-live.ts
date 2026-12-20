/**
 * What the pushes said about each running subagent (H9), for its card: a store of its own, fed by one window
 * listener installed at import, so a child that starts before its card mounts is not missed.
 */
import { useSyncExternalStore } from "react";
import type { HarnessConversationEvent, HarnessSubagentUsage, HarnessToolResult, HarnessTurnOutcome } from "../../shared/harness-conversation";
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
	toolCallId: string;
	runId: string;
	label: string;
	role: "worker" | "scout";
	model: string | null;
	modelLabel: string | null;
	task: string;
	tools: SubagentLiveTool[];
	end?: { outcome: HarnessTurnOutcome; usage?: HarnessSubagentUsage; durationMs?: number };
}

/** Tasks whose subagents are kept; the oldest goes first. A task keeps only its newest turn's. */
const MAX_TASKS = 20;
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

/** One conversation push into the store; exported for tests, the listener below is the only other caller. */
export function applySubagentEvent(event: HarnessConversationEvent): void {
	const key = taskKey(event.projectId, event.taskId);
	if (event.kind === "turn-started") {
		const children = tasks.get(key);
		if (!children) return;
		for (const [id, child] of children) if (child.runId !== event.runId) children.delete(id);
		notify();
		return;
	}
	if (event.kind === "restarted") {
		if (tasks.delete(key)) notify();
		return;
	}
	if (event.kind === "turn-ended") {
		const children = tasks.get(key);
		if (!children) return;
		// A child that never reported its end ended with its turn: no card stays running after it (review 2676 N2).
		const outcome: HarnessTurnOutcome = event.outcome === "settled" ? "interrupted" : ((["aborted", "interrupted", "error", "refused"] as const).find((value) => value === event.outcome) ?? "error");
		for (const [id, child] of children) if (child.runId === event.runId && !child.end) children.set(id, { ...child, end: { outcome } });
		notify();
		return;
	}
	if (event.kind === "subagent-started") {
		const children = tasks.get(key) ?? new Map<string, SubagentLive>();
		tasks.delete(key);
		tasks.set(key, children);
		while (tasks.size > MAX_TASKS) tasks.delete(tasks.keys().next().value as string);
		children.set(event.subagentId, { subagentId: event.subagentId, toolCallId: event.toolCallId, runId: event.runId, label: event.label, role: event.role, model: event.model, modelLabel: event.modelLabel, task: event.task, tools: [] });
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

/**
 * The child a `subagent` call started: by its id once the stored result names it, else the newest one started
 * for that call id, which only the running turn's children can match.
 */
export function subagentFor(projectId: string, taskId: string, toolCallId: string | null, subagentId?: string): SubagentLive | null {
	const children = tasks.get(taskKey(projectId, taskId));
	if (!children) return null;
	if (subagentId) return children.get(subagentId) ?? null;
	if (toolCallId === null) return null;
	let found: SubagentLive | null = null;
	for (const child of children.values()) if (child.toolCallId === toolCallId) found = child;
	return found;
}

export function subscribeSubagents(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function useSubagentLive(projectId: string, taskId: string, toolCallId: string | null, subagentId?: string): SubagentLive | null {
	return useSyncExternalStore(subscribeSubagents, () => subagentFor(projectId, taskId, toolCallId, subagentId));
}

/** Tests start from an empty store. */
export function _resetSubagentLive(): void {
	tasks.clear();
	notify();
}

const SUBAGENT_KINDS: ReadonlySet<string> = new Set(["turn-started", "turn-ended", "restarted", "subagent-started", "subagent-tool-started", "subagent-tool-progress", "subagent-tool-ended", "subagent-ended"]);

if (typeof window !== "undefined") {
	window.addEventListener(HARNESS_EVENT, (e) => {
		const event = (e as CustomEvent<HarnessConversationEvent>).detail;
		if (event && SUBAGENT_KINDS.has(event.kind)) applySubagentEvent(event);
	});
}
