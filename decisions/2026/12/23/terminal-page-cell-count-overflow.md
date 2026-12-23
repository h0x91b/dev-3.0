# Two resize repairs in the pinned Ghostty core

## Context

Dragging the Active Tasks pane froze the whole window on macOS (1.68.0). The recorded PTY stream, replayed with random widths, broke the shipped `ghostty-web` core 50 times out of 50: 27 crashes, 19 hangs, 4 runs with invalid characters.

## Investigation

Pinned Ghostty `5714ed07` computes `cap.cols * cap.rows` in `u16` in `Page.layout` and `Page.initBuf` (`src/terminal/page.zig`). WASM page sizes round up to 64 KiB. Each narrower reflow (`Capacity.adjust`) turns that spare room into rows, and each growth for more styles or links adds new spare room, so alternating the two pushes one page past 65535 cells. The count then wraps, the page is laid out too small, and cells overwrite the style and link tables. Distinct colours alone can reach it; adding links gets there sooner. A Debug build is clean only with both lines fixed.

Review then found a second fault that still hung the repaired core. When `ReflowCursor.reflowRow` (`src/terminal/PageList.zig`) runs out of room, it asks for twice the **source** page's capacity. If the page being filled is already that large, nothing grows, the retry fails and reflow stops halfway with old pages destroyed. The WASM API hides the error, rows vanish and a later write can loop forever. It also checked link address and ID space as one allocation although they are stored as two, so tmux links, which carry IDs, could fail the same way. A page out of combining-mark space grew its link space instead; the patch corrects that too, without a dedicated regression case.

## Decision

Add `patches/ghostty-web/page-cell-count.patch`, which widens both operands to `usize` as current upstream Ghostty does, and `patches/ghostty-web/reflow-capacity.patch`, which grows from the filled page's own capacity and checks the two link strings separately. Ship both as `0.4.0-dev3.2`. Both exact-version loaders move with it; the persisted parser identity stays `ghostty-web@0.4.0`, because the state format did not change. The `cell-count-reflow` and `capacity-reflow` cases in `scripts/ghostty-core/fixtures/core-regression.mjs` fail on `dev3.1`. The manifest's `apiPatch` hash was wrong and blocked every fresh rebuild; it now matches the file at the pinned commit. `build.ts` hides the Apple SDK from Zig 0.15.2, which cannot link against the macOS 26+ SDKs; the output hash is still enforced.

## Risks

Pages can now really hold more than 65535 cells, so such a terminal uses the memory it always needed. Row counts are still `u16`, as upstream. Synthetic screens with tens of thousands of distinct links or styles can still lose text on resize; the WASM API still swallows resize errors.

## Alternatives considered

Upgrading Ghostty would bring the same fix but also a large unrelated diff and a new API patch. Ghostty #13524 (link string capacity) does not fix the replay. Limiting page growth in the wrapper would only hide the wrong arithmetic.
