# The user's Send wakes a hibernated dev3 chat, and one host call does both

## Context

A hibernated dev3 task disabled its composer behind one small line. Hibernation stays a deliberate pause, so opening, typing, agent messages, reminders and CI must keep waking nothing, but the user's own Send is as explicit as the Wake button.

## Investigation

Two calls from the view, wake then send, lose messages: the wake drains the inbox (`liftHarnessHoldOnWake`), that queue takes the turn, and the send is then refused as busy. For a terminal agent's task, `getPtyUrl` restores nothing once a dev3 chat is primary, but offers or launches the agent when the terminal leads.

## Decision

- **`sendHarnessMessage({ wake: true })`**, set only by the composer of a sleeping task. Without it every host path refuses or holds as before (`src/bun/rpc-handlers/harness-conversation.ts`).
- **Refuse before waking.** `wakeForSend` checks the text, account, dev3 version and worktree first, so a refusal leaves the task asleep and the draft in place.
- **The user's message leads.** While it is on its way the wake skips that chat's drain (`wakingSends`). What waited joins the turn or follows it; if the send then fails, the queue goes as a plain wake would send it.
- **One at a time per task** (`inWakeOrder`). A turn that began first, from another window or a manual wake, takes the message as a steer or queues it.
- **Terminal tasks only while a dev3 chat is primary**, re-read at the moment of sending. Its chat shows asleep, the Terminal tab keeps its own wake screen, and the terminal is not mounted behind the chat. A terminal-led task keeps only that wake screen.

## Risks

- A message past the model's context window is known only once the worker lists models, so that refusal leaves the task awake with the draft kept.
- A question or approval answered while asleep is still refused: only a message wakes.

## Alternatives considered

- **Wake, then send, from the view:** the race above.
- **Queue the message, then wake:** the queue sends in batches, holds after a Stop and waits behind an approval, so the message might not go, or not alone.
- **Wake on focus or typing:** undoes a deliberate pause by accident.
