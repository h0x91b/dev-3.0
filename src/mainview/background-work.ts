import { useSyncExternalStore } from "react";
import { harnessConversationKey } from "../shared/harness-chats";
import type { HarnessBackgroundWork } from "../shared/harness-conversation";
import type { Task } from "../shared/types";
import { api } from "./rpc";

/** `receivedAt`: this page's own clock, which counts on from what the host said. */
export type ShownBackgroundWork = HarnessBackgroundWork & { receivedAt: number };

/** What each dev3 Agent chat waits for with no turn running, by conversation key: filled once, then kept by pushes. */
let works: Record<string, ShownBackgroundWork> = {};
/** A push that overtook the first answer is the newer of the two. */
const pushed = new Set<string>();
const listeners = new Set<() => void>();
let started = false;

function set(key: string, work: HarnessBackgroundWork | null): void {
	const next = { ...works };
	if (work) next[key] = { ...work, receivedAt: performance.now() };
	else delete next[key];
	works = next;
	for (const listener of listeners) listener();
}

function start(): void {
	if (started) return;
	started = true;
	window.addEventListener("rpc:harnessBackgroundWork", (event) => {
		const { taskId, work } = (event as CustomEvent<{ taskId: string; work: HarnessBackgroundWork | null }>).detail;
		pushed.add(taskId);
		set(taskId, work);
	});
	void Promise.resolve().then(() => api.request.getHarnessBackgroundWork({})).then((initial) => {
		for (const [key, work] of Object.entries(initial ?? {})) if (!pushed.has(key)) set(key, work);
	}).catch(() => { /* The next push fills it. */ });
}

function subscribe(listener: () => void): () => void {
	start();
	listeners.add(listener);
	return () => listeners.delete(listener);
}

/** What the conversation that speaks for the card waits for. */
export function useBackgroundWork(task: Pick<Task, "id" | "primaryChatId">): ShownBackgroundWork | null {
	return useSyncExternalStore(subscribe, () => works[harnessConversationKey(task.id, task.primaryChatId ?? null)] ?? null);
}
