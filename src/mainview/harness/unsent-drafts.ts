import { useSyncExternalStore } from "react";
import { NEW_TASK_OWNER, parseUnsentKey } from "../../shared/unsent-text";
import { hasUnsentText, onUnsentTextChanged, unsavedKeys } from "../unsent-text";

/**
 * What this page would lose if dev3 quit now: text the disk could not take, and files still on their way into a chat.
 * Saved text is not here: it comes back at the next start (decisions/2026/12/27/unsent-text-on-disk.md). The heartbeat
 * reports only whether there is any, so a pending restart waits for it; the Update popover lists this window's own spots.
 */

export type UnsavedKind = "text" | "attachments" | "stash";

export interface UnsavedSpot {
	/** The conversation key: a task id, or a task's added chat (`harnessConversationKey`). */
	chatKey: string;
	kind: UnsavedKind;
	/** Known once a composer for it mounted in this page. */
	projectId: string | null;
}

const projectOfChat = new Map<string, string>();
const attaching = new Map<string, number>();
const listeners = new Set<() => void>();
/** Boxes that keep their text in this window only; each yields the chats it holds some for. */
const windowOnly = new Set<() => Iterable<string>>();

export function registerWindowOnlyText(chats: () => Iterable<string>): void {
	windowOnly.add(chats);
}
export function unsavedChanged(): void {
	for (const listener of listeners) listener();
}

/** The project a chat belongs to, so the popover can open it. */
export function noteDraftProject(chatKey: string, projectId: string): void {
	projectOfChat.set(chatKey, projectId);
}

/** Files on their way into this chat's box. */
export const isAttachingTo = (chatKey: string): boolean => attaching.has(chatKey);
export function countAttachingTo(chatKey: string, by: number): void {
	const left = (attaching.get(chatKey) ?? 0) + by;
	if (left > 0) attaching.set(chatKey, left);
	else attaching.delete(chatKey);
	unsavedChanged();
}

export function onUnsavedChanged(listener: () => void): () => void {
	listeners.add(listener);
	const stop = onUnsentTextChanged(listener);
	return () => {
		listeners.delete(listener);
		stop();
	};
}

/** One entry per chat and kind, in a stable order. */
export function unsavedSpots(): UnsavedSpot[] {
	const seen = new Map<string, UnsavedSpot>();
	const add = (chatKey: string, kind: UnsavedKind) => seen.set(`${kind}\u0000${chatKey}`, { chatKey, kind, projectId: projectOfChat.get(chatKey) ?? null });
	for (const key of unsavedKeys()) {
		const { chatKey, kind } = parseUnsentKey(key);
		add(chatKey, kind === "stash" ? "stash" : "text");
	}
	for (const chatKey of attaching.keys()) add(chatKey, "attachments");
	for (const chats of windowOnly) for (const chatKey of chats()) add(chatKey, "attachments");
	return [...seen.values()].sort((a, b) => a.chatKey.localeCompare(b.chatKey) || a.kind.localeCompare(b.kind));
}

export const hasUnsavedInput = (): boolean => unsavedSpots().length > 0;
/** What goes with this chat if it closes: text in any of its boxes, and files still on their way in or open in an editor. */
export const holdsUnsentInput = (chatKey: string): boolean => hasUnsentText(chatKey) || unsavedSpots().some((spot) => spot.chatKey === chatKey);
/** Whether a spot is a chat; the New Task form is none. */
export const isChatSpot = ({ chatKey }: UnsavedSpot): boolean => chatKey !== NEW_TASK_OWNER;

let cached: { json: string; spots: UnsavedSpot[] } = { json: "[]", spots: [] };
function snapshot(): UnsavedSpot[] {
	const spots = unsavedSpots();
	const json = JSON.stringify(spots);
	if (json !== cached.json) cached = { json, spots };
	return cached.spots;
}

/** This page's unsaved input, kept current. */
export function useUnsavedSpots(): UnsavedSpot[] {
	return useSyncExternalStore(onUnsavedChanged, snapshot, snapshot);
}

/** Tests only. */
export function _resetUnsavedInput(): void {
	projectOfChat.clear();
	attaching.clear();
	listeners.clear();
}
