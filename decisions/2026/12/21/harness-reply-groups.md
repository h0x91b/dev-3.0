# Groups: side-by-side sections inside one harness reply

> Superseded in part on 2026-12-24 by `decisions/2026/12/24/ui-blocks-catalog-always-in-context.md`: the skill has one group example instead of three, and the system prompt no longer lists `group`.

## Context
Harness replies stacked every card in one column, even when the cards were independent siblings (options, findings, workstreams) and the chat pane was wide. The user wanted those siblings three across on a wide chat pane, two plus one on a medium one, and stacked on a narrow one, without newspaper columns, automatic paragraph splitting, or super-long lines. It had to follow the real chat width (inspector open or dragged, text size), not the window.

## Decision
- **One class, `group`, on a `div` inside a ```dev3 block** (`src/mainview/harness/inline-blocks/inline-blocks.css`, allowlisted in `BLOCK_CLASSES`). Each direct child is one section. `wide` (plus any table frame or `pre`) takes the group's whole row. Nothing else is new, so the sanitizer, the allowlist and the history replay stay as they were.
- **The width comes from the block itself:** `repeat(auto-fill, minmax(min(100%, max(16em, (100% − 2·gap) / 3)), 1fr))`. Each track is at least a third of the group, so there are never more than three. It is also at least 16em, so card text keeps roughly 28 characters, and because the unit is em it follows the text size. Percentages follow the pane, so opening or dragging the inspector reflows the group live, with no JS and no media queries. Plain `section` children have no panel padding, so they get 14.5em and a 28px column gap. The group's width is capped at three 48rem columns, the reply's prose measure.
- **Pairs:** `auto-fill` leaves the right third empty for exactly two children on a wide pane. `group pair` (in the opening tag, so it is known from the first streamed card) splits the row into halves, each at most 48rem; below two 16em columns it stacks. A plain group never guesses its own count.
- **Stable while streaming:** `auto-fill` keeps empty tracks and no rule counts children, so a card that streams in never resizes the cards already drawn. While the block streams, the group is top-aligned, so a card still arriving shows at its own height instead of as an empty, row-tall frame. `completedPrefixEnd` now ignores whitespace-only text, which drew an empty frame for a card whose fence had only just opened.
- **Wide hosts** (the column spans the pane, `decisions/2026/12/21/harness-chat-spans-pane-compact-dock.md`): a lone top-level block section keeps the same 48rem measure as prose, and a block table frame works like a reply table frame (48rem at least, wider only when its columns need it). Groups, grids, stats and code keep the whole column.
- **Teaching:** the `dev3-ui-blocks` skill has a Groups section and three recipes, the system prompt's class list names `group`, and the Balanced and Rich response styles say when to group and when not. Minimal is unchanged and stays text-first.

- **Stat values share a line per visual row:** each canonical `.stat` (only label, value, delta children) spans three rows of the `.stats` grid with `grid-template-rows: subgrid`, so a wrapped label moves every value in that row down together, and rows that wrap align independently. Row gaps are zero and spacing is margins, so a row without deltas and a single-line tile keep their old height (71px measured, unchanged). Gated by `@supports (grid-template-rows: subgrid)`.

## Risks
- With an odd count, the last row has a hole (2+1, 3+1), and a pair written without `pair` keeps an empty third on a wide pane. This is the price of never reflowing drawn cards during streaming; the skill steers agents to two or three children.
- `:has()` drives the section-only spacing and the lone-section measure. Without `:has()`, sections keep the card spacing and lone sections span the block; nothing breaks.
- Changing the Balanced and Rich texts re-sends the style message once per live conversation (append-only, the cache holds). The cheat-sheet change costs one uncached system-prompt prefix.

- While stats stream, a later tile with a taller label moves the values already drawn in its row down by one label line. That is the alignment itself, and it happens once per row.

## Alternatives considered
- **`auto-fit`, or quantity queries (4 children as 2×2, 2 children filling the row):** these fill better, but the column count changes as cards stream in, so drawn cards jump.
- **Container-query breakpoints:** equivalent, but in more rules; the min/max track expresses "at most three, at least N characters" in one line.
- **Author-chosen columns (`cols-2`):** the agent cannot know the pane width, which is exactly what the user ruled out.
- **Rewriting `grid`:** existing history blocks use it; it stays for many small cards.
- **Stats: `min-height` on labels or flex `margin-top: auto` on values:** a fixed label height clips long locales or wastes space on single-line rows, and pushing values to the bottom misaligns them whenever deltas differ.
