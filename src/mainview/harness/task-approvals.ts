import { useCallback, useSyncExternalStore } from "react";
import type { HarnessConversationEvent } from "../../shared/harness-conversation";
import type { TaskApproval } from "../../shared/task-approvals";
import { RPC_STATUS_EVENT } from "../diagnostics";
import { api } from "../rpc";

/** News comes in bursts. */
const SETTLE_MS = 300;
/** Of any other chat: what can open its permission question or close it. */
const EVENTS: ReadonlySet<HarnessConversationEvent["kind"]> = new Set(["approval", "turn-started", "turn-ended", "restarted"]);
const NONE: readonly TaskApproval[] = [];

/** What the tasks of one coordinator ask permission for, read once for every place that shows it. */
class TaskApprovals {
	all: readonly TaskApproval[] = NONE;
	/** Until the first read says it is no coordinator's chat, where other chats' news means nothing. */
	private follows = true;
	private listeners = new Set<() => void>();
	private reads = 0;
	private timer: ReturnType<typeof setTimeout> | undefined;

	constructor(private readonly projectId: string, private readonly taskId: string, private readonly onIdle: () => void) {}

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
			const found = await api.request.getTaskApprovals({ projectId: this.projectId, taskId: this.taskId });
			if (read !== this.reads) return;
			this.follows = found !== null;
			const next = found ?? NONE;
			if (JSON.stringify(next) === JSON.stringify(this.all)) return;
			this.all = next;
			for (const listener of this.listeners) listener();
		} catch {
			// The cards still say what waits; the next news reads again.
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
		if (this.follows && detail && detail.taskId !== this.taskId && EVENTS.has(detail.kind)) this.soon();
	};
	/** A task with an open question that was finished, put to sleep or renamed. */
	private onTask = (event: Event) => {
		const id = (event as CustomEvent<{ task?: { id: string } }>).detail?.task?.id;
		if (id && this.all.some(({ task }) => task.taskId.startsWith(id))) this.soon();
	};
	private onConnection = (event: Event) => {
		if ((event as CustomEvent<{ state: string }>).detail?.state === "connected") this.soon();
	};
}

const stores = new Map<string, TaskApprovals>();

function storeOf(projectId: string, taskId: string): TaskApprovals {
	const id = `${projectId}/${taskId}`;
	let store = stores.get(id);
	if (!store) {
		const made = new TaskApprovals(projectId, taskId, () => {
			if (stores.get(id) === made) stores.delete(id);
		});
		stores.set(id, (store = made));
	}
	return store;
}

/** Permission questions of the tasks this coordinator started, oldest first; none in any other chat. */
export function useTaskApprovals(projectId: string, taskId: string): readonly TaskApproval[] {
	const subscribe = useCallback((listener: () => void) => storeOf(projectId, taskId).subscribe(listener), [projectId, taskId]);
	return useSyncExternalStore(subscribe, () => storeOf(projectId, taskId).all);
}

/** Answers one for its own task; an answer given meanwhile in that task, or another window, wins. */
export async function decideTaskApproval(source: { projectId: string; taskId: string }, { task }: TaskApproval, binding: { parkedAt: string; argsHashes: string[] }, run: boolean): Promise<void> {
	try {
		await api.request.decideHarnessApproval({ projectId: task.projectId, taskId: task.taskId, ...binding, run });
	} finally {
		await storeOf(source.projectId, source.taskId).refresh();
	}
}
