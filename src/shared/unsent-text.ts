/**
 * Text the user typed and has not sent, kept on the host's disk so a quit, a crash or an update does not lose it
 * (decisions/2026/12/27/unsent-text-on-disk.md). One slot per box; the page owns what a slot's value means.
 */
import { harnessOwnerTaskId } from "./harness-chats";

/** `<conversation key>/<kind>` or `<conversation key>/<kind>:<id>`, or `new-task/form:<id>`. */
export type UnsentKey = string;

/** The one owner that is no task: the New Task form. */
export const NEW_TASK_OWNER = "new-task";

export function unsentKey(chatKey: string, kind: string, id?: string): UnsentKey {
	return `${chatKey}/${kind}${id === undefined ? "" : `:${id}`}`;
}

export function parseUnsentKey(key: UnsentKey): { owner: string; chatKey: string; kind: string; id: string } {
	const slash = key.indexOf("/");
	const chatKey = key.slice(0, slash);
	const slot = key.slice(slash + 1);
	const colon = slot.indexOf(":");
	return { owner: harnessOwnerTaskId(chatKey), chatKey, kind: colon < 0 ? slot : slot.slice(0, colon), id: colon < 0 ? "" : slot.slice(colon + 1) };
}

/** A picture or a long paste, stored once beside the slots that name it. */
export interface StoredImage { blob: string; name: string; mimeType: string; bytes: number }
export interface StoredPaste { blob: string }
export interface StoredAttachments { images: StoredImage[]; pastes: StoredPaste[] }

export interface UnsentEntry {
	key: UnsentKey;
	/** Grows with every write; 0 for a slot never written. */
	rev: number;
	/** JSON; null once sent or cleared. */
	value: unknown;
	/** In a list: whether a page that is still alive wrote it last. False: a restart cut it off. */
	open?: boolean;
}

export interface UnsentSave {
	key: UnsentKey;
	/** The revision this page last saw. */
	base: number;
	value: unknown;
	/** The send still on its way with this text: once dev3 took it, its words are cut from what is saved. */
	sendId?: string;
	/** Since the user's last change, by the page's own clock. */
	idleMs: number;
	/** The page's heartbeat id. */
	by: string;
}

export type UnsentSaved =
	| { rev: number }
	/** Another page wrote since `base`; nothing was saved. `older`: its text is the newer one. */
	| { conflict: true; rev: number; value: unknown; older: boolean }
	/** These attachments are not on disk: nothing was saved. */
	| { missing: string[] };

/** What a send takes out of its box: dev3 cuts it from disk as it takes the message. */
export interface UnsentSend {
	key: UnsentKey;
	/** The box's own words, untrimmed. */
	text: string;
	/** Names this send to a save of the same box that arrives after it. */
	id: string;
	by: string;
	/** The revision of the box its page last saw: a later write by another page is that page's own text. */
	base: number;
}
