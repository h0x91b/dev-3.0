/**
 * Answers in discussions while the agent still writes them, by task: a store of its own, so a piece of one redraws its
 * card and not the whole chat. `useHarnessConversation` feeds it; a piece told twice changes nothing.
 * decisions/2026/12/27/discussion-answers-stream-as-previews.md
 */
import { useSyncExternalStore } from "react";
import { discussionAnswerId, type HarnessDiscussion, type HarnessDiscussionPreview } from "../../shared/harness-discussions";

/** `id`: the one the answer has once it is accepted. */
export interface WrittenAnswer {
	id: string;
	text: string;
}

interface Writing {
	discussionId: string;
	text: string;
	/** Pieces past a gap: what came before them is still to be read from the host. */
	late?: { from: number; text: string };
}

interface TaskPreviews {
	runId: string;
	calls: Map<string, Writing>;
	/** Calls that ended without an answer: a read made before that must not bring one back. */
	dropped: Set<string>;
	byThread: Map<string, readonly WrittenAnswer[]>;
}

const NONE: readonly WrittenAnswer[] = [];
const tasks = new Map<string, TaskPreviews>();
const views = new Map<string, number>();
const listeners = new Set<() => void>();
const keyOf = (projectId: string, taskId: string) => `${projectId}\u0000${taskId}`;

function runOf(key: string, runId: string): TaskPreviews {
	const known = tasks.get(key);
	if (known?.runId === runId) return known;
	const fresh: TaskPreviews = { runId, calls: new Map(), dropped: new Set(), byThread: new Map() };
	tasks.set(key, fresh);
	return fresh;
}

function changed(task: TaskPreviews): void {
	const next = new Map<string, WrittenAnswer[]>();
	for (const [toolCallId, { discussionId, text }] of task.calls) {
		if (text) next.set(discussionId, [...(next.get(discussionId) ?? []), { id: discussionAnswerId(task.runId, toolCallId), text }]);
	}
	// A thread nothing changed in keeps its list, so its card is not drawn again.
	for (const [id, list] of next) {
		const before = task.byThread.get(id);
		if (before?.length === list.length && before.every((each, index) => each.id === list[index].id && each.text === list[index].text)) next.set(id, before as WrittenAnswer[]);
	}
	task.byThread = next;
	for (const listener of listeners) listener();
}

export function writeDiscussionPreview(projectId: string, taskId: string, runId: string, { toolCallId, discussionId, from, text }: HarnessDiscussionPreview & { from: number }): void {
	const task = runOf(keyOf(projectId, taskId), runId);
	if (task.dropped.has(toolCallId)) return;
	const known = task.calls.get(toolCallId) ?? { discussionId, text: "" };
	if (from <= known.text.length) task.calls.set(toolCallId, { discussionId, text: known.text.slice(0, from) + text });
	else {
		const late = known.late && from >= known.late.from && from <= known.late.from + known.late.text.length ? { from: known.late.from, text: known.late.text.slice(0, from - known.late.from) + text } : { from, text };
		task.calls.set(toolCallId, { ...known, late });
	}
	changed(task);
}

export function dropDiscussionPreviews(projectId: string, taskId: string, runId: string, toolCallIds: readonly string[]): void {
	const task = runOf(keyOf(projectId, taskId), runId);
	for (const id of toolCallIds) {
		task.dropped.add(id);
		task.calls.delete(id);
	}
	changed(task);
}

/** What a read of the chat says is being written. `missed`: pushes may have been lost, so nothing else is. */
export function readDiscussionPreviews(projectId: string, taskId: string, runId: string | null, previews: readonly HarnessDiscussionPreview[] = [], missed = false): void {
	if (!runId) return endDiscussionPreviews(projectId, taskId);
	const key = keyOf(projectId, taskId);
	if (!previews.length && !tasks.has(key)) return;
	const task = runOf(key, runId);
	if (missed) for (const id of task.calls.keys()) if (!previews.some((each) => each.toolCallId === id)) task.calls.delete(id);
	for (const { toolCallId, discussionId, text } of previews) {
		if (task.dropped.has(toolCallId)) continue;
		const known = task.calls.get(toolCallId);
		const base = known && !missed && known.text.length > text.length ? known.text : text;
		const { late } = known ?? {};
		task.calls.set(toolCallId, { discussionId, text: late && late.from <= base.length && late.from + late.text.length > base.length ? base.slice(0, late.from) + late.text : base });
	}
	changed(task);
}

/** The turn is over, or another began: an answer that was accepted is a message of its thread by now. */
export function endDiscussionPreviews(projectId: string, taskId: string): void {
	if (tasks.delete(keyOf(projectId, taskId))) for (const listener of listeners) listener();
}

/** A view that feeds the store. With the last one gone nobody hears how a call ends, so nothing is kept. */
export function followDiscussionPreviews(projectId: string, taskId: string): () => void {
	const key = keyOf(projectId, taskId);
	views.set(key, (views.get(key) ?? 0) + 1);
	return () => {
		const left = (views.get(key) ?? 1) - 1;
		if (left) views.set(key, left);
		else {
			views.delete(key);
			endDiscussionPreviews(projectId, taskId);
		}
	};
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

/** The answers being written in `discussion`, less those it already has as messages. */
export function useDiscussionPreviews(projectId: string, taskId: string, discussion: HarnessDiscussion | undefined): readonly WrittenAnswer[] {
	const written = useSyncExternalStore(subscribe, () => (discussion && tasks.get(keyOf(projectId, taskId))?.byThread.get(discussion.id)) || NONE);
	return written.length && discussion?.messages.some((message) => written.some((each) => each.id === message.id)) ? written.filter((each) => !discussion.messages.some((message) => message.id === each.id)) : written;
}
