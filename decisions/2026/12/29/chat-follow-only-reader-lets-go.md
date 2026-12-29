# The dev3 chat stops following the bottom only for the reader, never for a position change alone

## Context
The chat stopped following a running reply although the reader had scrolled down to its end. Two causes, seen in the system's WKWebView:

- While following, the end is written; WebKit then puts its older position back for one scroll event. That looked like the reader going up.
- New text lands during the reader's way down, so they stop at the end as it was a moment ago, short of the new one by more than the 48 px that counts as near.

## Decision
In `src/mainview/harness/transcript-scroll.ts`:

- A move up is the reader's if a wheel, touch or key pointed up within 400 ms, their pointer is down on the scrollbar, or the end was not written for 250 ms. Otherwise, while following, the end is written again.
- Reaching an end the view had within 300 ms is reaching the end. Wheel, touch and keys check it too: at the stop no scroll event comes.
- Selected text in the transcript and a discussion the reader started or opened hold the view. It follows again once nothing holds it, if it followed before or the reader got to the end meanwhile and did not scroll up since. "Latest" drops every hold.
- A jump lets go for good. A scroll dev3 makes outside the hook announces itself (`leaveBottom`), or it would be taken for WebKit's and undone.

## Risks
- While a reply streams, a move up from a source that sends none of those inputs (a middle-button autoscroll, focus moved by Tab) is undone.
- A scrollbar drag whose release the page never hears keeps counting as pressed until the next pointer release.
- A discussion hold is one flag: putting one card away releases it even if another card is still open.
- New code that scrolls the transcript upward must call `leaveBottom` or go through `centre`.
