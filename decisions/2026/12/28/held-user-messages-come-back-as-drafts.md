# A user's held message comes back as a draft

## Context

Text for a terminal agent waits in `agent-message-hold.ts` while the pane is busy or shows a prompt, and the click surface already says it was taken. The hold was in memory only: a crash, a restart or a dead pane lost a review comment, a sent draft or a "Send later" message. The loss was accepted on 2026-08-23, when a hold lasted a minute; since 2026-11-21 it can last as long as a permission menu stays open.

## Decision

`held-copies.ts` keeps a file per message with `origin: "user"` in `~/.dev3.0/held-messages/`, written when this process takes it into a hold and removed once it was typed and submitted. The hold tells what became of each message through `HeldMessageFate` (`held`, `landed`, `lost`). A lost message, or at boot a copy whose dev3 is gone, is added to the task's message draft, marked `notSent`; the card says "Not sent". A draft armed to send itself is disarmed.

It is never sent again by itself. The prompt ledger is in memory, so after a restart dev3 does not know that a tmux pane still shows a permission menu, and the Enter would approve it. A crash between the Enter and the delete shows words that did arrive: the user decides.

## Risks

- An agent's own `dev3 message` is still lost with the app. Its text is in the project's message log.
- A native pane owned by another dev3 process holds the text there, with no copy.
- A copy whose dead owner's pid was reused waits for a later start.

## Alternatives considered

Holding it again at boot (rejected: types into a menu dev3 forgot); a hidden item in `scheduledMessages` (rejected: an older version would send it by its clock); recovery from the message log (rejected: a typed delivery leaves no receipt there, so sent and lost look the same).
