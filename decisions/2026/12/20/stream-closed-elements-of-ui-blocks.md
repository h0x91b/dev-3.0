# Draw the closed top-level elements of a streaming dev3 block

## Context
A ```dev3 block used to show only a placeholder until its fence closed (`decisions/2026/12/20/harness-inline-ui-blocks.md`), so a large block looked frozen for its whole stream. The user wanted the finished parts drawn as they arrive, without ever showing raw HTML and without a second path to the DOM.

## Decision
- **Cut at a top-level boundary, then sanitize the cut.** `completedPrefixEnd` (`src/mainview/harness/inline-blocks/partial.ts`) parses the streamed source with parse5 location info. A top-level node is closed once the parser has moved on to a sibling, or when its own end tag has arrived; the cut is the offset just past the last closed one. The prefix up to it goes through the unchanged `sanitizeBlock`, so the sanitizer stays the only path to the DOM and a half-written tag or word is never drawn.
- **Throttle like `reply-syntax.ts`.** `useStreamingBlock` re-parses on every chunk up to 4 KB and at most every 200 ms beyond, and re-sanitizes only when the cut moves. Measured in Bun: about 0.7 ms a pass at 4 KB and 2.8 ms at the 24 KB cap. Past the cap nothing is drawn, since the finished block will fall back to source anyway.
- **One block element from stream to finish.** `InlineUiBlock` keeps the block `div` first in the same fragment, with `aria-busy` while streaming and the placeholder after it, so the fence closing updates it in place instead of remounting. Follow-to-bottom needs nothing new: the transcript's `ResizeObserver` already follows any height change.

## Risks
A prefix can parse differently on its own than inside the whole block in pathological HTML (foster-parented table text); the cut then shrinks to nothing or to an earlier boundary, and the finished block corrects it. A single wrapper element around everything shows nothing until it closes, so the agent skill now tells agents to keep top-level elements separate.

## Alternatives considered
- Drawing the open element too, with parse5's implied end tags: shows half-written words and cells, and a table half-built jumps as columns arrive.
- Counting tags with a regex instead of parsing: wrong on attributes containing `>`, comments and implied end tags.
- Sanitizing the parsed tree once instead of re-parsing the prefix: saves one parse, but needs a second entry into the sanitizer.
