# Draw the closed top-level elements of a streaming dev3 block

> Amended on 2026-12-21 by `decisions/2026/12/21/harness-reply-groups.md`: whitespace-only text no longer counts as a closed node, so a container whose only closed content is indentation is not drawn.

## Context
A ```dev3 block used to show only a placeholder until its fence closed (`decisions/2026/12/20/harness-inline-ui-blocks.md`), so a large block looked frozen for its whole stream. The user wanted the finished parts drawn as they arrive, without ever showing raw HTML and without a second path to the DOM.

## Decision
- **Cut at a closed-node boundary, then sanitize the cut.** `completedPrefixEnd` (`src/mainview/harness/inline-blocks/partial.ts`) parses the streamed source with parse5 location info. A node is closed once the parser has moved on to a later sibling, or its own end tag has arrived; the cut is the offset just past the last closed one. The prefix goes through the unchanged `sanitizeBlock`, so the sanitizer stays the only path to the DOM and a half-written tag or word is never drawn.
- **Descend into one open container.** When the last node is still open and is a block container (`div`, `section`, `header`, `footer`, `blockquote`, `details`, `ul`, `ol`, `dl`), the same rule runs over its children, up to three levels. Re-parsing the prefix closes the container on its own, so a block wrapped in one card still draws child by child. Never into `table` (columns would jump) or `p`/`li`/`td`/inline elements (half sentences).
- **The cut never moves back.** Per node it takes `Math.max` of the sibling and end-tag offsets, because parse5 rebuilds a formatting element left open across `</p>` as a sibling with the original, earlier offset. A sibling offset counts only as the earliest start among all later siblings and only when it is past the node's own start: foster-parented table text sits before the table in the tree but keeps its later offset. `useStreamingBlock` also keeps the previous prefix while the stream only appends.
- **Throttle like `reply-syntax.ts`.** `useStreamingBlock` re-parses on every chunk up to 4 KB (state derived during render, no ref writes) and at most every 200 ms beyond, and re-sanitizes only when the cut moves. Measured in Bun: about 0.7 ms a pass at 4 KB and 2.8 ms at the 24 KB cap. Past the cap nothing is drawn, since the finished block will fall back to source anyway.
- **One block element from stream to finish.** `InlineUiBlock` keeps the block `div` first in the same fragment, with `aria-busy` while streaming and the placeholder after it, so the fence closing updates it in place instead of remounting. Follow-to-bottom needs nothing new: the transcript's `ResizeObserver` already follows any height change.

## Risks
In pathological HTML a prefix can still parse differently on its own than inside the whole block; whatever is drawn is still sanitized, and the finished block corrects it. Past the 24 KB cap the early drawing is dropped, since the block will show as source; the placeholder says so instead of looking broken. Four nested wrappers or a wrapper that is a `table` draw nothing until they close.

## Alternatives considered
- Drawing the open element too, with parse5's implied end tags: shows half-written words and cells, and a table half-built jumps as columns arrive.
- Counting tags with a regex instead of parsing: wrong on attributes containing `>`, comments and implied end tags.
- Sanitizing the parsed tree once instead of re-parsing the prefix: saves one parse, but needs a second entry into the sanitizer.
