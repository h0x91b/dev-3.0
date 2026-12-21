/**
 * The conversation's one column: the transcript, the decision dock and the composer share both edges. It spans the
 * chat pane; prose keeps a readable measure of its own (`HARNESS_MEASURE`, `.dev3-reply-md` in TaskDiffViewer.css),
 * so only code, tables and tool output use the room a wide pane gives.
 */
export const HARNESS_COLUMN = "w-full px-4 sm:px-6";

/** The longest line prose gets, about 100 characters of 14 px text. Mirrored as 48rem in TaskDiffViewer.css. */
export const HARNESS_MEASURE = "max-w-[48rem]";
