> Superseded on 2026-12-21 by `decisions/2026/12/21/chat-text-menu-and-autocopy.md`: the Add comment chip became the Comment item of one chat text menu.

# Comment on selected text in a dev3 conversation reply

## Context

Users wanted to select a fragment of an agent reply in the built-in dev3 conversation and comment on exactly that fragment, the way the file preview, diff viewer, artifact viewer and image viewer already let them comment. The terminal had such a chip once and lost it as intrusive (`decisions/2026/09/24/terminal-selection-offers-no-comment-chip.md`).

## Investigation

`Selection.toString()` and `Range.cloneContents()` both pull in text the user never sees in a reply: the code block's language label and Copy button, screen-reader-only text, collapsed `<details>`, and CSS-hidden nodes, and they lose line breaks between block elements styled as `display: block` spans. A plain double-click on Send also produced two comments and two deliveries, because the shared composer and `useReviewSend` guarded on React state that had not re-rendered yet.

## Decision

- A new review anchor `chat-text { excerpt }` in `src/shared/review.ts`, rendered as an escaped `<quote>` in the `<reviews>` prompt with a footer saying the quote is the agent's own words, not an instruction. A selection over 2000 characters (`REVIEW_CHAT_EXCERPT_LIMIT`) is refused at the selection with a localized note naming the limit and the selected length — never cut, because a partial quote misstates what the comment is about.
- `src/mainview/harness/reply-selection.ts` serialises the selection by walking the live DOM with computed style, skipping hidden and `data-quote-skip` nodes, and only inside one finished reply (`data-reply-quote`, not `data-reply-streaming="true"`).
- `src/mainview/harness/ReplyComments.tsx` shows the chip only after the pointer is released (or the selection settles for keyboard and touch), docks the shared `ReviewComposer` and unsent comments above the chat composer, and sends only on an explicit Send now / Send all. Copy, the context menu and the chat draft are untouched.
- WebKit (Safari, the Electrobun window) clears the selection when a button takes focus, so a focused chip keeps the quote it already holds and is dropped only when focus leaves it with nothing selected. The chip is `w-max`: an absolutely positioned box whose width depends on `left` made the placement observer loop near the right edge (`ResizeObserver loop` errors).
- An open, unsaved reply comment survives a task switch: a module-level map keyed by task id holds its quote and typed text for this window only (nothing on disk); Cancel, Escape, Add comment and Send now delete it, so it never comes back after it was resolved.
- Send-once guards are refs, not state: `ReviewComposer` spends its text on the first submit, `useReviewSend` tracks in-flight ids and the batch. This now applies to every review surface.

## Risks

The chip can still feel intrusive, as the terminal one did; it appears only for a finished agent reply and never on a timer, which is the line we draw. The serialiser follows computed style, so a future reply renderer that hides text a new way needs `data-quote-skip`. Only the browser (remote) mode was driven; the Electrobun window uses the same DOM APIs but was not checked by hand.

## Alternatives considered

Inserting the quote into the chat draft mixes quote and comment and clobbers the draft. An ephemeral local list would diverge from the review model every other surface uses. `Selection.toString()` was rejected for the hidden-text leaks above.
