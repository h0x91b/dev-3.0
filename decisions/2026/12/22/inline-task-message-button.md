# An inline task button sends the user's word; the agent only proposes it

Superseded in part on 2026-12-22 by `decisions/2026/12/22/send-to-claude-terminal-through-a-mod.md`: a connected Claude Code terminal now gets the message in one click, and the copy fallback for other terminals never opens the task.

Superseded in part again on 2026-12-22 by `decisions/2026/12/22/type-offers-into-unconnected-terminals.md`: "A terminal gets no key from dev3" and the rejection of typing no longer hold for the user's own click.

Superseded in part on 2026-12-27 by `decisions/2026/12/27/held-click-goes-after-the-restart.md`: "It is never queued" and "a claim a dead process left never sends again" no longer hold for a click made while dev3 waits to restart.

## Context

A dev3 Agent coordinator that needed the user's permission in another task could only say "go to that task and type yes". `dev3 message` cannot carry it: it arrives as another agent's message, and must.

## Decision

- **The tool stores, the click sends.** `offer_task_message` (`src/bun/harness/offer-tool.ts`) asks the host over the worker bridge. The host (`src/bun/message-offers/service.ts`) checks the text and the recipient and writes an immutable offer beside the source conversation. The tool result carries only its id. `OfferCard` renders the host's view, never the call's arguments, and the click (`sendMessageOffer`) names only the id, so there is no way to pass other text or another recipient. The method does not exist on the CLI socket. Subagents and foreign code do not get the tool; extensions cannot draw its card.
- **What is shown is what goes.** Text with invisible or bidi characters, long blank gaps, a leading `/`, `!` or `#`, or more than the card holds is refused, not cleaned up.
- **Bound to the recipient as it was.** For a chat: conversation, newest input, waiting questions, parked approval (`offer-context.ts`), so streaming and counters never matter. For a terminal: the task's agent, its status and since when. Any change, another main agent, or 24 hours ends the offer for good; there is no "send anyway". A chat re-checks under the turn's lock (`SendOptions.check`).
- **A terminal gets no key from dev3.** Its card copies the text and opens the task (`copyAndOpen` in `OfferCard`); the user sees the screen, pastes and sends. A refused clipboard keeps the user in the chat with the text selectable. `sendOffer` never claims or sends such an offer, and nothing calls it sent.
- **The user's own route.** A chat gets the composer's Enter (steer or new turn), or its question card's answer, only when the offer names that question's id. It is never queued.
- **At most once.** A click takes `<id>.<n>.claim` with an exclusive create before anything is sent. A double click, a second window and a reload find it. A new attempt exists only after a result that proves nothing was sent; a claim a dead process left reads as "unknown" and never sends again.

## Risks

- An agent that runs as the user can write any file the user can, these included. The button stops forged clicks through dev3's own interfaces, not a hostile process on the machine.
- A lost result costs a message that has to be typed by hand, by design.
- The clipboard copy replaces what the user had there, and dev3 cannot tell whether they pasted it.
- The status binding ends a terminal card when its agent merely finishes a turn. Its text stays readable.

## Alternatives considered

- **A `dev3` fence or HTML button in the reply:** quoted text could make one, and the text would be the model's at click time.
- **`dev3 message` with a user flag:** any agent could forge the user.
- **Prefill the target's composer:** still leaves the chat, and overwrites a draft there.
- **Typing into a terminal proven idle:** built and removed. A check and a keystroke are two steps: a menu that opens in between, or one whose hook is late, takes the text and its Enter as the user's approval, and a draft typed in a detached terminal is invisible. A longer delay only narrows it.
- **Delivery through the agent's own process:** pi's extension API takes a user message past an open dialog and a draft (tried on its library), so pi and omp can get one-click later. A Claude mod's prompt is marked as the plugin's, and Codex would have to be launched through its app server.
