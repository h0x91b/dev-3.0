# The chat's text menu shows where the answer will come

> Superseded in part by `decisions/2027/01/02/news-quote-is-a-paste.md`: the message box holds more than text by now, and quoted news stands in it. The text menu is unchanged.

## Context

Text selected in a dev3 Agent reply can be discussed beside it or commented on in the chat. People did not know that the first exists, and the user himself mixed the two up: two similar rows, with no word on where the answer appears or that the agent remembers a discussion in the chat as well.

## Investigation

- The header of a discussion's card carried the icon of `Comment in chat`, which also marks every answer of the agent.
- A discussion and a comment do go into one context. The limits: words not delivered yet, a summary after a compaction, a removed thread, an edit of an earlier message, and other chats of the task. "The agent remembers" is true for all a person meets in daily use.

## Decision

- **Two tiles with a tiny picture** (`src/mainview/harness/ChatTextMenu.tsx`): `Discuss here` first, `Write in chat` second, each with where its answer comes, and one line under both: the agent remembers both. The user chose this from four mock-ups.
- **Height is the budget.** Copy and Copy as Markdown share one row, so the menu grows little. In a menu too narrow for two tiles they stack, with the picture at the side. It is always whole inside the transcript, and scrolls only where the transcript itself is lower than the menu.
- **It is measured in the corner of the transcript, then placed.** Laid out first at the selection's end it stuck out for an instant, and WKWebView kept both scrollbars for good in a chat that fits its pane. Chromium does not. No test holds this: `scripts/chat-scroll/browsers.ts` drives the real web view.
- **A discussion has its own icon** (`text-discuss`) in the tile, the card's header, the folded thread and its line in the chat. The folded marker shows it with the number of messages beside it: people read that at a glance.
- **`The agent remembers this in the chat too`** stands under the answer in the first three threads that get one, counted in the browser's storage (`claimMemoryNote`). An old, read thread does not use one up.

## Risks

- The count is per browser: a second device shows the line three times again.
- Copy as Markdown reads `As Markdown` on screen. Its accessible name is still whole.

## Alternatives considered

- **One `Comment` item, with the choice made when sending:** everybody would meet the inline card, but collecting comments for the chat takes the second button. Recommended, not chosen by the user.
- **A button at each paragraph on hover:** reaches people who never select text, but something moves under the pointer while they read, and touch has no hover.
- **Quotes inside the message box:** good for answering many points, but the box would have to hold more than text (drafts, queue, edits).
