/** Up to here a cell holds a value (a name, a number, a status), not prose, and a word is one that people read whole. */
const SHORT_CELL_CHARS = 24;
const LONG_WORD = new RegExp(`\\S{${SHORT_CELL_CHARS + 1}}`);

export const isShortCell = (text: string): boolean => text.trim().length <= SHORT_CELL_CHARS;

/** What a reply's table styles need to know of a cell's text: a short value stays on one line, an overlong word may break. */
export function cellTextAttrs(text: string): { "data-short"?: true; "data-long-word"?: true } {
	if (isShortCell(text)) return { "data-short": true };
	return LONG_WORD.test(text) ? { "data-long-word": true } : {};
}
