/**
 * What the harness process says, on its way to dev3's main thread: in batches, one at a time. While the main thread is
 * busy the next batch waits here, and what a newer message makes needless is merged, so a burst of any size arrives as
 * a few small pieces with the window's own work between them.
 */
import type { LinkToHost } from "./process-protocol";
import type { HarnessEvent, WorkerToHost } from "./protocol";

/** One frame: streamed text is drawn no faster. */
const WAIT_MS = 16;
const BATCH_MESSAGES = 100;

type Update = { type?: string; delta?: unknown; contentIndex?: unknown };
const eventOf = (message: LinkToHost): { runId: string; event: HarnessEvent } | null => {
	const value = message.type === "thread" && message.event === "message" ? (message.value as WorkerToHost) : null;
	return value?.type === "event" ? value : null;
};
const isBeat = (message: LinkToHost) => message.type === "thread" && message.event === "message" && (message.value as WorkerToHost).type === "heartbeat";

/** `next` told by `last` as well, when nothing of the run stands between them. */
function merged(last: HarnessEvent, next: HarnessEvent): HarnessEvent | null {
	if (last.type !== next.type) return null;
	// Each update of a running tool holds all of its latest output.
	if (next.type === "tool_execution_update") return last.toolCallId === next.toolCallId ? next : null;
	if (next.type !== "message_update") return null;
	const [before, after] = [last.assistantMessageEvent as Update | undefined, next.assistantMessageEvent as Update | undefined];
	if (before?.type !== after?.type || before?.contentIndex !== after?.contentIndex || typeof before?.delta !== "string" || typeof after?.delta !== "string") return null;
	return { ...last, assistantMessageEvent: { ...before, delta: before.delta + after.delta } };
}

export class Outbox {
	private queue: LinkToHost[] = [];
	/** By run, where its last message stands in `queue`; by thread, its heartbeat. */
	private lastOf = new Map<string, number>();
	private timer: ReturnType<typeof setTimeout> | null = null;
	/** The main thread has a batch it has not answered. */
	private out = false;

	constructor(private readonly send: (batch: LinkToHost[]) => void) {}

	push(message: LinkToHost): void {
		const mayWait = this.add(message);
		if (this.out) return;
		if (!mayWait) this.flush();
		else this.timer ??= setTimeout(() => this.flush(), WAIT_MS);
	}

	/** The main thread is through with the last batch. */
	answered(): void {
		this.out = false;
		if (this.queue.length) this.flush();
	}

	/** Whether it can wait for others. */
	private add(message: LinkToHost): boolean {
		if (isBeat(message)) {
			const key = `beat/${(message as { thread: number }).thread}`;
			const at = this.lastOf.get(key);
			if (at !== undefined) this.queue[at] = message;
			else this.lastOf.set(key, this.queue.push(message) - 1);
			return true;
		}
		const now = eventOf(message);
		const key = now && `run/${(message as { thread: number }).thread}/${now.runId}`;
		const at = key ? this.lastOf.get(key) : undefined;
		const before = at === undefined ? null : eventOf(this.queue[at]);
		const event = now && before && merged(before.event, now.event);
		if (event && at !== undefined) this.queue[at] = { ...message, value: { ...now, type: "event", event } } as LinkToHost;
		else {
			const index = this.queue.push(message) - 1;
			if (key) this.lastOf.set(key, index);
			// The run's other messages (a call to the host, its result) close what came before them.
			else for (const each of this.lastOf.keys()) if (each.startsWith("run/")) this.lastOf.delete(each);
		}
		return now?.event.type === "message_update" || now?.event.type === "tool_execution_update";
	}

	private flush(): void {
		if (this.timer) clearTimeout(this.timer);
		this.timer = null;
		if (this.out || this.queue.length === 0) return;
		const batch = this.queue.slice(0, BATCH_MESSAGES);
		this.queue = this.queue.slice(BATCH_MESSAGES);
		// Positions moved: what is left is only appended to.
		this.lastOf.clear();
		this.out = true;
		this.send(batch);
	}
}
