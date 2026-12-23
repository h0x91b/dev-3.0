import "../components/raised-action.css";

const RAISED = "raised-action inline-flex min-h-9 items-center justify-center rounded-lg border px-3 py-1.5 text-sm text-fg disabled:opacity-50 max-sm:min-h-[44px]";

/** Every action of the subagent role views, outside the kit too: Save is the main one, the rest rank second. */
export const ROLE_BUTTON = RAISED;
export const ROLE_BUTTON_PRIMARY = `${RAISED} raised-action-primary font-semibold`;
