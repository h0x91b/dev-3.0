/**
 * Shift+select in a terminal quotes the selection into the agent's prompt as Markdown.
 * See `decisions/2026/12/16/shift-select-quotes-into-agent-prompt.md`.
 */

export type SelectionQuoteFailure = "empty" | "native-backend" | "no-agent-pane" | "pane-busy" | "failed";
export type SelectionQuoteResult = { delivered: true; paneId: string } | { delivered: false; reason: SelectionQuoteFailure };

/** A quote longer than this is cut, so one gesture cannot flood a prompt with a whole log. */
export const SELECTION_QUOTE_MAX_LINES = 200;

/**
 * The selection as Markdown quote pastes, one per line, each ending in a newline so the
 * cursor lands on a fresh line under the quote. One paste per line because Claude Code
 * folds a paste with three or more newlines into an unreadable "[Pasted text #1]".
 * Common indentation is removed; empty lines become a bare ">". Empty for blank text.
 */
export function selectionQuoteLines(text: string): string[] {
	const lines = text.replace(/\r\n?/g, "\n").split("\n").map((line) => line.replace(/\s+$/, ""));
	while (lines.length > 0 && lines[0] === "") lines.shift();
	while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
	if (lines.length === 0) return [];
	const indents = lines.filter((line) => line !== "").map((line) => /^[ \t]*/.exec(line)?.[0].length ?? 0);
	const indent = Math.min(...indents);
	return lines
		.slice(0, SELECTION_QUOTE_MAX_LINES)
		.map((line) => (line === "" ? ">\n" : `> ${line.slice(indent)}\n`));
}

/** How long after the mouse is released the selection's copy may still arrive. */
export const SELECTION_QUOTE_WINDOW_MS = 1_500;

/**
 * Remembers whether the gesture now in progress started with Shift held. The copy it
 * produces arrives later and asynchronously (tmux copies, then reports it over OSC 52),
 * so the release opens a short window in which that copy is claimed as a quote.
 */
export interface SelectionQuoteGesture {
	/** A mouse button went down; `shift` is whether Shift was held at that moment. */
	press(shift: boolean): void;
	/** The button came up at `now` (ms). */
	release(now: number): void;
	/** True once for a copy that belongs to a Shift gesture; consumes it. */
	claim(now: number): boolean;
}

export function createSelectionQuoteGesture(windowMs = SELECTION_QUOTE_WINDOW_MS): SelectionQuoteGesture {
	let armed = false;
	let deadline = 0;
	return {
		press(shift) {
			armed = shift;
			deadline = shift ? Number.POSITIVE_INFINITY : 0;
		},
		release(now) {
			if (armed) deadline = now + windowMs;
		},
		claim(now) {
			if (!armed || now > deadline) {
				armed = false;
				return false;
			}
			armed = false;
			return true;
		},
	};
}
