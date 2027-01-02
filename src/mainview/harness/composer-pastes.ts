import { composedPromptLength, type HarnessModelOption, type HarnessPastedPart, type HarnessPendingSource, isChipPaste, MAX_MESSAGE_CHARS, MAX_PROMPT_PASTES, messageTokens, overContextWindow, pastedLineCount, windowMessageTokens } from "../../shared/harness-conversation";
import { type HarnessNewsQuote, parseNewsQuote } from "../../shared/harness-news-quote";
import { api } from "../rpc";
import type { TrayRefusal } from "./composer-images";
import { type AttachmentRead, boundedReadCache, pendingSourceKey, readPending } from "./read-cache";

/** Text pasted as a chip (A2): it goes to the host as is, and the host builds the prompt from it. */
export interface TrayPaste {
	key: string;
	text: string;
	lines: number;
	/** It is quoted news, shown as what it says and never edited. */
	news?: HarnessNewsQuote;
}

let nextKey = 0;
export function trayPaste(text: string): TrayPaste {
	const news = parseNewsQuote(text);
	return { key: `paste-${++nextKey}`, text, lines: pastedLineCount(text), ...(news ? { news } : {}) };
}

/** The same chip, in its place, holding an edited text. */
export const editedPaste = (paste: TrayPaste, text: string): TrayPaste => ({ key: paste.key, text, lines: pastedLineCount(text) });

/** Whether the prompt the host would build from the box and the tray is past the message limit, counted as it counts. */
export const overMessageLimit = (typed: string, pastes: readonly { text: string }[]): boolean =>
	composedPromptLength(typed.trim(), pastes.map((paste) => paste.text)) > MAX_MESSAGE_CHARS;

/** What a draft too big for the chosen model's context would be: its estimate, the window and the model; null when it fits or the window is unknown. */
export interface WindowRefusal {
	tokens: number;
	/** The most one message may hold on this model: `MESSAGE_WINDOW_SHARE` of its window. */
	limit: number;
	window: number;
	model: string;
	/** Whether removing a pasted text is a way out. */
	pasted: boolean;
}

export function windowRefusal(typed: string, pastes: readonly { text: string }[], model: HarnessModelOption | undefined): WindowRefusal | null {
	if (!model?.contextWindow) return null;
	const chars = composedPromptLength(typed.trim(), pastes.map((paste) => paste.text));
	return overContextWindow(chars, model.contextWindow)
		? { tokens: messageTokens(chars), limit: windowMessageTokens(model.contextWindow), window: model.contextWindow, model: model.name || `${model.provider}/${model.id}`, pasted: pastes.length > 0 }
		: null;
}

/**
 * Why a chip of `text` cannot join the tray, or null when it can. The host checks again; this names the limit before
 * Send does.
 */
export function pasteRefusal(current: readonly { text: string }[], typed: string, text: string): TrayRefusal | null {
	if (current.length >= MAX_PROMPT_PASTES) return "pasteCount";
	return overMessageLimit(typed, [...current, { text }]) ? "pasteTotal" : null;
}

/** The clipboard's text as the composer gets it: one newline convention, and whether it is long enough to be a chip. */
export function chipText(clipboard: string): string | null {
	const text = clipboard.replace(/\r\n?/g, "\n");
	return isChipPaste(text) ? text : null;
}

/** Stored pastes' text, by message and place. */
export const MAX_CACHED_PASTE_CHARS = 4 * 1024 * 1024;
const pasteReads = boundedReadCache(MAX_CACHED_PASTE_CHARS);

export function messagePastedText(projectId: string, taskId: string, entryId: string, index: number): Promise<AttachmentRead> {
	return pasteReads.read(`${taskId}/${entryId}/${index}`, () => api.request.readHarnessPastedText({ projectId, taskId, entryId, index }).then((answer) => answer.text));
}

/** A pasted text on a message the session has not stored yet. */
export function pendingPastedText(projectId: string, taskId: string, source: HarnessPendingSource, index: number): Promise<AttachmentRead> {
	return readPending(pasteReads, `${taskId}/${pendingSourceKey(source)}/${index}`, () =>
		api.request.readHarnessPendingAttachment({ projectId, taskId, source, kind: "pasted", index }).then((answer) => answer.value),
	);
}

/** A stored message's pastes back into tray chips, for an edit, and the reads that came back empty. */
export async function trayPastesFromMessage(projectId: string, taskId: string, entryId: string, pasted: readonly HarnessPastedPart[]): Promise<{ pastes: TrayPaste[]; reads: AttachmentRead[] }> {
	const reads = await Promise.all(pasted.map((part) => messagePastedText(projectId, taskId, entryId, part.index)));
	return { pastes: reads.flatMap((text) => (typeof text === "string" ? [trayPaste(text)] : [])), reads };
}

/** Tests only. */
export function _resetComposerPastes(): void {
	pasteReads.clear();
}
