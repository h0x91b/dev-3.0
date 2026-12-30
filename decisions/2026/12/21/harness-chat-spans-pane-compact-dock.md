> Also on 2026-12-29 by `decisions/2026/12/29/side-panel-tabs-on-both-sides.md`: the width is kept per task and side, an old saved width is only where a task starts, and Session has no column of its own.

> Partially superseded on 2026-12-21 by `decisions/2026/12/21/adaptive-chat-timeline.md`. The transcript and composer now have wide-screen limits. Dock sizing is unchanged.

> Also on 2026-12-23 by `decisions/2026/12/23/added-chats-dock-side-panels.md`: the dock is fitted to the pane minus a pinned Explorer, and is a drawer where that leaves under 920 px.

# A dev3 conversation spans its pane; its dock starts compact

## Context

On a 2560 px monitor the conversation was an 832 px column (`HARNESS_COLUMN`, `max-w-[52rem]` centred) and the task
dock followed `max(420, 42 %, pane − 1000)`, so a first open gave the dock 1313 px and left the chat 993 px with 97 px
of empty margin on each side; with the dock hidden the margins grew to 757 px. A dragged width that a narrower window
clamped was also written back, so going back to the big monitor kept the small width (measured: 1357 → 1338 → 954).

## Decision

- `HARNESS_COLUMN` (`src/mainview/harness/column.ts`) is `w-full px-4 sm:px-6`: transcript, decision dock and composer
  share the pane's edges. Prose keeps a 48rem measure (`HARNESS_MEASURE` on message cards, `.dev3-reply-md > * > p…`
  in `TaskDiffViewer.css`, which also matches the bare div Streamdown wraps each block in while a reply
  streams); a code or table frame starts at that measure and grows to the column only when its content
  needs it (`width: fit-content`), then scrolls inside. Exception: at 100rem and wider (`reply-layout.css`) a table
  of short values hugs its content. Tool steps and subagent cards keep the column width.
- `TaskDock` for a dev3 task: `DEV3_AUTO_WIDTH` (400 px) until the user sizes it, on every monitor. A drag or arrow key
  goes up to `maxDockWidth`: min(80 %, pane − `DEV3_CHAT_MIN` 560 px). `width` holds the user's choice and
  `dev3DockWidth` fits it into the pane at render, so a narrow window never rewrites the saved key and a wide one
  restores it. The pinned Session column (dock ≥ 900 px) stays, reached by dragging. Terminal tasks keep their old rule.
- The dock's Hide and Show buttons use `PanelRightIcon`, the Active Tasks toggle (`PanelLeftIcon`) mirrored, in the
  same 20 px box with a 28 px hit area.
- While the dock is hidden, Show is a 36 px rail beside the chat at every pane width, drawer mode included. The old
  floating "Panels" pill sat on the column's top-right corner, which now holds content: QA at 2560 and 1920 caught it
  over tool-row actions and meta, subagent actions, a code block's Copy button and code lines, and at 1280 over a
  Copy button. The rail keeps the waiting badge, the "something new" dot and the full name in `aria-label`.

## Risks

- A width saved before this change was always a drag (the key was never written automatically), but a drag that began
  at the old 1313 px auto width may have been small: that user keeps a wide dock until a double-click resets it.
- The hidden dock costs the chat 36 px, and Show loses its visible "Panels" label (the tooltip and name keep it).
- On a very wide pane a tool step's meta (exit code, diff count) sits far from its name.

## Alternatives considered

- A wider centred cap (for example 72rem): still two empty margins with the dock hidden, the complaint itself.
- Full-width prose: lines of 200+ characters, past any readable measure.
- Keeping the pill and reserving a right gutter for it: the empty margin back, only narrower.
- A dock width that grows with the monitor (a share, clamped): the request was a compact start whatever the monitor.
