# Completion buttons float at the bottom of the task, in chats too

## Context

The completion ask on a task had two shapes since #2257: a 36 px bar floating at the bottom of the agent's terminal pane, and a full-width row under the task header for a task with no terminal on screen. dev3 Agent chats (#2564) came later and never hosted the floating bar, so every ask on a chat landed in the header row: about 130 px of title, note and reason that pushed the conversation down. The user asked for the floating buttons at the bottom back.

## Decision

`TaskCompletionStrip` has one look, the floating line, and three hosts:

- `overlay`: a live terminal, unchanged. A terminal behind a chat tab (`background`) no longer hosts.
- `chat` (**changed 2026-12-28**): over the end of the transcript at every width, with the spacer described below. The row this text names moved under the message box: `decisions/2026/12/24/jump-between-own-messages.md`. Until then: the row between the transcript and the decision dock already kept its height for the jump buttons, and its left side was empty. The buttons float there: they cover no text, move nothing, and stay above the NEEDS YOU cards and the composer. When the column is under 40rem or the viewport is under 768 px, they float over the end of the transcript instead, and the stream ends with a spacer of the same height so the last message stays readable.
- `fallback`: the bottom of the task's view, when neither is on screen (wake, error and preparing screens, a chat still loading) or when the inline diff covers them (`CompletionViewCoveredContext`).

A host registers before paint and the fallback stands down, so the ask is on screen once.

The note, reason and warnings open on mouse hover, or from the chevron, which is now a button. They no longer open on focus or stay open on touch: the hand-off from the dialog focuses Keep open, so opening on focus put the reason the user had just read back over the conversation. Complete is described by the panel for screen readers. A failed unsaved-work check now needs a second click everywhere, as it did in the bar.

## Risks

On a narrow chat the spacer moves a reader who is at the end by about 50 px once, as a new message would. A reader further up keeps their line. Over the diff, the buttons cover the bottom-right corner of the last lines until the user scrolls or answers.

## Alternatives considered

- A row or card in the decision dock: it takes layout height, which the user refused.
- Always floating over the transcript: it needs the spacer on every width, and the free row did without it. Chosen on 2026-12-28, when that row went.
