# The chat keeps a scroll floor and holds the reader's line itself

> Partly superseded on 2026-12-27 by `decisions/2026/12/27/chat-history-room-instead-of-scroll-writes.md`: a held line no longer moves by writing `scrollTop`; the room above the rows takes the change. The floor and following the bottom stay.

## Context
In the dev3 Agent chat the view jumped far up into history with no input, often to the very top, while a reply streamed or as a turn ended. A reader in the history lost their line, and a follower sometimes stopped following.

## Investigation
Reproduced with synthetic chats in headless WebKit 26.0, the major version of the app's WKWebView on macOS 26. Three causes stack up:

- **WebKit cuts `scrollTop` inside one layout.** The chat is a CSS query container (`timeline.css`). WebKit lays such a container out once before its newly inserted children have boxes, so the content is briefly shorter and `scrollTop` is clamped to it. With every container query off, a jump from 32945 to 0 became a shift of a few hundred pixels.
- **Row keys held the message's index.** The page is the newest 200 messages, so each reload of a full page changed every key and mounted every row again. The first cause then cut `scrollTop` to 0.
- **Nothing held the line.** WebKit 26 has no scroll anchoring, so dropped rows, folded tool steps and a stored copy replacing the streamed reply all moved the text.

Tool folding alone was tested with the same stream and is not the main cause: with folding off the mid-turn jump stayed (8 of 8 runs).

## Decision
`useTranscriptScroll` (`src/mainview/harness/transcript-scroll.ts`) owns the position.

- An invisible absolute element, the floor, keeps the last settled content height scrollable, so the early layout has nothing to clamp. It is updated in `settle`, before paint.
- Rows are keyed by message id only.
- A reader's line is held by `reading-anchor.ts`: it remembers blocks by their top in the content, scrolls by how far they moved, and finds a replaced block again by its text. Browser anchoring is off (`overflow-anchor: none`), so nothing corrects twice.
- A scroll event at the position the view itself set is not the reader. An upward wheel or drag stops the pull to the bottom for 150 ms, so streamed text cannot swallow it.
- The user's own message is the one arrival that moves a reader: once the host accepts a composer send, the view goes to the newest message and follows it (`onSending` in `useChatWindow.ts`). Not when the message is only queued or refused, and not when the reader moved while the send was on its way.

## Risks
- Holding a line measures the rows in view on each content change while the reader is up in the history.
- A held block replaced by one with different text is lost; the next block in view is used, then its row, found by the stored messages it shows (`page-dev3-agent-chat-history`).
- Text that changes height inside the view still moves what is below it: closing a streamed Markdown block changes its spacing by 10-20 px.

## Alternatives considered
- **Drop the container queries**: removes the clamp, but the rows' layout depends on them, and the line would still move.
- **Put back `scrollTop` after a jump**: the clamp cannot be told from the reader's own scroll once its event arrives.
- **Native scroll anchoring**: missing in WebKit 26, and it cannot survive a replaced row.
