# Full-history search in a dev3 Agent chat

## Context

A dev3 Agent chat shows a window of its newest messages, so the browser's own find sees only a fraction of a long conversation. The whole conversation is on disk in pi's session file, which can be hundreds of megabytes, most of it tool output.

## Investigation

- pi's session file is append-only: compaction, context edits and folds add entries and never remove the original messages. Everything a reader ever saw in the current conversation is still there.
- A 10,000-message synthetic session (24 MB) takes about 155 ms to answer its first query in the worker and 12-15 ms after that; 50,000 messages (173 MB) take about 645 ms and 65 ms. The host's event loop never stalled longer than 13 ms.

## Decision

- **Where:** `src/bun/harness/history-search-engine.ts` keeps a text index of the active branch, read forward and extended as the file grows. It runs in `src/bun/workers/harness-search-worker.ts`; `history-search.ts` starts the worker on the first query and ends it after a minute without one. Two indexes at most, with a text budget; past it, text is read back from the file.
- **What is searched:** the user's text and pasted text, other agents' messages, artifact messages, review comments, the agent's replies, its `ask_user` questions with their options, and the user's answers to them. An answer the agent waited for is stored in the tool's result; it is read from there and leads to the question's card. Messages before a compaction, in folded topics or dropped from the agent's context are included.
- **What is not:** thinking, tool calls and output, hidden prompts and skill bodies, PR and board status cards, approval records, notices about unanswered or withdrawn questions, compaction and fold summaries, errors, messages an edit replaced, the conversation before a Restart, other chats and subagents, and the reply still streaming. Tool output is left out because it buries real hits and is where credentials end up. The empty state says so.
- **A result is a message**, not an occurrence. Ranks count from the oldest hit, so new messages never renumber the list. Only a page of 50 snippets reaches the view.
- **The control** follows the UX bible's §10 row (find in content): a floating bar at the top right, here with a list of messages under it, opened by ⌘F inside the chat or `/find`. It has no icon, since the chat has no header to put one in. A side-panel tab and a composer icon were rejected.
- **One matcher** (`historyMatcher` in `src/shared/harness-history-search.ts`) counts on the host and highlights in the view, so the two agree.
- **The view never sends a path.** The host derives the folder and the session from the task, and prefixes the view's id with it.
- **Typing never moves the chat.** Only a picked message does, through `ChatHistoryNav.reveal`, which the paging code owns. A match with no visible text (a pasted chip, a link's address) outlines its message instead.
- **The bar steps aside.** The chat's first and last messages cannot scroll out from under it, so it moves to the other edge when it covers the match (`coversFound`).

## Risks

- Markdown source is searched, so a phrase broken by markup other than emphasis can be missed, and a link's address can match without being visible.
- A new kind of visible row is not searchable until `searchSegments` reads it.
- The index depends on pi's entry format, like the transcript reader; both use the same parsing functions.

## Alternatives considered

- **Search in the view** by loading every message: sends the whole transcript to the client.
- **SQLite FTS:** faster on huge histories, but a second store to keep in step under `~/.dev3.0`, and word tokenizing misses substrings.
- **Scan the file on each query:** no memory held, but every keystroke would re-read the file.
