# Context gauges fill with what is used, words say what is left

> Amended on 2026-12-22 by `decisions/2026/12/22/context-progress-counts-to-compaction.md`: for GPT-6.3 Astra on ChatGPT, used and left are measured against the compaction point, not the window.

## Context

`usage-popover-remaining-gauge.md` made the composer's context pie and the usage panel's ring fill with what is LEFT, to match the "% context left" text. In use it read backwards: a fresh session with "85% context left" showed an almost full blue pie, which people read as "almost out of context". Progress rings and usage meters conventionally grow as they fill.

## Decision

In `ComposerUsageMeter.tsx` both `ContextPie` (beside Stop) and `ContextGauge` (panel hero) draw an arc of the share USED, growing from empty to full; at 0% used the panel draws no arc. The words are unchanged: "N% context left" / "N% left" in the trigger, the button's accessible name and the ring's centre, with the same token count, "~" estimate and rounding. Red stays at 90% used, the unknown dashed outline (before a read, after a compaction, no window) is unchanged, and the session token band is untouched. No string changed: the visible words and the name already say what is left, and the pie and arc stay `aria-hidden`.

## Risks

The ring's centre ("85% left") and its arc (15%) show complementary figures; the "left" label under the number says which, and the panel's "41k of 272k · 231k free" spells out both. A screenshot or doc showing the old remaining-fill is now stale.

## Alternatives considered

Switching the words to "% used" would make arc and number agree but loses the remaining-context reading users rely on to decide when to compact. Leaving the panel ring on remaining while flipping only the trigger would show two opposite fills for the same figure one click apart. A tooltip with the used share was skipped: it adds a string for something the panel already states, and the control is a popover trigger, not a hover target.
