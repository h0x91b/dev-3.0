# Completion hand-off: the bar takes focus once, and completing returns to the previous task

## Context

#2605 made the task title in the "Agent requests completion" and "Branch merged" dialogs open the task without answering: the ask moves to the task's completion bar. A persona review of that flow found three gaps. The modal closed and focus landed wherever the route put it, so a keyboard user reached the bar only by tabbing through the terminal and header, and a screen reader read the title as plain text. The title looked like a heading: every dialog card is accent blue, so colour alone did not say "link", and the underline showed only on hover. After the jump the eye had to find a 36 px bar in the pane's corner. And completing from the bar left the user on the empty "Select a task to see its terminal" pane, although they had come from another task.

## Decision

- **One hand-off in memory.** `startCompletionHandOff(taskId, from)` in `completion-offers.ts` records the task opened from the dialog, the task route the user left (`from`, or null when they were not on a task, or on the same task), and a focus deadline. App's `openTaskFromCompletionAsk` calls it before it navigates. There is one entry: the next hand-off replaces it, and App drops it as soon as the route no longer shows that task (`forgetCompletionHandOffUnlessOn`).
- **Focus only on that hand-off.** The bar takes focus when `completionHandOffWantsFocus` holds: the hand-off names its task and is at most `HAND_OFF_FOCUS_MS` (2 s) old. It focuses Keep open, the answer that changes nothing, through `focusAfterDialogCloses`: it waits while any `aria-modal` dialog is open, focuses the button, and for 1.5 s takes focus back whenever it lands on the page body or a terminal. Two things take it there: the closing dialog's focus trap restores focus to its trigger, and ghostty-web focuses its own element inside `term.open()` and once more right after, at a time that depends on whether the task view was already mounted (live QA: from the dashboard the terminal won 33 ms after the bar). Any user click or key ends the claim at once, and so does the end of the window; `completionHandOffFocused` then stops later mounts from claiming again. A bar that unmounts mid-claim (the inline row giving way to the overlay) leaves it to the next mount. `TerminalView` also skips its own focus after the first fit while `isCompletionHandOffTarget` holds, so that path never competes. An offer that simply arrives has no hand-off and still never takes focus.
- **Complete keeps focus while it re-checks.** The button was `disabled` during the unsaved-work check, which dropped keyboard focus to the page, so after a warning "Complete anyway" took a tab back from the top. It now uses `aria-disabled`; `complete()` already ignores clicks while the check runs.
- **One ring.** The same condition gives the bar a 1 s accent outline (`dev3-handoff-ring`, `motion-safe:` only), removed on `animationend`.
- **The title reads as a link.** It is underlined at rest in a faded tone colour, full accent on hover, and its accessible name is `confirmDialog.openTaskLabel` ("Open task: {title}").
- **Back to the task the user left.** The agent and merge completion paths ask `routeAfterCompletedHere`: only when the user is viewing the completed task (the `routeAfterTaskClosed` gate), `takeCompletionReturnRoute` returns `from` if its task is in the task snapshots with an active status and not tearing down. Otherwise the configured home applies, as before. `openUnresolvedComments` is dropped from the stored route, because that arrival request already ran.

## Risks

The claim retakes focus only from the page body or a terminal, never from a control the user picked, and ends on their first click or key. The return target is checked against the client's task snapshots, so a task that finished on another client a moment ago may still read as open; navigating to it then shows the same state any stale link shows.

## Alternatives considered

- Focusing Complete: Enter on the focused button would then complete the task, a destructive default the dialog itself never has.
- Browser history `back()`: the user may have moved within the task (diff, panes) and history holds those steps too.
- Returning to any previous route, the board included: the dead end reported was leaving one task for another, so the change stays with task origins and leaves every other case on the configured home.
