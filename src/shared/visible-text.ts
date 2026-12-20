/** Controls, bidi overrides, zero-width and other invisible code points: shown as `⟨U+XXXX⟩`, never rendered. */
const INVISIBLE = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u202A-\u202E\u2028\u2029\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF9-\uFFFB\u{E0000}-\u{E0FFF}]/gu;
/** Only what reorders text: marks, embeddings, overrides and isolates. */
const BIDI = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
const WIDE_GAP = /[ \t\u00A0\u2000-\u200A\u202F\u205F\u3000]{40,}/g;
const BLANK_RUN = /\n(?:[ \t]*\n){2,}/g;

const escapeCodePoint = (char: string) => `⟨U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟩`;

/**
 * The arguments as the card may show them: nothing that runs is hidden from the reader (review 2577 D1). Invisible
 * code points become visible escapes (a bidi override would reorder what is read), and blank lines or wide gaps
 * that could push a tail out of view become one marker naming their size.
 */
export function visibleApprovalText(text: string): string {
	return text
		.replace(INVISIBLE, escapeCodePoint)
		.replace(BLANK_RUN, (run) => `\n⟨${run.split("\n").length - 2} blank lines⟩\n`)
		.replace(WIDE_GAP, (gap) => `⟨${gap.length} spaces⟩`);
}

/**
 * Output and diffs as a reader sees them: every bidi control shown as its escape, so a name with U+202E never
 * reads reversed; layout (blank lines, carriage returns, wide gaps) left as the tool printed it.
 */
export function visibleBidi(text: string): string {
	return text.replace(BIDI, escapeCodePoint);
}
