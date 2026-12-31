# Image viewer zoom stays on while annotating

Superseded in part on 2026-12-31 by `decisions/2026/12/31/image-fit-and-fill.md`: the minimum now includes fit and native size; matched long comparisons can zoom to six times fill.

## Context
Zoom switched off whenever markers could be drawn or comments were open, and annotating is on by
default, so most people never got it. In the macOS app a pinch did nothing: WKWebView reports it as
`gesturestart` / `gesturechange`, not as the ctrl-wheel Chromium sends.

## Decision
- `useStageZoom.ts` keeps the unzoomed picture box and derives the drawn one from the transform.
  Markers are laid out on the drawn box, so they keep their size and store the same 0..1 positions.
- `usePinchZoom` takes a `press` mode: while annotating, the mouse and pen belong to the markers. Two
  fingers, wheel, buttons and keys still zoom; one finger pans only with the point tool.
- A fit-width picture grows inside its scrolling stage instead of being transformed.
- + / - / 0 are bare keys: ⌘+ and ⌘- keep scaling the whole app.
- The maximum is 6x the fitted size, or a single picture's real pixels when those are larger. A compared
  pair stays at 6x, because its two pictures share one zoom.
- A zoomed picture may move 64px past its bottom edge, and a fit-width one always has that space, so nothing
  stays under the zoom buttons.
- The typed +, - and 0 decide over the physical key, unless another viewer shortcut owns it:
  the German + key stays "thicker line" while annotating is available. A zoom key the user set
  wins over the typed sign, and a sign whose own shortcut they changed or cleared does nothing.
- Double-click zooms only with annotating off; with it on, a click is a marker.

This replaces the "only in `fit` mode" limit of `2026/07/20/image-viewer-pinch-zoom.md` and the "click
instead of zoom" trade-off of `2026/12/17/media-annotate-on-by-default.md`.

## Risks
A mouse cannot drag-pan while annotating; it pans with the wheel (Shift for sideways).

## Alternatives considered
- Scaling the marker layer with the picture: numbers and lines would grow with it.
- One transform for tall pictures too: loses native scrolling and its scrollbars.
