# The user's click is typed, because only typed text counts as his word

## Context

The inline task button mostly carries permissions ("yes, push it"). It reached a connected Claude through dev3's mod. In auto mode Claude's safety check then still refused the action.

## Investigation

Auto mode's check runs on Anthropic's server, inside the model request. Claude Code sends a `safeguards` field with it, whose `text_provenance` names the author of each text. Recorded on Claude 2.1.352 against a fake API:

| How the text arrives | Author |
|---|---|
| typed or pasted into the terminal, idle or during a tool call, one line, 40 lines or 2,000 characters | `typed` |
| the mod's `prompt.submit({ asUser: true })` | none |
| the mod's `tool.call` hook context | none |
| another agent's message through the mod, idle | `other` |

One live session confirmed it: an action was refused without permission, refused again after the click came through the mod during a turn, and allowed when the same words came as an ordinary prompt.

Claude's prompt-submit hook fires at the Enter. A working Claude reads the text only after its current tool call, about four seconds later in the probe, so the hook proves "sent", never "read".

## Decision

- **The user's click is typed** into the task's terminal (`toTerminal` in `src/bun/message-offers/service.ts`), also when the session has dev3's mod. The user decided on 2026-12-24 that a click on the full shown text counts as his own words, even when an agent proposed them.
- **Agents' messages stay on the mod** and never get the `typed` label.
- **It waits for a free input**: a draft, an open prompt, a scrolled-back pane, dev3's own typing, or a key pressed there in the last minute. The card says what it waits for. dev3 looks every two seconds and gives up after ten minutes with another try. Only a look that provably typed nothing is repeated.
- **A waiting click survives the end of the agent's turn**, but not another conversation, agent or a closed task.
- **The card never says "read"** for typed text: "Sent. The agent reads it at its next step", or that the agent began a turn with it.
- **Windows keeps the mod**: dev3 cannot prove there that an agent, not a shell, reads the pane. Auto mode may refuse an action such a click allows.

## Risks

- A check and a key are two steps (`type-offers-into-unconnected-terminals`): a menu or draft that opens in between can still take the text.
- Text typed during a tool call has the `typed` label, but only a typed prompt between turns was tried live.
- The wait is in memory. After a dev3 restart the card says it cannot tell whether the message went, although nothing was typed.
- An agent writes the text and the user's click gives it his authority. The card shows all of it, and hidden characters are refused.

## Alternatives considered

- **Keep the mod and warn on the card.** Honest, but the user still has to go to that terminal and type.
- **The mod's `asUser`.** No author label either, so nothing gained.
- **Fail on a draft, as before.** The user would have to come back and click again.
