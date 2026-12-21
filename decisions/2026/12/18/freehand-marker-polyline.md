# Free-hand marker: simplified polyline, its box, and a picture-relative width

## Context
The media viewer's annotation strip had point, box, ellipse and arrow markers. Reviewers asked to circle things by hand. A marker is stored on the task record, rendered at any zoom, drawn into the PNG still the agent opens, and written into the review prompt.

## Decision
A new `ReviewMarkerKind` `"freehand"` (`src/shared/review.ts`). `x`/`y` is the centre of the stroke's bounding box and `w`/`h` the box, so an older build that only knows points still marks the right place. `path` is the stroke as flat `x0,y0,x1,y1…` in 0..1, simplified with Ramer–Douglas–Peucker in the picture's pixels at 1 px tolerance and capped at 256 points (`freehandFromStroke` in `ReviewMarkerLayer.tsx`). `sw` is the line width as a fraction of the picture's longer side (`FREEHAND_WIDTHS`: thin/medium/thick), so the same stroke covers the same pixels at any zoom, in compare mode and on the still; on screen it never drops below 1.5 px. The prompt writes `<freehand n left top width height points="x,y …"/>` with the trace cut to at most 24 points: enough to see the shape, short enough to read. Undo (⌘Z / strip button) removes the newest draft marker by insertion order, not the highest number, because numbers are reused.

## Risks
A long scribble loses detail past 256 points; widths are stored as numbers, so changing a preset later does not restyle old strokes (intended).

## Alternatives considered
Storing the raw samples (too large for the task record), an SVG path string (opaque to the agent and to `markerBounds`), a width in screen pixels (would not scale with zoom or on the still), a width slider (the brief asked for a few presets).
