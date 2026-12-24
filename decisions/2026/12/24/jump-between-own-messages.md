# Jumping between the user's own messages in a dev3 Agent chat

## Context
A coordinator chat has hundreds of agent rows between two messages of the human. They want previous and next buttons that work from wherever they have scrolled, while the view holds only a 50-row window of the history.

## Decision
- **Who wrote it.** `src/shared/harness-user-words.ts` is the one rule: text, pastes, images, review comments, artifact messages and answers to `ask_user`. The view marks its rows with it (`data-user-words`) and the host counts with it, so both stop at the same messages. An answer counts once: at the question's record when the call waited for it, otherwise at the message that brought it.
- **Where to go.** The rows on the page are looked at first, from their position on screen. Only past them the host is asked, with the window's first or last entry id (`findHarnessUserMessage`). It walks the entry index and reads user messages and `ask_user` results only. The view then opens a window around the target through `ChatHistoryNav.reveal`, as search does.
- **Near the chat's end** a message cannot reach the top of the view. The view remembers where the last jump landed until the reader moves by themselves; without it a second press would find the same message again.
- **Placement.** The buttons and `Jump to latest` share a thin row under the transcript. It is always there, so the pill coming and going never shifts the text.

## Risks
- "Previous" is known to be off only once the host or the page has shown the first message. Before that one press may find nothing.
- The row takes about 24px of the transcript's height on a desktop.

## Alternatives considered
- **A stored list or index of the user's messages**: goes stale with a scroll, an edit or a restart.
- **Paging until a user message shows**: dozens of reads in a coordinator chat.
- **Floating buttons**: they cover the text on any pane narrower than the column.
