import type { HarnessDiscussion, HarnessDiscussionAnchor } from "../../shared/harness-discussions";
import { unsentKey } from "../../shared/unsent-text";
import { api } from "../rpc";
import { unsentBox } from "./unsent-box";

/** What this window keeps about discussions: unsent words, which cards are folded, and which answers were seen. */

export interface NewDiscussion {
	anchor: HarnessDiscussionAnchor;
	text: string;
	/** Its message's id: sending again after a failure opens the same thread. */
	messageId: string;
}

const draftReaders = new Set<() => void>();
const draftsChanged = () => {
	for (const reader of draftReaders) reader();
};
/** On disk too: a restart loses neither the words nor their message's id, so dev3 knows them when they come again. */
const opening = unsentBox<NewDiscussion>("discussion", ({ text }) => text, draftsChanged);
const replies = unsentBox<{ text: string; messageId: string }>("reply", ({ text }) => text, draftsChanged);
export const openingKey = (taskId: string) => unsentKey(taskId, "discussion");
export const replyBoxKey = (taskId: string, discussionId: string) => unsentKey(taskId, "reply", discussionId);
const replyKey = (taskId: string, discussionId: string) => `${taskId}\u0000${discussionId}`;

export const newDiscussionOf = (taskId: string): NewDiscussion | null => opening.get(openingKey(taskId)) ?? null;
export function keepNewDiscussion(taskId: string, draft: NewDiscussion | null): void {
	if (draft) opening.set(openingKey(taskId), draft);
	else opening.delete(openingKey(taskId));
}
/** Other words are another message: under the id of a send that may have arrived, the host would drop them. */
const messageIdFor = (before: { text: string; messageId: string } | undefined, text: string): string => (before && before.text.trim() === text.trim() ? before.messageId : crypto.randomUUID());
export function keepNewDiscussionText(taskId: string, text: string): void {
	const kept = opening.get(openingKey(taskId));
	if (kept) keepNewDiscussion(taskId, { ...kept, text, messageId: messageIdFor(kept, text) });
}

/** An anchored thread also has a margin card: its Topics card keeps words and a message id of its own. */
const TOPICS_DRAFT = "\u0000topics";
export const topicDraftKey = (topicKey: string, discussion?: HarnessDiscussion) => (discussion?.anchor ? topicKey + TOPICS_DRAFT : topicKey);
/** Whether `id` names this thread: a topic merged into it answers to its old id. */
export const isThread = (discussion: HarnessDiscussion, id: string) => discussion.id === id || !!discussion.absorbed?.includes(id);

/** Drafts whose card action is under way: a card opened anew must not send the same words. */
const busyCards = new Set<string>();
/** The id the discussion not sent yet goes by among them. */
export const NEW_DISCUSSION = "\u0000new";
/** Why a card's last action failed: it shows in a card opened anew too. */
const draftFailures = new Map<string, string>();
export function subscribeDrafts(onChange: () => void): () => void {
	draftReaders.add(onChange);
	return () => draftReaders.delete(onChange);
}
export const cardBusy = (taskId: string, discussionId: string): boolean => busyCards.has(replyKey(taskId, discussionId));
export function setCardBusy(taskId: string, discussionId: string, busy: boolean): void {
	if (busy) busyCards.add(replyKey(taskId, discussionId));
	else busyCards.delete(replyKey(taskId, discussionId));
	draftsChanged();
}

export const cardFailure = (taskId: string, discussionId: string): string | null => draftFailures.get(replyKey(taskId, discussionId)) ?? null;
export function setCardFailure(taskId: string, discussionId: string, failure: string | null): void {
	if (failure === null) draftFailures.delete(replyKey(taskId, discussionId));
	else draftFailures.set(replyKey(taskId, discussionId), failure);
	draftsChanged();
}

export const replyDraftOf = (taskId: string, discussionId: string) => replies.get(replyBoxKey(taskId, discussionId));
export function keepReplyDraft(taskId: string, discussionId: string, text: string): void {
	const key = replyBoxKey(taskId, discussionId);
	const before = replies.get(key);
	if (text) replies.set(key, { text, messageId: messageIdFor(before, text) });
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

const MEMORY_NOTE_KEY = "dev3-discussion-memory-note";
const MEMORY_NOTES = 3;

function memoryNotes(): string[] {
	try {
		const ids: unknown = JSON.parse(localStorage.getItem(MEMORY_NOTE_KEY) ?? "[]");
		return Array.isArray(ids) ? ids : [];
	} catch {
		return [];
	}
}
/** Whether this thread says that the agent remembers it in the chat too: only the first few a person has do. */
export const hasMemoryNote = (discussionId: string): boolean => memoryNotes().includes(discussionId);
export function claimMemoryNote(discussionId: string): boolean {
	const ids = memoryNotes();
	if (ids.includes(discussionId)) return true;
	if (ids.length >= MEMORY_NOTES) return false;
	try {
		localStorage.setItem(MEMORY_NOTE_KEY, JSON.stringify([...ids, discussionId]));
		return true;
	} catch {
		// It could not be counted, so it would show forever.
		return false;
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
	replies.delete(replyBoxKey(taskId, discussionId));
	replies.delete(replyBoxKey(taskId, discussionId + TOPICS_DRAFT));
	draftFailures.delete(key);
	draftFailures.delete(key + TOPICS_DRAFT);
	draftsChanged();
	if (all().delete(key)) store();
}

/** Whether words of this thread, or of one merged into it, are on their way out: until they settle no draft moves. */
export const mergedBusy = (taskId: string, discussion: HarnessDiscussion): boolean =>
	[discussion.id, ...(discussion.absorbed ?? [])].some((id) => cardBusy(taskId, id) || cardBusy(taskId, id + TOPICS_DRAFT));

/** Moves the unsent words of the topics merged into this one below its own. */
export function absorbReplyDrafts(taskId: string, discussion: HarnessDiscussion): void {
	const into = replyKey(taskId, topicDraftKey(discussion.id, discussion));
	const intoBox = replyBoxKey(taskId, topicDraftKey(discussion.id, discussion));
	for (const from of (discussion.absorbed ?? []).flatMap((id) => [id, id + TOPICS_DRAFT])) {
		const old = replyKey(taskId, from);
		// Both warnings stay: either may say that words have already arrived.
		const failures = [draftFailures.get(into), draftFailures.get(old)].filter((each) => each !== undefined);
		if (draftFailures.delete(old)) draftFailures.set(into, failures.join("\n"));
		const oldBox = replyBoxKey(taskId, from);
		const draft = replies.get(oldBox);
		if (draft) {
			const own = replies.get(intoBox)?.text;
			replies.delete(oldBox);
			// Alone, the words keep their id, so the host knows them when they come again. Joined, they are a new message.
			if (!own?.trim()) replies.set(intoBox, draft);
			else if (draft.text.trim()) replies.set(intoBox, { text: `${own}\n${draft.text}`, messageId: crypto.randomUUID() });
		}
	}
	draftsChanged();
}

/** A merge can move the host's mark back, so what this window read before one counts no longer. */
const readKey = (taskId: string, discussion: HarnessDiscussion) => `${replyKey(taskId, discussion.id)}\u0000${discussion.absorbed?.length ?? 0}`;
/** The newest message this window showed, and what the host was told of it. In memory only. */
const readHere = new Map<string, string>();
const told = new Map<string, { to: string; busy: boolean }>();

/** Up to when the user has read the thread: here or elsewhere. */
function readMark(taskId: string, discussion: HarnessDiscussion): string | undefined {
	const here = readHere.get(readKey(taskId, discussion));
	return here && !(discussion.readTo && discussion.readTo > here) ? here : discussion.readTo;
}

/** Whether the agent wrote in the thread since the user last saw it. */
export function discussionUnread(taskId: string, discussion: HarnessDiscussion): boolean {
	const to = readMark(taskId, discussion);
	const news = (message: HarnessDiscussion["messages"][number]) => message.from === "agent" && !message.quiet;
	if (to !== undefined) return discussion.messages.some((message) => news(message) && message.at > to);
	// Read before the host kept marks: the count saved here then.
	return discussion.messages.slice(all().get(replyKey(taskId, discussion.id))?.seen ?? 0).some(news);
}

const readers = new Set<() => void>();
/** A thread was read further: what waits for the user may have changed. */
export function subscribeReads(onRead: () => void): () => void {
	readers.add(onRead);
	return () => readers.delete(onRead);
}
export function markDiscussionSeen(projectId: string, taskId: string, discussion: HarnessDiscussion): void {
	const last = discussion.messages[discussion.messages.length - 1]?.at;
	if (!last || (discussion.readTo ?? "") >= last) return;
	const further = (readMark(taskId, discussion) ?? "") < last;
	if (further) readHere.set(readKey(taskId, discussion), last);
	tellHost(projectId, taskId, discussion);
	if (further) for (const reader of readers) reader();
}

/** One request per thread at a time. A failed one is silent, and the next showing sends again. */
function tellHost(projectId: string, taskId: string, discussion: HarnessDiscussion): void {
	const key = readKey(taskId, discussion);
	const to = readHere.get(key);
	const last = told.get(key);
	if (!to || last?.busy || (last && last.to >= to)) return;
	told.set(key, { to, busy: true });
	api.request.readHarnessDiscussion({ projectId, taskId, discussionId: discussion.id, to, merges: discussion.absorbed?.length ?? 0 }).then(
		() => {
			told.set(key, { to, busy: false });
			tellHost(projectId, taskId, discussion);
		},
		() => told.delete(key),
	);
}

export function _resetDiscussionStore(): void {
	opening.clear();
	replies.clear();
	busyCards.clear();
	draftFailures.clear();
	draftsChanged();
	readHere.clear();
	told.clear();
	kept = null;
}
