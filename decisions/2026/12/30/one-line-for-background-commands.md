Superseded on 2026-12-31 by `decisions/2026/12/31/command-line-above-the-composer.md`: the shared-row extension is reversed; grouping and failure priority stay.

# Background commands of a chat are one line

> Extended the same day by [commands-share-the-buttons-row](commands-share-the-buttons-row.md): the shared row named below as not built is built.

## Context
Above the message box of a dev3 Agent chat stand the question row, "While you were away" and "Decided for you", extension faults, subagents and background commands. Two commands and the two buttons took 178 px of a 900 px window, and 231 px of a phone. The user: this place is very valuable, one cannot simply take it.

## Decision
- **One rhythm:** every row brings 6 px above itself and nothing below, the message box too. The question row's card area is out of the flow while it is empty: its flex gap was half of the space below the buttons.
- **Several commands are one closed line**; a lone one keeps its Output and Stop. Open or closed is kept per chat in `localStorage`, like other opened things of a chat.
- **The line names what needs a look:** a command that failed, else one that may be stuck, else the newest. *May be stuck* is what dev3 already decides when it lets go of a card (30 minutes silent, or two hours): `command-service` by dev3. No second rule.
- **Failed ones come from the ledger** (`failedBeside`): ended badly beside one that still runs, and since the user last wrote. Without it the count would only drop by one. The mark goes once the list was opened, the row once the user writes.
- **When nothing runs any more the strip goes**, a failure included, as before: its result is in the conversation and wakes the agent.
- **Stop all** of the commands is in their list, and that of the subagents in theirs: one button for both would now stop what a closed line hides.

## Risks
- A failure the agent expected (a red test it is fixing) is named too, until the list is opened or the user writes.

## Alternatives considered
- **One row for the closed line and the two buttons** while no question is open: shown to the user as a picture, not built.
- **A line kept for a failure alone:** takes the height back for what the conversation already shows.
