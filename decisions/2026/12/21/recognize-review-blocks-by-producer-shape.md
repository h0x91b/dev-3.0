# Recognize review blocks by the producer's exact shape

## Context

Review comments reach an agent as the `<reviews>` block `buildReviewPrompt` (`src/shared/review.ts`) writes: tags, file paths and a footer of instructions for the agent. A dev3 conversation showed all of it in the user's bubble, so a short screenshot comment read as a wall of XML.

## Decision

`splitDev3Envelopes` (`src/shared/dev3-chat-envelopes.ts`) recognizes a review block only in the producer's exact shape: whole lines from `<reviews>` to `</reviews>`, each `<review>` with one known anchor, a `<comment>`, optional `<reply>` lines, then `---`, one subject line and footer lines taken verbatim, in order, from `REVIEW_FOOTER`, which `buildReviewPrompt` now writes from. The shape cannot be forged from content: `escapeText` turns every container tag inside a text node into `&lt;tag`, so a structural line is always the producer's. Anything else stays text byte for byte. `ReviewsCard` (`Dev3EventRows.tsx`) shows each comment, a one-line anchor (a file's name, never its path) and the thread, with the whole block under Show original. The model's prompt is unchanged.

Superseded in part on 2026-12-31: a reply in a thread has no `<comment>`; its `<reply>` lines are followed by a `<history>` line (`decisions/2026/12/31/review-reply-current-exchange.md`).

## Risks

A new anchor kind or footer line in `buildReviewPrompt` that the parser does not know leaves that block as text until the parser learns it; it fails safe, toward showing too much. A message that is only a review block has no text row, so it offers no Edit button, like an artifact message.

## Alternatives considered

Rebuilding the parsed entries through `buildReviewPrompt` and comparing would be stricter still, but the anchor carries fields the view does not keep (ids, marker geometry), so it would mean a full inverse parser for every anchor kind. Hiding everything between `<reviews>` and the end of the message was rejected: it would swallow the user's own text after it.
