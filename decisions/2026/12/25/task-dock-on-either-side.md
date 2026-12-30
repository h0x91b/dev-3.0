# The task dock stands on the left or the right

Superseded in part on 2026-12-29 by `decisions/2026/12/29/side-panel-tabs-on-both-sides.md`: Session, Context and Topics move one by one, and the Move button is a menu item.

## Context

The dock (`src/mainview/task-panels/TaskDock.tsx`) was fixed to the right edge. A user who answers a coordinator's questions in it wanted it on the left, and wanted dev3 to reopen the tab they used last. Only a click on a tab was remembered, and a coordinator's chat always started on Session.

## Decision

- **One side for every task and both kinds of dock**, `dev3-task-dock-side` in localStorage, right by default. A side per task would move the panel under the user on every switch.
- **The side is CSS `order`, never a DOM move.** A moved or remounted dock reloads an artifact's iframe. The cost: with the dock on the left, Tab still reaches it after the conversation.
- **Drag the tab strip, or press the button beside Hide.** The drag picks the half of the pane the pointer is in and shows where the dock will land; the dock itself moves on release, because laying out a terminal or an iframe on every pointer move is what the resize handle already avoids. Touch has the button only.
- **Any opening the user asked for counts as their last tab** (`reveal`), not only a click on the tab. An agent's never does. A coordinator's chat with no pick yet starts on Topics.

## Alternatives considered

- **A setting in Settings only:** hard to find from the panel, and slow to try.
- **Swapping the DOM order:** right Tab order, but reloads iframes.
