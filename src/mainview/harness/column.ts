/**
 * The conversation's one column: the transcript, the decision dock and the composer share both edges. It spans the
 * chat pane; prose keeps a readable measure of its own (`HARNESS_MEASURE`, `.dev3-reply-md` in TaskDiffViewer.css),
 * so only code, tables and tool output use the room a wide pane gives.
 */
export const HARNESS_COLUMN = "w-full px-4 sm:px-6";

/**
 * The longest line prose gets, about 85 characters of the 15 px monospace prose (`text-chat`).
 * Mirrored as 48rem in TaskDiffViewer.css.
 */
export const HARNESS_MEASURE = "max-w-[48rem]";

/**
 * A tool step, subagent card or the turn's status line: as wide as the prose, wider only for a line it SHOWS that
 * needs it (a long command, open output), never past the column. A folded row is display:none, so it adds nothing;
 * a line that changes as it runs opts out with `HARNESS_NO_FIT`, or the frame would jump with every output line.
 */
export const HARNESS_FIT = "w-fit min-w-[min(100%,48rem)] max-w-full";
export const HARNESS_NO_FIT = "[contain:inline-size]";
