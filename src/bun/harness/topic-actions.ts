/**
 * A topic action that waits on a Task Watch event: which events may be linked, and dev3 closing the topic once that
 * request is over. No polling: it looks after a change it is told of, and only at conversations that hold such an action.
 */
import { createLogger } from "../logger";
import type { LedgerTopicEvent } from "./ledger";

const log = createLogger("topic-actions");

/** Changes come in bursts (one board save after another): one look covers them. */
const LOOK_DELAY_MS = 300;

/** What may have ended a request; naming nothing means any of them. `key`: one conversation, to be looked at whole. */
export interface TopicEventChange {
	key?: string;
	projectId?: string;
	taskIds?: readonly string[];
}

/** `gone`: the request is over. `unknown`: it could not be read. `absent`: not pending, yet nothing for dev3 to
 * close on: never seen here, or another prompt is open on that task. */
export type TopicEventState = "present" | "absent" | "gone" | "unknown";

export interface TopicEvents {
	/** The event `ref#id@version` of a task `parentId` watches, present now; else why it cannot be linked. */
	link(parentId: string, token: string): Promise<{ event: LedgerTopicEvent } | { error: string }>;
	state(event: LedgerTopicEvent): Promise<TopicEventState>;
	/** Returns its unsubscribe. */
	onChange(listener: (change: TopicEventChange) => void): () => void;
}

type WatchEvent = { id: string; version: string };

export interface TopicEventReaders {
	/** The tasks `parentId` watches, as task_watch lists them. */
	watched(parentId: string): Promise<readonly { ref: string; variantIndex?: number | null; projectId: string; taskId: string; conditions: readonly (WatchEvent & { actionable: boolean })[] }[]>;
	/** One task's events now; null when it is closed or no board holds it. Throws when that cannot be read. */
	current(projectId: string, taskId: string): Promise<readonly WatchEvent[] | null>;
	onChange: TopicEvents["onChange"];
}

/** Approvals and prompts live in this process's memory: the other events come from the stored task. */
const inMemory = (id: string) => id === "prompt" || id.startsWith("approval:");
const linkable = (id: string) => inMemory(id) || id === "launch-failed" || id === "agent-exited";
const eventKey = ({ projectId, taskId, id, version }: LedgerTopicEvent) => `${projectId}:${taskId}#${id}@${version}`;

export function createTopicEvents(readers: TopicEventReaders): TopicEvents {
	/** Events this process has seen present: only then does their absence mean an approval or a prompt is over. */
	const seen = new Set<string>();
	return {
		async link(parentId, token) {
			const [, ref, id, version] = /^<?([^<>#\s]+)>?#([^#\s]+)@([^@\s]+)$/.exec(token.trim()) ?? [];
			if (!ref) return { error: "event is ref#id@version, as task_watch prints them" };
			if (!linkable(id)) return { error: "Only an approval, an open prompt, a failed launch or an exited agent can be waited on" };
			// Variants share a ref: task_watch also prints one as `seq:12-2`.
			const named = (await readers.watched(parentId)).filter((each) => each.ref === ref || `${each.ref}-${each.variantIndex}` === ref);
			if (!named.length) return { error: `${ref} is not a task you watch` };
			const item = named.find((each) => each.conditions.some((found) => found.actionable && found.id === id && found.version === version));
			if (!item) return { error: "That event is not present now: read task_watch again" };
			const event = { projectId: item.projectId, taskId: item.taskId, id, version };
			seen.add(eventKey(event));
			return { event };
		},
		async state(event) {
			let events: readonly WatchEvent[] | null;
			try {
				events = await readers.current(event.projectId, event.taskId);
			} catch (error) {
				log.warn("Could not read a topic's event", { taskId: event.taskId.slice(0, 8), error: String(error) });
				return "unknown";
			}
			if (!events) return "gone";
			if (events.some((each) => each.id === event.id && each.version === event.version)) {
				seen.add(eventKey(event));
				return "present";
			}
			// Another prompt is open there: the linked one is over, the task still waits for the user.
			if (event.id === "prompt" && events.some((each) => each.id === "prompt")) return "absent";
			return inMemory(event.id) && !seen.has(eventKey(event)) ? "absent" : "gone";
		},
		onChange: (listener) => readers.onChange(listener),
	};
}

export interface LinkedTopic {
	topicId: string;
	event: LedgerTopicEvent;
}

const touches = (change: TopicEventChange, key: string, event: LedgerTopicEvent): boolean =>
	change.key !== undefined
		? change.key === key
		: (!change.projectId || change.projectId === event.projectId) && (!change.taskIds || change.taskIds.includes(event.taskId));

/** The conversations known to hold a linked action. A second close, here or in another dev3, finds none open. */
export class TopicActionCloser<T> {
	private readonly held = new Map<string, T>();
	private readonly changes: TopicEventChange[] = [];
	private off: (() => void) | null = null;
	private timer: ReturnType<typeof setTimeout> | null = null;

	constructor(
		private readonly events: TopicEvents,
		/** `close` reads the conversation again: it may have changed since `linked`. */
		private readonly host: { linked(of: T): LinkedTopic[]; close(of: T, topic: LinkedTopic): void },
	) {}

	/** At a turn's start, when the chat is opened and once an action is linked. */
	look(key: string, of: T): void {
		if (!this.host.linked(of).length) return;
		this.held.set(key, of);
		this.off ??= this.events.onChange((change) => this.later(change));
		this.later({ key });
	}

	private later(change: TopicEventChange): void {
		this.changes.push(change);
		this.timer ??= setTimeout(() => void this.check(), LOOK_DELAY_MS);
		this.timer.unref?.();
	}

	private async check(): Promise<void> {
		this.timer = null;
		const changes = this.changes.splice(0);
		for (const [key, of] of this.held) {
			try {
				for (const topic of this.host.linked(of)) {
					if (!changes.some((change) => touches(change, key, topic.event))) continue;
					if ((await this.events.state(topic.event)) === "gone") this.host.close(of, topic);
				}
				if (!this.host.linked(of).length) this.held.delete(key);
			} catch (error) {
				log.warn("Could not look at a conversation's topic actions", { error: String(error) });
			}
		}
		if (this.held.size) return;
		this.off?.();
		this.off = null;
	}
}
