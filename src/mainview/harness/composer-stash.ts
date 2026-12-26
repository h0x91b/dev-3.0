import type { TrayImage } from "./composer-images";
import { type TrayPaste, trayPaste } from "./composer-pastes";
import { CHAT_STASH_STORAGE_PREFIX, registerUnsentDraftSource, unsentDraftsChanged } from "./unsent-drafts";

/** A draft set aside with ⌃S: its words, pastes, images and caret, until ⌃S or the next send brings it back. */
export interface StashedDraft {
	text: string;
	images: TrayImage[];
	pastes: TrayPaste[];
	caret: number;
	/** Images it had that a reload of the window could not keep. */
	imagesLost?: number;
}

/** Per chat: beyond this ⌃S refuses instead of dropping the oldest. */
export const MAX_STASHED_DRAFTS = 10;
/** Stashed images across every chat stay within the same bound as draft attachments. */
export const MAX_STASHED_IMAGE_BYTES = 32 * 1024 * 1024;

export type StashRefusal = "full" | "tooBig";

const stashes = new Map<string, StashedDraft[]>();
const storageKey = (chatId: string) => `${CHAT_STASH_STORAGE_PREFIX}${chatId}`;

// A stash is unsent text too: a pending restart waits for it (storage holds the ones this page has not read yet).
registerUnsentDraftSource(function* () {
	for (const [chatKey, drafts] of stashes) if (drafts.length) yield { chatKey, kind: "stash" as const };
});

interface StoredDraft {
	text: string;
	pastes: string[];
	caret: number;
	images: number;
}

/** Text and pastes survive a reload of this window; images are only held in memory and are counted as lost. */
function fromStorage(chatId: string): StashedDraft[] {
	try {
		const raw = sessionStorage.getItem(storageKey(chatId));
		const stored = raw ? (JSON.parse(raw) as StoredDraft[]) : [];
		if (!Array.isArray(stored)) return [];
		return stored.map((draft) => ({
			text: String(draft.text ?? ""),
			pastes: (draft.pastes ?? []).map((text) => trayPaste(String(text))),
			images: [],
			caret: Number(draft.caret) || 0,
			...(draft.images ? { imagesLost: draft.images } : {}),
		}));
	} catch {
		return [];
	}
}

function persist(chatId: string, drafts: StashedDraft[]): void {
	unsentDraftsChanged();
	try {
		sessionStorage.removeItem(storageKey(chatId));
		if (drafts.length === 0) return;
		const stored: StoredDraft[] = drafts.map((draft) => ({ text: draft.text, pastes: draft.pastes.map((paste) => paste.text), caret: draft.caret, images: draft.images.length + (draft.imagesLost ?? 0) }));
		sessionStorage.setItem(storageKey(chatId), JSON.stringify(stored));
	} catch {
		/* Blocked or full: the stash still lives in this window. */
	}
}

export function stashedDrafts(chatId: string): readonly StashedDraft[] {
	let drafts = stashes.get(chatId);
	if (!drafts) {
		drafts = fromStorage(chatId);
		stashes.set(chatId, drafts);
	}
	return drafts;
}

const imageBytes = (draft: StashedDraft) => draft.images.reduce((sum, image) => sum + image.bytes, 0);

/** Sets the draft aside, newest last; refused, nothing changes and nothing is dropped. `keep`: never refused, for text with no other place. */
export function stashDraft(chatId: string, draft: StashedDraft, { keep = false }: { keep?: boolean } = {}): StashRefusal | null {
	const drafts = [...stashedDrafts(chatId)];
	if (!keep && drafts.length >= MAX_STASHED_DRAFTS) return "full";
	const held = [...stashes.values()].flat().reduce((sum, each) => sum + imageBytes(each), 0);
	if (!keep && held + imageBytes(draft) > MAX_STASHED_IMAGE_BYTES) return "tooBig";
	drafts.push(draft);
	stashes.set(chatId, drafts);
	persist(chatId, drafts);
	return null;
}

/** Takes the newest stashed draft back out. */
export function popStashedDraft(chatId: string): StashedDraft | null {
	const drafts = [...stashedDrafts(chatId)];
	const draft = drafts.pop() ?? null;
	stashes.set(chatId, drafts);
	persist(chatId, drafts);
	return draft;
}

/** Tests only: forgets every stash; `{ reload: true }` keeps what this window stored, as a reload would. */
export function _resetComposerStash({ reload = false }: { reload?: boolean } = {}): void {
	stashes.clear();
	if (reload) return;
	for (const key of Object.keys(sessionStorage)) if (key.startsWith(storageKey(""))) sessionStorage.removeItem(key);
}
