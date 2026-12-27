import { useCallback, useSyncExternalStore } from "react";
import type { HarnessConversationEvent } from "../../shared/harness-conversation";
import type { Task } from "../../shared/types";
import { RPC_STATUS_EVENT } from "../diagnostics";

/** News comes in bursts. */
const SETTLE_MS = 300;

interface Source<T> {
	/** Null: no coordinator's chat. */
	read: (projectId: string, taskId: string) => Promise<T[] | null>;
	/** What another chat may do that changes the list. */
	events: ReadonlySet<HarnessConversationEvent["kind"]>;
	/** Whether that chat's news matters; without it any chat's does. A busy board makes several events a second. */
	hears?: (list: readonly T[], chatId: string) => boolean;
	/** A task's own change that does: renamed, finished, put to sleep, or new. */
	concerns: (list: readonly T[], task: Pick<Task, "id" | "origin" | "coordinatorJob">, coordinatorId: string) => boolean;
}

/** Something about the tasks below one coordinator, read once for every place in its chat that shows it. */
class CoordinatedRead<T> {
	static readonly NONE: readonly never[] = [];
	all: readonly T[] = CoordinatedRead.NONE;
	/** Until the first read says it is no coordinator's chat, where other chats' news means nothing. */
	private follows = true;
	private listeners = new Set<() => void>();
	private reads = 0;
	private timer: ReturnType<typeof setTimeout> | undefined;

	constructor(private readonly source: Source<T>, private readonly projectId: string, private readonly taskId: string, private readonly onIdle: () => void) {}

	subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener);
		if (this.listeners.size === 1) {
			window.addEventListener("rpc:harnessConversationEvent", this.onConversation);
			window.addEventListener("rpc:taskUpdated", this.onTask);
			window.addEventListener("focus", this.soon);
			window.addEventListener(RPC_STATUS_EVENT, this.onConnection);
			void this.refresh();
		}
		return () => {
			this.listeners.delete(listener);
			if (this.listeners.size > 0) return;
			window.removeEventListener("rpc:harnessConversationEvent", this.onConversation);
			window.removeEventListener("rpc:taskUpdated", this.onTask);
			window.removeEventListener("focus", this.soon);
			window.removeEventListener(RPC_STATUS_EVENT, this.onConnection);
			clearTimeout(this.timer);
			this.timer = undefined;
			this.reads++;
			this.onIdle();
		};
	};

	refresh = async (): Promise<void> => {
		const read = ++this.reads;
		try {
			const found = await this.source.read(this.projectId, this.taskId);
			if (read !== this.reads) return;
			this.follows = found !== null;
			const next = found ?? CoordinatedRead.NONE;
			if (JSON.stringify(next) === JSON.stringify(this.all)) return;
			this.all = next;
			for (const listener of this.listeners) listener();
		} catch {
			// What is shown still stands; the next news reads again.
		}
	};

	private soon = () => {
		this.timer ??= setTimeout(() => {
			this.timer = undefined;
			void this.refresh();
		}, SETTLE_MS);
	};
	private onConversation = (event: Event) => {
		const detail = (event as CustomEvent<HarnessConversationEvent>).detail;
		if (this.follows && detail && detail.taskId !== this.taskId && this.source.events.has(detail.kind) && (this.source.hears?.(this.all, detail.taskId) ?? true)) this.soon();
	};
	private onTask = (event: Event) => {
		const task = (event as CustomEvent<{ task?: Task }>).detail?.task;
		if (task && this.follows && this.source.concerns(this.all, task, this.taskId)) this.soon();
	};
	private onConnection = (event: Event) => {
		if ((event as CustomEvent<{ state: string }>).detail?.state === "connected") this.soon();
	};
}

/** One kind of list, kept per coordinator's chat while something shows it. */
export function coordinatedRead<T>(source: Source<T>): { use: (projectId: string, taskId: string) => readonly T[]; refresh: (projectId: string, taskId: string) => Promise<void> } {
	const stores = new Map<string, CoordinatedRead<T>>();
	const storeOf = (projectId: string, taskId: string): CoordinatedRead<T> => {
		const id = `${projectId}/${taskId}`;
		let store = stores.get(id);
		if (!store) {
			const made = new CoordinatedRead(source, projectId, taskId, () => {
				if (stores.get(id) === made) stores.delete(id);
			});
			stores.set(id, (store = made));
		}
		return store;
	};
	return {
		use(projectId, taskId) {
			const subscribe = useCallback((listener: () => void) => storeOf(projectId, taskId).subscribe(listener), [projectId, taskId]);
			return useSyncExternalStore(subscribe, () => storeOf(projectId, taskId).all);
		},
		refresh: (projectId, taskId) => storeOf(projectId, taskId).refresh(),
	};
}
