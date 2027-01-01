/**
 * dev3 closing a topic by itself: once the Task Watch event its action waits on is over (which events may be linked is
 * said here too), or once the task is closed and only the agent's word keeps the topic open.
 * No polling: it looks after a change it is told of, and only at conversations that hold such a topic.
 */
import type { Task } from "../../shared/types";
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
 * close on: a prompt never seen here, or another one open on that task. */
export type TopicEventState = "present" | "absent" | "gone" | "unknown";

export interface TopicEvents {
	/** The event `ref#id@version` of a task `parentId` watches, present now; else why it cannot be linked. */
	link(parentId: string, token: string): Promise<{ event: LedgerTopicEvent } | { error: string }>;
	state(event: LedgerTopicEvent): Promise<TopicEventState>;
	/** When the last task of number `seq` on that board was closed; null while one is open, or that cannot be told. */
	closedAt(projectId: string, seq: number): Promise<string | null>;
	/** Returns its unsubscribe. */
	onChange(listener: (change: TopicEventChange) => void): () => void;
}

type WatchEvent = { id: string; version: string };

export interface TopicEventReaders {
	/** The tasks `parentId` watches, as task_watch lists them. */
	watched(parentId: string): Promise<readonly { ref: string; variantIndex?: number | null; projectId: string; taskId: string; conditions: readonly (WatchEvent & { actionable: boolean })[] }[]>;
	/** One task's events now; null when it is closed or no board holds it. Throws when that cannot be read. */
	current(projectId: string, taskId: string): Promise<readonly WatchEvent[] | null>;
	/** The board's tasks, hidden ones too. */
	board(projectId: string): Promise<readonly Pick<Task, "seq" | "status" | "statusEnteredAt" | "movedAt">[]>;
	onChange: TopicEvents["onChange"];
}

const linkable = (id: string) => id === "prompt" || id === "launch-failed" || id === "agent-exited";
const eventKey = ({ projectId, taskId, id, version }: LedgerTopicEvent) => `${projectId}:${taskId}#${id}@${version}`;

export function createTopicEvents(readers: TopicEventReaders): TopicEvents {
	/** Events this process has seen present. Prompts live in its memory: only then does absence mean one is over. */
	const seen = new Set<string>();
	return {
		async link(parentId, token) {
			const [, ref, id, version] = /^<?([^<>#\s]+)>?#([^#\s]+)@([^@\s]+)$/.exec(token.trim()) ?? [];
			if (!ref) return { error: "event is ref#id@version, as task_watch prints them" };
			if (id.startsWith("approval:")) return { error: "dev3 shows that dialog to the user itself, so it needs no topic" };
			if (!linkable(id)) return { error: "Only an open prompt, a failed launch or an exited agent can be waited on" };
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
			// Another prompt open there: the linked one is over, the task still waits for the user.
			return event.id === "prompt" && (events.some((each) => each.id === "prompt") || !seen.has(eventKey(event))) ? "absent" : "gone";
		},
		async closedAt(projectId, seq) {
			let last: string | null = null;
			try {
				// Variants share a number: all of them must be closed.
				for (const task of await readers.board(projectId)) {
					if (task.seq !== seq) continue;
					const at = task.statusEnteredAt ?? task.movedAt;
					if ((task.status !== "completed" && task.status !== "cancelled") || !at) return null;
					if (!last || at > last) last = at;
				}
			} catch (error) {
				log.warn("Could not read the board for a topic's task", { seq, error: String(error) });
				return null;
			}
			return last;
		},
		onChange: (listener) => readers.onChange(listener),
	};
}

export interface LinkedTopic {
	topicId: string;
	event: LedgerTopicEvent;
}

/** A topic only the agent's word keeps open. `seen`: its `moved`; `at`: its newest entry; `userAt`: the user's last word. */
export interface ClaimedTopic {
	topicId: string;
	taskSeq: number;
	seen: string;
	at: string;
	userAt?: string;
}

const touches = (change: TopicEventChange, key: string, event: LedgerTopicEvent): boolean =>
	change.key !== undefined
		? change.key === key
		: (!change.projectId || change.projectId === event.projectId) && (!change.taskIds || change.taskIds.includes(event.taskId));

/** The conversations known to hold a topic dev3 may close. A second close, here or in another dev3, finds none open. */
export class TopicActionCloser<T> {
	private readonly held = new Map<string, T>();
	private readonly changes: TopicEventChange[] = [];
	private off: (() => void) | null = null;
	private timer: ReturnType<typeof setTimeout> | null = null;

	constructor(
		private readonly events: TopicEvents,
		/** Each close reads the conversation again: it may have changed since it was listed. */
		private readonly host: {
			linked(of: T): LinkedTopic[];
			close(of: T, topic: LinkedTopic): void;
			/** The board its topics' task numbers are of. */
			projectId(of: T): string;
			claimed(of: T): ClaimedTopic[];
			closeClaimed(of: T, topic: ClaimedTopic): void;
		},
	) {}

	/** At a turn's start and end, when the chat is opened, when a linked action may end and once a dead run's replies are filed. */
	look(key: string, of: T): void {
		if (!this.holds(of)) return;
		this.held.set(key, of);
		this.off ??= this.events.onChange((change) => this.later(change));
		this.later({ key });
	}

	private holds(of: T): boolean {
		return this.host.linked(of).length > 0 || this.host.claimed(of).length > 0;
	}

	private async checkClaimed(key: string, of: T, changes: readonly TopicEventChange[]): Promise<void> {
		const projectId = this.host.projectId(of);
		// A closed prompt names its task and says nothing about a board.
		const touched = changes.some((change) => (change.key !== undefined ? change.key === key : !change.taskIds && (!change.projectId || change.projectId === projectId)));
		if (!touched) return;
		const closed = new Map<number, string | null>();
		for (const topic of this.host.claimed(of)) {
			if (!closed.has(topic.taskSeq)) closed.set(topic.taskSeq, await this.events.closedAt(projectId, topic.taskSeq));
			const at = closed.get(topic.taskSeq);
			// A word of the user's after the close is a new matter.
			if (at && (topic.userAt ?? "") < at) this.host.closeClaimed(of, topic);
		}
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
				await this.checkClaimed(key, of, changes);
				if (!this.holds(of)) this.held.delete(key);
			} catch (error) {
				log.warn("Could not look at a conversation's topics", { error: String(error) });
			}
		}
		if (this.held.size) return;
		this.off?.();
		this.off = null;
	}
}
