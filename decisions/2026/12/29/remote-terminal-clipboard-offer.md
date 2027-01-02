# Scope remote clipboard offers to the terminal task

## Context

The host sends OSC 52 clipboard messages to all connected browsers without identifying which viewer initiated the copy. An automatic clipboard write may fail in a passive viewer. A blocking sheet needs a stronger signal than a task ID, since another device can have the same task open.

## Decision

The visible terminal task owns one offer above its panes (`TerminalCopySheet.tsx`). A failed write can open the sheet only in a focused remote page that saw terminal input or a pointer press in that task within 30 seconds: in the terminal, the composer or the phone's key bar. This covers the delay between sending a copy command and receiving the payload without prompting a passive viewer. The gesture is local evidence of interaction, since the host message has no initiating viewer ID. Desktop tasks use the clipboard write from the host.

An open sheet keeps the payload it showed. Dismissing it remembers that payload until the next input in the task, so repeated output cannot immediately reopen it, but a deliberate second copy can. The preview reports the full length and line count and discloses when Copy will include unseen text.

## Risks

- A copy that arrives more than 30 seconds after the last input, such as one an agent makes by itself, is still refused without a sheet.
- The project terminal has no sheet.

## Alternatives considered

A sheet in every pane: rejected, a split task would open several for one copy. Offering in every browser that has the task open: rejected, it would block people who copied nothing.
