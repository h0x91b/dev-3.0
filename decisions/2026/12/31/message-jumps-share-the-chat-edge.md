Superseded on 2026-12-31 by `decisions/2026/12/31/command-line-above-the-composer.md`: jump placement stays, but the upper row no longer budgets space for commands.

# Message jumps share the chat edge

## Context
Under the message box, the user could not find the arrows or tell what they navigated. The decision dock now has a visible edge and can share its row with the running command.

## Decision
`DecisionDock` keeps My messages at the right in every nonempty chat, even without decisions. Latest reserves its place to keep the arrows still. `ChatStack` drops the news preview, then folds the coordinator names before splitting off the command at its 20rem minimum. The tooltip reads only marked words at the same loaded destination as a click.

## Risks
A phone may need a second line for the question tabs. With no other controls to share, an ordinary chat moves a line rather than saving one; keep its spacing tight and the edge visible.

## Alternatives considered
A whole-history counter would need an ordinal across paged history, not just the displayed messages. The user chose the label instead. Floating over the transcript still hides text.
