# The dev3 chat stops following the bottom only for the reader, never for a position change alone

## Context
The chat stopped following a running reply although the reader had scrolled down to its end. Two causes, seen in the system's WKWebView:

- While following, the end is written; WebKit then puts its older position back for one scroll event. That looked like the reader going up.
- New text lands during the reader's way down, so they stop at the end as it was a moment ago, short of the new one by more than the 48 px that counts as near.

## Decision
In `src/mainview/harness/transcript-scroll.ts`:

- A move up is the reader's if a wheel, touch or key pointed up within 400 ms, their pointer is on the scrollbar or left it less than 400 ms ago, or the end was not written for 250 ms. Otherwise, while following, the end is written again. A released scrollbar stops counting once the view has arrived at the end.
- Reaching the end, or passing the end last settled or one the view had within 300 ms, is reaching the end. Wheel, touch and keys check it too: at the stop no scroll event comes. A scroll down over a discussion card counts only when the chat itself moves. Earlier ends are forgotten when the reader turns up or the rows move under the view.
- Scroll keys are read from the window (`isKeyInChat`): after a click on plain chat text the focus is not in the transcript. A key counts from the transcript or, if the last press of the pointer was in the transcript and no modal is open, from the page itself.
- Selected text in the transcript and every discussion card the reader started or opened hold the view, each card on its own and only while it is open, however it was closed. It follows again once nothing holds it, if it followed before or the reader got to the end meanwhile and did not scroll up since. Scrolling to the end drops the discussion holds; "Latest" drops every hold. A card already open when the chat loads does not hold.
- Keyboard focus on a control outside the view counts only through the scroll the browser makes to it: upwards it is a jump, downwards it ends one and follows again at the end. A focus that moves nothing (`preventScroll`) changes nothing.
- A replaced element (a streamed reply's stored copy) takes the selection with it and WebKit sends no `selectionchange`, so settling that finds the held selection empty waits 50 ms for the event and, if none came, drops the hold without moving the view.
- A jump lasts until the reader scrolls or presses "Latest": neither a position near the end nor content that fits brings the bottom back. An upward scroll dev3 makes outside the hook announces itself (`leaveBottom`), or it would be taken for WebKit's and undone.

## Risks
- While a reply streams, a move up from a source that sends none of those inputs (a middle-button autoscroll) is undone.
- A scrollbar press whose release the page never hears counts until the next wheel, touch, scroll key or press inside the transcript.
- New code that scrolls the transcript upward must call `leaveBottom` or go through `centre`.
