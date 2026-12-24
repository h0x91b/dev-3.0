# Image viewer zoom stays on while annotating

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
- The maximum is 6x the fitted size, or the picture's real pixels when those are larger.

This replaces the "only in `fit` mode" limit of `2026/07/20/image-viewer-pinch-zoom.md`.

## Risks
A mouse cannot drag-pan while annotating; it pans with the wheel (Shift for sideways).

## Alternatives considered
- Scaling the marker layer with the picture: numbers and lines would grow with it.
- One transform for tall pictures too: loses native scrolling and its scrollbars.
