# One quiet line where a Claude or Meta subscription sign-in starts

## Context

A separate step stood before these sign-ins: what the company does not allow, safer ways, and three buttons (`2026/12/27/a-notice-before-the-claude-sign-in.md`). The user met it on his first walk and rejected it: far too frightening for a choice that is his to make.

## Decision

- Choosing the subscription starts the sign-in, as for every other company. One muted line with a link to the terms stands in the dialog while the sign-in runs, before the browser part is done.
- The line says what the terms say and nothing else. It gives no guess about what the company may do, and no promise that nothing will happen.
- An API key stays an equal entry in the same list. Nothing recommends it.
- All ways in use the same dialog, so the line is the same on the first screen, in Settings, in the launch dialog and in a chat.

## Risks

- A line is easier to miss than a step. The user accepted that.

## Alternatives considered

- **Keep the step in softer words:** still one more decision, before the user has seen anything work.
- **Say nothing:** the user would learn the terms from the company, not from dev3.
