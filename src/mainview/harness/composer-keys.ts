import { splitDev3Envelopes } from "../../shared/dev3-chat-envelopes";
import { isPastedPart, type HarnessMessageImage, type HarnessPastedPart, type HarnessTranscriptMessage, type HarnessUserPart } from "../../shared/harness-conversation";
import { hasEscapeClaims } from "../escape-claims";

/** One of the user's own earlier prompts in this chat, as ↑ recalls it: an editable copy, never the message itself. */
export interface HistoryPrompt {
	id: string;
	text: string;
	images?: HarnessMessageImage[];
	pastes?: HarnessPastedPart[];
}

/** What the user typed, with every dev3 envelope (board, PR status, agent or artifact message) taken out. */
function ownText(text: string): string {
	return splitDev3Envelopes(text)
		.flatMap((segment) => (segment.kind === "text" && segment.text.trim() ? [segment.text.trim()] : []))
		.join("\n\n");
}

const typedText = (text: string, parts?: readonly HarnessUserPart[]) => (parts ? parts.flatMap((part) => (part.kind === "text" ? [ownText(part.text)] : [])).filter(Boolean).join("\n\n") : ownText(text));

/** The running turn as the view saw it start: its prompt and steers are not stored yet. */
export interface LivePrompts {
	runId: string;
	prompt: string;
	parts?: HarnessUserPart[];
	compact?: boolean;
	steers?: readonly { id: string; prompt: string; parts?: HarnessUserPart[] }[];
}

/**
 * The user's own prompts, newest first. Agent messages, dev3 envelopes and answers to the agent's question are not
 * prompts; a turn that carried only those is skipped. The running turn's words come first, as text only: their
 * attachments can be read once the turn has stored them.
 */
export function promptHistory(messages: readonly HarnessTranscriptMessage[], live: LivePrompts | null = null): HistoryPrompt[] {
	const prompts: HistoryPrompt[] = [];
	if (live && !live.compact) {
		for (const steer of [...(live.steers ?? [])].reverse()) {
			const text = typedText(steer.prompt, steer.parts);
			if (text && prompts[prompts.length - 1]?.text !== text) prompts.push({ id: `live:${live.runId}:${steer.id}`, text });
		}
		const text = typedText(live.prompt, live.parts);
		if (text && prompts[prompts.length - 1]?.text !== text) prompts.push({ id: `live:${live.runId}`, text });
	}
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index];
		if (message.role !== "user" || message.question?.kind === "answer") continue;
		const parts = message.parts;
		const text = typedText(message.text, parts);
		const pastes = parts?.filter(isPastedPart) ?? [];
		const images = message.images ?? [];
		if (!text && pastes.length === 0 && images.length === 0) continue;
		// A running turn's prompt is stored before it ends; the same words twice in a row recall once, as in a shell.
		const newer = prompts[prompts.length - 1];
		if (newer && newer.text === text && !newer.images && !newer.pastes && !images.length && !pastes.length) continue;
		prompts.push({ id: message.id, text, ...(images.length ? { images } : {}), ...(pastes.length ? { pastes } : {}) });
	}
	return prompts;
}

/** ↑ leaves the text for the history only from its first line, with nothing selected. */
export function caretOnFirstLine(value: string, start: number, end: number): boolean {
	return start === end && !value.slice(0, start).includes("\n");
}

/** ↓ goes back toward the present only from the last line, with nothing selected. */
export function caretOnLastLine(value: string, start: number, end: number): boolean {
	return start === end && !value.slice(end).includes("\n");
}

const TEXT_ENTRY = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]';

/**
 * Whether a keydown is the plain Escape that stops this chat's running turn, or makes it take a pending steer now. Whatever owns Escape first keeps it: an
 * open overlay, a handler that already took it (suggestions, an edit, a queue row, the question card), another
 * field in the chat, a terminal, an IME. Only the chat's own message box counts as a field that lets it through.
 */
export function isStopEscape(e: KeyboardEvent, composer: HTMLElement | null): boolean {
	// WebKit ends the composition before this keydown, so only its keyCode still says the IME took it.
	if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.repeat) return false;
	if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return false;
	if (hasEscapeClaims()) return false;
	const target = e.target instanceof Element ? e.target : null;
	if (target?.closest('[data-terminal="true"]')) return false;
	return !(target && target !== composer && target.closest(TEXT_ENTRY));
}
