# Skip idle frames while a terminal is scrolled into history

## Context
Issue #2484 reported an idle web UI burning CPU/GPU because the terminal redraws every frame. The cursor-row part of that report (`cursorBlink` repainting the cursor row each frame) was already fixed in v1.59.0 by the cursor gate (`terminal-cursor-focus.ts`); the reporter ran v1.58.0.

## Investigation
Measured in headless Chromium on the seeded QA board. At the live screen an idle pane draws only on blink ticks, and cancelling the vendor's rAF loop changed renderer CPU by less than the noise (~0.3pp). With `viewportY > 0`, ghostty-web's `CanvasRenderer.render` marks every row for repaint on every frame, and each row's `getLine` re-parses the whole viewport from WASM: 5 143 `renderLine`/s at 120 Hz, renderer ~45% of a core versus ~3% at the bottom. Only panes with local scrollback reach that state (native backend); tmux panes keep history in tmux.

## Decision
`installHistoryFrameSkip` (`src/mainview/terminal-history-frame-skip.ts`) wraps `renderer.render`, installed in `TerminalView` right after the cursor gate (inside the bidi wrapper and the render guard). While scrolled into history it skips a non-forced frame when the WASM render state is clean (`isDirty()`), no selection rows are pending, and the viewport, scrollback length, scrollbar opacity, canvas size, paint settings, hovered link and selection all equal what the last painted frame showed. Anything unreadable paints as before.

## Risks
It reads `CanvasRenderer` private fields (`hoveredHyperlinkId`, `hoveredLinkRange`, `selectionManager`, `theme`, `metrics`, `canvas`, font fields). A vendor rename would turn those checks into constants and leave stale pixels, so the test suite changes each one through the vendor's public setter (or as the cell line box does) and asserts the next history frame repaints, plus that every field exists on a real renderer. Skipped frames still reach the render guard, so its stall watchdog and latency probe count them as (very fast) frames.

## Alternatives considered
Replacing the vendor's rAF loop with an on-demand scheduler: removes per-frame wakeups at the bottom too, but the measured gain there is nil and every implicit repaint trigger would have to be found. Patching the vendored ghostty-web archive: needs the reproducible repack in `patches/ghostty-web/` for a JS change the wrapper achieves in place. Pausing looping CSS animations on window blur (also measured: ~5pp renderer, ~3.5pp GPU) is a separate surface and was left out of this change.
