# Usage panel: a remaining-capacity gauge, in three groups

Superseded on 2026-12-21 by `decisions/2026/12/21/context-gauge-fills-with-used.md`: the trigger pie and the panel gauge now fill with what is used; the words still say what is left. The three-group layout below still stands.

## Context

The composer's usage panel listed five equal rows, so the one figure people open it for (how much context is left) read the same as a cumulative token split. Its small pie filled with what was used while the words beside it said what was left.

## Decision

`ComposerUsageMeter.tsx` groups the panel: the live window (a gauge of what is LEFT, used of window, free), the session's cumulative tokens (total plus a proportional band), and the estimates (freed, cost). Both the gauge and the trigger pie fill with what is left, like the "% context left" text; red stays at 90% used. The band gives any non-zero share a sliver so a legend value is never missing from it. Totals past a billion read "B" through a panel-local formatter, leaving the shared `formatTokens` unchanged. The panel's depth and dark glass live in `conversation.css` (`.usage-popover`): one overlay with a backdrop blur, unlike the transcript rows that `agent-chat-glass-transparency.md` keeps filter-free; reduced transparency falls back to the solid surface, and the gauge's draw-in runs only without a reduced-motion preference.

## Risks

A remaining-fill is the opposite of a progress bar, so a reader expecting "used" may misread an almost empty ring; the centred "N% left" says which. The chat's text-size preference does not reach the popover, so it scales with app zoom only.

## Alternatives considered

A used-fill gauge with "left" in its centre made the arc and its number disagree. A stacked bar of used/left as the hero kept the old panel's flatness. Raising `formatTokens` to billions everywhere would also change limits and other surfaces that never get there.
