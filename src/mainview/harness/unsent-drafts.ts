import { useSyncExternalStore } from "react";
import { noteDraftInput } from "../user-input-activity";

/**
 * Every place this page keeps dev3 Agent chat input nobody has sent: a typed message, attachments with no text, a
 * Ctrl+S stash, a recalled prompt the user changed, an edit in progress. The heartbeat reports only whether there is
 * any (`hasUnsentDraft`), so a pending app restart waits for it; the Update popover lists this window's own spots.
 * Nothing else leaves the page: no text, no names, no paths. See decisions/2026/12/21/restart-waits-for-dev3-agent-work.md.
 */

export type UnsentDraftKind = "text" | "attachments" | "stash";

export interface UnsentDraftSpot {
	/** The conversation key: a task id, or a task's added chat (`harnessConversationKey`). */
	chatKey: string;
	kind: UnsentDraftKind;
	/** Known once a composer for it mounted in this page; null for one only restored from storage. */
	projectId: string | null;
}

/** Where an added chat's draft and every chat's stash survive a reload of this window; owned here so the scan matches. */
export const CHAT_DRAFT_STORAGE_PREFIX = "dev3-chat-draft:";
export const CHAT_STASH_STORAGE_PREFIX = "dev3-chat-stash:";

type Source = () => Iterable<{ chatKey: string; kind: UnsentDraftKind }>;

const sources = new Set<Source>();
const projectOfChat = new Map<string, string>();
const listeners = new Set<() => void>();

/** A store of unsent input; the returned function takes it back out (a composer unmounting). */
export function registerUnsentDraftSource(source: Source): () => void {
	sources.add(source);
	return () => {
		sources.delete(source);
		notify();
	};
}

/** The project a chat belongs to, so the popover can open it. */
export function noteDraftProject(chatKey: string, projectId: string): void {
	projectOfChat.set(chatKey, projectId);
}

/** The user changed unsent input: listeners re-read, and it counts as input, so a restart's agreement does not cover it. */
export function unsentDraftsChanged(): void {
	noteDraftInput();
	notify();
}

function notify(): void {
	for (const listener of listeners) {
		try {
			listener();
		} catch {
			/* a listener never breaks the composer */
		}
	}
}

export function onUnsentDraftsChanged(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

function storedSpots(): { chatKey: string; kind: UnsentDraftKind }[] {
	const spots: { chatKey: string; kind: UnsentDraftKind }[] = [];
	try {
		for (let index = 0; index < sessionStorage.length; index++) {
			const key = sessionStorage.key(index);
			if (!key || !sessionStorage.getItem(key)) continue;
			if (key.startsWith(CHAT_DRAFT_STORAGE_PREFIX)) spots.push({ chatKey: key.slice(CHAT_DRAFT_STORAGE_PREFIX.length), kind: "text" });
			else if (key.startsWith(CHAT_STASH_STORAGE_PREFIX)) spots.push({ chatKey: key.slice(CHAT_STASH_STORAGE_PREFIX.length), kind: "stash" });
		}
	} catch {
		/* blocked storage holds nothing */
	}
	return spots;
}

/** This page's unsent input, one entry per chat and kind, in a stable order. */
export function unsentDraftSpots(): UnsentDraftSpot[] {
	const seen = new Map<string, UnsentDraftSpot>();
	const add = ({ chatKey, kind }: { chatKey: string; kind: UnsentDraftKind }) => {
		const id = `${kind}\u0000${chatKey}`;
		if (!seen.has(id)) seen.set(id, { chatKey, kind, projectId: projectOfChat.get(chatKey) ?? null });
	};
	for (const source of sources) {
		try {
			for (const spot of source()) add(spot);
		} catch {
			/* a broken source must not hide the others */
		}
	}
	for (const spot of storedSpots()) add(spot);
	return [...seen.values()].sort((a, b) => a.chatKey.localeCompare(b.chatKey) || a.kind.localeCompare(b.kind));
}

export function hasUnsentDraft(): boolean {
	return unsentDraftSpots().length > 0;
}

let cachedSpots: { json: string; spots: UnsentDraftSpot[] } = { json: "[]", spots: [] };
function spotsSnapshot(): UnsentDraftSpot[] {
	const spots = unsentDraftSpots();
	const json = JSON.stringify(spots);
	if (json !== cachedSpots.json) cachedSpots = { json, spots };
	return cachedSpots.spots;
}

/** This page's unsent input, kept current: the Update popover lists it so a forgotten draft can be found. */
export function useUnsentDraftSpots(): UnsentDraftSpot[] {
	return useSyncExternalStore(onUnsentDraftsChanged, spotsSnapshot, spotsSnapshot);
}

/** Tests only: no sources, projects or listeners. */
export function _resetUnsentDrafts(): void {
	sources.clear();
	projectOfChat.clear();
	listeners.clear();
}
