# Chat timeline: one icon rail

## Context

The adaptive timeline put a stage label, a dot and a rule left of a gutter that held the time and the speaker's avatar, and a folded topic drew a second rule inside that gutter. On a wide pane this took about 15rem before the first character, and an answer showed a dot and an avatar for the same speaker.

## Decision

`StreamRow` (`src/mainview/harness/StreamRow.tsx`) has a time column and one rail column. Each row shows at most one mark on the rail, chosen by `rowMark`: you, coordinator, another agent or dev3 by sender, and the agent's rows by step (actions or answer). A mark is a focusable `role="img"` with the localized name as its accessible name, shown in a `Tooltip` on hover and keyboard focus, with the full date and time as detail. `timeline.css` draws the rail at the rail column's centre, breaks it around marks, and dashes it through a folded topic instead of `TopicFold` drawing its own rule. Code and metrics blocks get no marker: they belong to the answer above them. Chat times use `hourCycle: "h23"` in every locale, so English shows 00:05 and 12:05; the full tooltip time keeps its seconds.

## Risks

Each mark is a tab stop, so a long conversation has more of them. The rail position is duplicated in the CSS (`--rail-x`) and the grid classes; a change to the columns needs both.

## Alternatives considered

Keeping the speaker avatar and recolouring the dot still drew two marks per row. Plain `title` tooltips do not appear on keyboard focus. Following the locale's own hour cycle kept AM/PM in English, which the user asked to remove from chat times only, not app-wide.
