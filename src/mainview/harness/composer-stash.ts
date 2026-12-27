import { parseUnsentKey, type StoredAttachments, unsentKey } from "../../shared/unsent-text";
import { flushUnsent, registerUnsentKind, saveUnsent } from "../unsent-text";
import type { TrayImage } from "./composer-images";
import type { TrayPaste } from "./composer-pastes";
import { loadAttachments, storeAttachments } from "./stored-attachments";

/** A draft set aside with ⌃S: its words, pastes, images and caret, until ⌃S or the next send brings it back. */
export interface StashedDraft {
	text: string;
	images: TrayImage[];
	pastes: TrayPaste[];
	caret: number;
	/** Attachments still on disk only, from before this page: {@link loadStashed} reads them. */
	stored?: StoredAttachments;
	/** Attachments the disk no longer had. */
	lost?: number;
}

/** Per chat: beyond this ⌃S refuses instead of dropping the oldest. */
export const MAX_STASHED_DRAFTS = 10;
/** Stashed images across every chat stay within the same bound as draft attachments. */
export const MAX_STASHED_IMAGE_BYTES = 32 * 1024 * 1024;

export type StashRefusal = "full" | "tooBig";

const NONE: readonly StashedDraft[] = [];
const stashes = new Map<string, readonly StashedDraft[]>();
const watchers = new Set<(chatId: string) => void>();
export const stashKey = (chatId: string) => unsentKey(chatId, "stash");

/** One stashed draft as it is on disk. */
export interface StoredDraft extends Partial<StoredAttachments> {
	text: string;
	caret?: number;
}

export const fromStored = (draft: StoredDraft): StashedDraft => {
	const stored = { images: draft.images ?? [], pastes: draft.pastes ?? [] };
	return { text: String(draft.text ?? ""), images: [], pastes: [], caret: Number(draft.caret) || 0, ...(stored.images.length || stored.pastes.length ? { stored } : {}) };
};

async function toStored(chatId: string, draft: StashedDraft): Promise<StoredDraft> {
	const held = await storeAttachments(stashKey(chatId), draft);
	const images = [...(draft.stored?.images ?? []), ...held.images];
	const pastes = [...(draft.stored?.pastes ?? []), ...held.pastes];
	return { text: draft.text, caret: draft.caret, ...(images.length ? { images } : {}), ...(pastes.length ? { pastes } : {}) };
}

function setStash(chatId: string, drafts: readonly StashedDraft[], save = true): void {
	if (drafts.length) stashes.set(chatId, drafts);
	else stashes.delete(chatId);
	if (save) saveStash(chatId);
	for (const watch of watchers) watch(chatId);
}

function saveStash(chatId: string): void {
	saveUnsent(stashKey(chatId), async () => {
		const now = stashedDrafts(chatId);
		return now.length ? { drafts: await Promise.all(now.map((draft) => toStored(chatId, draft))) } : null;
	}, true);
}

const storedDrafts = (value: unknown): StoredDraft[] => {
	const drafts = (value as { drafts?: unknown } | null)?.drafts;
	return Array.isArray(drafts) ? (drafts as StoredDraft[]) : [];
};

registerUnsentKind("stash", {
	adopt: (key, value) => setStash(parseUnsentKey(key).chatKey, storedDrafts(value).map(fromStored), false),
	// Both windows changed the stash: every draft either of them holds stays.
	setAside: async (key, value) => {
		const { chatKey } = parseUnsentKey(key);
		const mine = new Set((await Promise.all(stashedDrafts(chatKey).map((draft) => toStored(chatKey, draft)))).map((draft) => JSON.stringify(draft)));
		const theirs = storedDrafts(value).filter((draft) => !mine.has(JSON.stringify(draft)));
		if (theirs.length) setStash(chatKey, [...theirs.map(fromStored), ...stashedDrafts(chatKey)]);
	},
});

/** The stash changed other than by this composer's own ⌃S. */
export function onStashChanged(watch: (chatId: string) => void): () => void {
	watchers.add(watch);
	return () => void watchers.delete(watch);
}

export function stashedDrafts(chatId: string): readonly StashedDraft[] {
	return stashes.get(chatId) ?? NONE;
}

export const newestStashed = (chatId: string): StashedDraft | undefined => stashedDrafts(chatId)[stashedDrafts(chatId).length - 1];

const imageBytes = (draft: StashedDraft) => draft.images.reduce((sum, image) => sum + image.bytes, 0);

/** Sets the draft aside, newest last; refused, nothing changes and nothing is dropped. `keep`: never refused, for text with no other place. */
export function stashDraft(chatId: string, draft: StashedDraft, { keep = false }: { keep?: boolean } = {}): StashRefusal | null {
	const drafts = stashedDrafts(chatId);
	if (!keep && drafts.length >= MAX_STASHED_DRAFTS) return "full";
	const held = [...stashes.values()].flat().reduce((sum, each) => sum + imageBytes(each), 0);
	if (!keep && held + imageBytes(draft) > MAX_STASHED_IMAGE_BYTES) return "tooBig";
	setStash(chatId, [...drafts, draft]);
	return null;
}

/** Text that lost its box, to another window or a restart: in the stash on disk before the box's own copy goes. */
export async function stashKept(chatId: string, draft: StoredDraft): Promise<void> {
	if (!draft.text?.trim() && !draft.images?.length && !draft.pastes?.length) return;
	stashDraft(chatId, fromStored(draft), { keep: true });
	await flushUnsent(stashKey(chatId));
}

/** Reads the newest stashed draft's attachments into memory, so taking it out needs no wait. */
export async function loadStashed(chatId: string): Promise<void> {
	const newest = newestStashed(chatId);
	if (!newest?.stored) return;
	const { images, pastes, lost } = await loadAttachments(stashKey(chatId), newest.stored);
	setStash(chatId, stashedDrafts(chatId).map((draft) => (draft === newest ? { ...newest, stored: undefined, images: [...images, ...newest.images], pastes: [...pastes, ...newest.pastes], ...(lost ? { lost } : {}) } : draft)), false);
}

/** Takes the newest stashed draft back out. One whose attachments are not read yet goes through {@link loadStashed} first. */
export function popStashedDraft(chatId: string): StashedDraft | null {
	const drafts = stashedDrafts(chatId);
	const draft = newestStashed(chatId);
	if (!draft) return null;
	setStash(chatId, drafts.slice(0, -1), false);
	// The box takes it in this same tick and is written first: dying in between leaves it in both, never in neither.
	queueMicrotask(() => void flushUnsent(unsentKey(chatId, "draft")).then(() => saveStash(chatId)));
	return draft;
}

/** Tests only: forgets every stash of this page. */
export function _resetComposerStash(): void {
	stashes.clear();
}
