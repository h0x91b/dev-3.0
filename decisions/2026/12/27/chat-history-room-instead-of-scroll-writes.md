# The dev3 chat never writes its scroll position while it moves: empty room above the rows takes every change

## Context
A reader who scrolled back through a long dev3 Agent chat saw it jump thousands of px up and down as each page of older messages came in. A view also opened with 50 stored messages, and three in four of a coordinator's replies are tool calls that fold away, so few showed words.

## Investigation
Measured in the system's own WKWebView (WebKit 26.6) with real trackpad events, momentum included: `scripts/chat-scroll/`, over a synthetic chat of 23,000 entries with a real coordinator chat's mix. Playwright's WebKit has no momentum and shows none of this.

- **WebKit scrolls on a thread of its own.** After a page came in, the view added its height to `scrollTop`. During momentum WebKit put its own position over that for two or three frames, then the write landed: 6,700-13,000 px down and back up. `scrollBy`, writing inside a scroll event or in `requestAnimationFrame` tear the same way, only less often.
- **An open discussion narrowed the text column** only while its reply was loaded, so all text wrapped anew as it came and went.

## Decision
- **Room** (`src/mainview/harness/runway.ts`, `transcript-scroll.ts`). An empty element above the rows is as tall as the messages not loaded would be. Whatever moves the reader's line (a page, dropped rows, a picture) is taken from or given to that room in the same frame, and `scrollTop` is not written. Room below the rows does the same for the other end.
- **Putting it right.** The room is an estimate. Once the view has rested for 600 ms it is corrected with the position, if it is low or a quarter off. Where momentum runs into the chat's first message it cannot wait: the scroller is made unscrollable for two frames, which ends WebKit's momentum, and the position is written then. The scrollbar's width is kept as padding meanwhile, or the text would wrap anew.
- **The scrollbar is the whole chat's.** A view that comes to rest in the room opens the history there: `getHarnessHistoryPage` takes `{ at: n }`, and says how many messages lie past each end.
- **Pages count words.** The first view has 40 messages with words, a page 12, and loading starts 9,000 px ahead. The view holds at most 100 rows, 800 messages and 4M characters.
- **The column's width** depends on the chat's open discussions, loaded or not. A picture seen before takes its room before it is read again.

## Risks
- The scrollbar's length is an estimate and moves a little when it is corrected.
- A picture seen for the first time inside the view still pushes the text below it, once.
- Not measured on an iPhone. Nothing is written during touch momentum there either, so the old wait for the scroll to rest is gone.

## Alternatives considered
- **A list turned upside down (`column-reverse`)**: nothing to write when older rows come. Still in WebKit; Chromium jumped 4,000 px when rows at the bottom gave way to a spacer.
- **A virtual list library**: they place rows by writing `scrollTop` or by estimated offsets, which is the fault itself, and search, discussions and text selection need real rows.
- **`content-visibility: auto`**: rows change height as they come into view, and pictures and charts would wait for that. Not needed: at most 100 rows are held.
- **More rows and no paging**: WebKit walks the layers of every loaded row on each scroll step. With 150 rows a page held the main thread for up to 182 ms, with 100 and less measuring for up to 115 ms.
