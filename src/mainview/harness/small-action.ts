import "../components/raised-action.css";

/**
 * A compact second-rank action that reads as a button at rest: the subagents' Details and Stop, and what their details
 * offer. On touch it is 34px to the eye and 44px to the finger, through an invisible hit area.
 */
export const SMALL_ACTION =
	"raised-action inline-flex h-7 shrink-0 select-none items-center justify-center gap-1 rounded-md border px-2 text-xs font-medium text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent aria-disabled:cursor-default aria-disabled:opacity-60 relative after:absolute after:inset-0 after:content-[''] max-sm:!min-h-[34px] max-sm:min-w-[34px] max-sm:after:-inset-[6px] [@media(pointer:coarse)]:!min-h-[34px] [@media(pointer:coarse)]:min-w-[34px] [@media(pointer:coarse)]:after:-inset-[6px]";
/** The same look on a mark inside a larger button: the button is the target, so the mark never grows for a finger. */
export const SMALL_ACTION_MARK = "raised-action grid size-6 shrink-0 place-items-center rounded-md border text-fg-2 [@media(pointer:coarse)]:!min-h-6";
