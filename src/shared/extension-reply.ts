/**
 * A button an extension draws in a dev3 chat answers the agent (extension API 1.5.0): the limits and results both sides
 * share. The message carries no authority of the user's: `decisions/2026/12/29/extension-buttons-answer-the-agent.md`.
 */

export const MAX_BUTTON_REPLY_CHARS = 4_000;
/** At most this many messages of one extension in one chat within `BUTTON_REPLY_WINDOW_MS`. */
export const MAX_BUTTON_REPLIES = 10;
export const BUTTON_REPLY_WINDOW_MS = 60_000;
/** The same words again within this time are the same press. */
export const SAME_PRESS_MS = 5_000;

export type ButtonReplyRefusal = "not-pressed" | "bad-text" | "too-many" | "asleep" | "foreign-code" | "closed" | "offline" | "failed";

export type ButtonReplyResult = { readonly sent: true } | { readonly sent: false; readonly reason: ButtonReplyRefusal };

/** What goes to the agent, or null when it is no text, empty or too long. */
export function buttonReplyText(text: unknown): string | null {
	const words = typeof text === "string" ? text.trim() : "";
	return words && words.length <= MAX_BUTTON_REPLY_CHARS ? words : null;
}
