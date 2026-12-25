# Cards that wait for a click are named in the question bar while out of view

## Context

Permission cards (`answer-permission-prompts-through-the-hook`) and inline task buttons (`inline-task-message-button`)
are drawn where the agent made them. A busy chat scrolls them away within a minute, and a request leaves for its
terminal after ten.

## Decision

- **The host keeps the list.** `getWaitingCards` answers per kind from what is on disk beside the chat plus the live
  state: open requests from the registry, offers whose state is `ready`. It is not derived from the loaded transcript,
  which holds 50 rows. The bar, the Session panel and the tab's count read it through one store
  (`src/mainview/harness/waiting-cards.ts`).
- **The card is found by its id** in the session's entry index (`findCardMessages`), so an edit that took the message out
  of the chat also takes the card off the list. One the running turn has not stored yet is listed without a place.
- **On screen is measured**, per request, not per card: half of it, or 200 px of a long one.
- **One line in the existing dock.** Requests stand above the questions, unsent messages under them. The line only
  scrolls, marks and focuses the request. There is no answer on it: the command must be read in full.
- **A click names the next one.** The one just visited is on screen and drops off by itself; the line continues after it
  instead of starting over. A newly arrived one starts from the most urgent again.
- **Only an offer can be put away** (`<offer id>.away` beside the offer). Its card still sends. A request cannot: an agent
  stands still behind it, and it ends by itself.
- **A new kind** (approvals of dev3's own dialogs) is an entry in `WAITING_CARD_KINDS`, a reader on the host and its words.

## Risks

- A request answered with "Yes" in Claude's terminal is announced only when its call ends. The list reads the screen every
  five seconds while a request is open, and leaves one out whose menu was there and is gone. On the native terminal
  backend the screen cannot be read, so it stays listed until the call ends.
- An offer that stopped fitting and fits again is listed at the next turn, focus or offer event, not at once.
- The bar takes its height from the transcript as a card scrolls out of view. The composer does not move.

## Alternatives considered

- **Moving the cards into the dock**: a ten-line command does not fit a third of the pane, and the user likes the card.
- **Tabs beside the questions**: a tab that scrolls the chat instead of showing a panel breaks what a tab is.
- **Collecting ids from the loaded messages**: misses exactly the cards that are far up, and everything after a restart.
- **Hiding the line for a while on a click**: the request then has two states of "waiting" to explain.
