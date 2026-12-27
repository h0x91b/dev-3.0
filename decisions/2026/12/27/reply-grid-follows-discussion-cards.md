# The wide reply grid has one column while discussion cards stand beside the text

## Context
In a wide chat (100rem and up) inline UI blocks of a reply lay over each other: a heading over the last lines of two cards, a table over the heading and table before it. It stayed after a resize.

## Investigation
It takes three things: WebKit, a wide pane, and an open discussion anywhere in the chat.

- `reply-layout.css` made a reply a grid of `48rem 1fr minmax(24rem, 38%)` by the width of the pane. An open discussion pads the stream, so the reply keeps 48rem while its tracks need 72rem. Chromium drew blocks 72rem wide, under the discussion cards. WebKit drew them 48rem wide but gave their rows the height they have at 72rem.
- Since `chat-history-room-instead-of-scroll-writes` an open discussion takes its room even when its reply is not loaded, so the whole chat shows this, not one part of it.
- A container query on the stream did not fix it: after the discussion layer changes the padding from script, WebKit keeps the answers for the old width (71 blocks too wide in one chat, 0 in Chromium).

Measured in the system's web view (26.6) as the bottom of each block against the top of the next, in one synthetic chat through opening, resizes and a streamed reply: 48 of 71 states had overlaps, up to 111 px, and 0 of 71 after. Random replies at random widths: 0 of 2,018 after.

## Decision
The discussion layer, which takes the room, sets `data-cards-beside` on the stream. With it a reply has one track and nothing goes side by side. Row spacing stays that of the wide layout.

## Risks
- No test holds this: jsdom has no layout. `scripts/chat-scroll/webview.swift` is the way to measure it.
- Anything else that narrows the column in a wide pane must set the attribute too.

## Alternatives considered
- **`align-self: stretch` on blocks**: no overlaps, but WebKit then draws blocks under the discussion cards as well.
- **No query container on the blocks**: overlaps stay.
- **Tracks that shrink below 24rem**: pairs would squeeze into columns too narrow to read.
