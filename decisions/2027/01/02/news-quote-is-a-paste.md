# A question about news carries the news as a quoted paste

Supersedes in part `decisions/2026/12/27/text-menu-shows-where-the-answer-comes.md`: "Quotes inside the message box" was rejected there because the box held only text.

## Context

Reading a line of "While you were away", the user wanted to ask about that line at once. They had to find the place in the chat or copy the words. Clicking the row already takes them to where it was said.

## Investigation

- The message box has held more than text since pasted chips: drafts on disk, the stash, the queue, steers, edits, retries and a message given back after a failure all carry `pastes`.
- News is written by a tool call, so there is no reply text for a margin discussion to hang on, and a topic exists only with the Topics setting on.
- When nothing is typed, a paste counts as the user's own words: `settle_question` may answer with them.

## Decision

- **Every news row has `Ask`**, in the list, under "Show earlier" and in the Session tab. It puts a quote into the draft of the same chat and focuses the box. It sends nothing, leaves words and files alone, and does not add the same news twice. The user chose this from two forms.
- **The quote is a paste with a fixed first line** (`src/shared/harness-news-quote.ts`). No new field on disk or in the send calls, and an older dev3 shows it as pasted text.
- **It is never the user's words.** `saidWords` in `src/bun/harness/conversation.ts` and `wroteByUser` skip it, so it cannot answer a question or allow anything. The model reads it under a line that says so.
- **A quote alone is not sent.** It asks nothing, and Enter held on `Ask` would otherwise send it from the box that has just taken the focus.
- **It needs no source.** The row holds the words, so news whose message left the conversation can still be asked about.

## Risks

- Text of exactly this form that the user pastes themselves shows as a quote, and does not count as their words.
- A message holds eight pastes, quotes included.

## Alternatives considered

- **A discussion beside the news:** a second message field right above the first, in a card that is gone once the list is closed, and no anchor to keep it by.
- **The review comment of `Write in chat`:** it opens its own composer and its own send path.
- **Typing the quote into the text:** it mixes with the draft, cannot be removed in one step and would count as the user's words.
