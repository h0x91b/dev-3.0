import type { HarnessDiscussion, HarnessDiscussionAnchor } from "../../shared/harness-discussions";

/** What this window keeps about discussions: unsent words, which cards are folded, and which answers were seen. */

export interface NewDiscussion {
	anchor: HarnessDiscussionAnchor;
	text: string;
	/** Its message's id: sending again after a failure opens the same thread. */
	messageId: string;
}

const opening = new Map<string, NewDiscussion>();
const replies = new Map<string, { text: string; messageId: string }>();
const replyKey = (taskId: string, discussionId: string) => `${taskId}\u0000${discussionId}`;

export const newDiscussionOf = (taskId: string): NewDiscussion | null => opening.get(taskId) ?? null;
export function keepNewDiscussion(taskId: string, draft: NewDiscussion | null): void {
	if (draft) opening.set(taskId, draft);
	else opening.delete(taskId);
}

/** An anchored thread also has a margin card: its Topics card keeps words and a message id of its own. */
const TOPICS_DRAFT = "\u0000topics";
export const topicDraftKey = (topicKey: string, discussion?: HarnessDiscussion) => (discussion?.anchor ? topicKey + TOPICS_DRAFT : topicKey);
/** Whether `id` names this thread: a topic merged into it answers to its old id. */
export const isThread = (discussion: HarnessDiscussion, id: string) => discussion.id === id || !!discussion.absorbed?.includes(id);

export const replyDraftOf = (taskId: string, discussionId: string) => replies.get(replyKey(taskId, discussionId));
export function keepReplyDraft(taskId: string, discussionId: string, text: string): void {
	const key = replyKey(taskId, discussionId);
	if (text) replies.set(key, { text, messageId: replies.get(key)?.messageId ?? crypto.randomUUID() });
	else replies.delete(key);
}

interface Kept {
	/** The user's own choice, for as long as the thread stays resolved or unresolved as it was then. */
	open?: { open: boolean; resolved: boolean };
	seen?: number;
}

const STORAGE_KEY = "dev3-harness-discussions";
const MAX_KEPT = 300;
let kept: Map<string, Kept> | null = null;

function all(): Map<string, Kept> {
	if (kept) return kept;
	kept = new Map();
	try {
		const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
		if (Array.isArray(parsed)) for (const entry of parsed) if (Array.isArray(entry) && typeof entry[0] === "string" && entry[1] && typeof entry[1] === "object") kept.set(entry[0], entry[1] as Kept);
	} catch {
		// Unreadable: every thread shows as it does the first time.
	}
	return kept;
}

function keep(key: string, change: Kept): void {
	const map = all();
	const next = { ...map.get(key), ...change };
	map.delete(key);
	map.set(key, next);
	while (map.size > MAX_KEPT) map.delete(map.keys().next().value as string);
	store();
}

function store(): void {
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify([...all()]));
	} catch {
		// Storage off or full: the choice lasts as long as this window.
	}
}

/** An unresolved thread shows its card until the user folds it; a resolved one stays a marker until they open it. */
export function discussionOpen(taskId: string, discussion: HarnessDiscussion): boolean {
	const choice = all().get(replyKey(taskId, discussion.id))?.open;
	const resolved = !!discussion.resolvedAt;
	return choice && choice.resolved === resolved ? choice.open : !resolved;
}
export function keepDiscussionOpen(taskId: string, discussion: HarnessDiscussion, open: boolean): void {
	keep(replyKey(taskId, discussion.id), { open: { open, resolved: !!discussion.resolvedAt } });
}

/** Nothing of a removed thread stays in this window. */
export function forgetDiscussion(taskId: string, discussionId: string): void {
	const key = replyKey(taskId, discussionId);
	replies.delete(key);
	replies.delete(key + TOPICS_DRAFT);
	if (all().delete(key)) store();
}

/** Moves the unsent words of the topics merged into this one below its own; true when there were any. */
export function absorbReplyDrafts(taskId: string, discussion: HarnessDiscussion): boolean {
	const into = topicDraftKey(discussion.id, discussion);
	let moved = false;
	for (const from of (discussion.absorbed ?? []).flatMap((id) => [id, id + TOPICS_DRAFT])) {
		const draft = replyDraftOf(taskId, from);
		if (!draft) continue;
		const own = replyDraftOf(taskId, into)?.text;
		keepReplyDraft(taskId, into, own ? `${own}\n${draft.text}` : draft.text);
		replies.delete(replyKey(taskId, from));
		moved = true;
	}
	return moved;
}

/** Whether the agent wrote in the thread since its card was last on screen. */
export function discussionUnread(taskId: string, discussion: HarnessDiscussion): boolean {
	const seen = all().get(replyKey(taskId, discussion.id))?.seen ?? 0;
	return discussion.messages.slice(seen).some((message) => message.from === "agent");
}
const readers = new Set<() => void>();
/** A thread was read further: what waits for the user may have changed. */
export function subscribeReads(onRead: () => void): () => void {
	readers.add(onRead);
	return () => readers.delete(onRead);
}
export function markDiscussionSeen(taskId: string, discussion: HarnessDiscussion): void {
	const key = replyKey(taskId, discussion.id);
	if ((all().get(key)?.seen ?? 0) >= discussion.messages.length) return;
	keep(key, { seen: discussion.messages.length });
	for (const reader of readers) reader();
}

export function _resetDiscussionStore(): void {
	opening.clear();
	replies.clear();
	kept = null;
}
