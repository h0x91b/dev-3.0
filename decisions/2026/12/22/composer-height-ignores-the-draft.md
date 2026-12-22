# The dev3 composer keeps its height when a draft appears

## Context

While a turn runs, the first typed letter swaps Stop for Queue, Steer and Stop and shows a row of shortcut hints. The
composer grew, the transcript shrank, and a chat following its bottom moved every visible line; clearing, steering or
queueing moved it back.

## Investigation

Measured per frame with the real `HarnessConversationView` on synthetic data, WebKit and Chromium. Four causes: the
hint row mounted in flow (+23 px at every desktop width); the button row wrapped (+38 px in a 480 px pane, +44 px on a
phone); a two-line placeholder collapsed (-12 px on a phone); the usage meter's words wrapped at some widths (±10 px),
because Tailwind's `not-sr-only` resets `white-space`. Focus, blur and an idle composer moved nothing.

## Decision

Only the text, attachments and notices may change the composer's height. In `HarnessComposer.tsx` the hints are one
absolutely placed line inside the composer's bottom padding (`pb-5`, 8 px more than before, only where hints exist),
and give way to an error. The control row never wraps: Queue and Steer drop their key caps below 42rem of chat width
and their words below 34rem, keeping their accessible names. The placeholder is one line. `ComposerUsageMeter.tsx`
shows its words only where they fit, down to the pie alone.

## Risks

The widths are fitted to the longest shipped locale (Russian); a longer one needs a new sweep. The unit tests have no
layout engine, so they guard the structure, not the pixels. In a pane too narrow for one
line, trailing hints wrap out of sight whole, never cut mid-word; below 28rem the settings chip shows the model alone.

## Alternatives considered

- **Reserve the hint row whenever a turn runs**: a blank strip, and the same jump moved to the turn's start and end.
- **Put the hints in the control row**: they compete with the usage meter and vanish in ordinary side-by-side panes.
- **Compensate the scroll position**: the lines hold but the composer and the chat's edge still jump.
