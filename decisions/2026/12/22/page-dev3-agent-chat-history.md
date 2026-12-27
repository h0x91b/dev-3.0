# A dev3 Agent chat is read through a window of 50 rows that slides over its session file

> Partly superseded on 2026-12-27 by `decisions/2026/12/27/chat-history-room-instead-of-scroll-writes.md`: the window holds 100 rows, pages are counted by messages with words and load 9,000 px ahead, and nothing waits for a touch scroll to rest.

## Context
The chat view got the newest 200 messages (up to 1 MB of tool output) on every read and could not go further back. Chats of ten thousand messages exist, and search needs a way to open any saved message.

## Investigation
pi's session file is an append-only tree: the active branch is the newest entry followed by its parents. Entry ids never change, so an id names a message, while an index does not: an edit makes another branch, and a Restart starts another session. A run of tool-only replies draws as one folded row, so a limit on rows alone allows any number of messages behind it.

## Decision
- **Host.** `src/bun/harness/history-index.ts` keeps byte offsets of the active branch per file and reads only a page's lines; it reads on from where it stopped when the file grew. `getHarnessHistoryPage` takes `before`, `after` or `around` one entry id, and answers `gone` when the session or the branch no longer has it.
- **Window.** `src/mainview/harness/chat-window.ts` holds at most 50 rows, the running turn's included, plus 200 messages and 2M characters behind them. A page brought to one end drops rows from the other, never past what is on screen. `useChatWindow.ts` loads when the reader is within 1.5 screens of an end they are heading for; nothing dropped is cached.
- **Folded steps longer than the window.** The window slides along the step, and text on screen beyond it goes, because otherwise each new page would be dropped at once and the reader could never pass.
- **Running turn.** The host counts a turn's finished messages (`runningEnded`), so a read says exactly which streamed messages are now stored ones. The view reads again every 12, which keeps a long turn inside the limit.
- **Moving there.** `ChatHistoryNav.reveal({ sessionId, entryId })` is the only way another part of the chat moves it.
- **Line.** A held line is tied to its message's id (`reading-anchor.ts`), as a page can bring the same text again. Streamdown's `content-visibility` is off in replies: its 200px placeholder grew on screen and moved the line, and 50 rows do not need it.

## Risks
- A folded step at the window's edge counts only the calls that are loaded.
- The first page after the app starts indexes the whole file: about 100 ms for 15 MB.

## Alternatives considered
- **Hide rows with CSS or a virtual list over all messages**: the whole chat stays in memory and is sent over remote access.
- **Page by index**: moves under an edit and says nothing after a Restart.
- **Keep dropped pages in the client**: no bound for a reader who scrolls through everything, and the host answers in a few milliseconds.
