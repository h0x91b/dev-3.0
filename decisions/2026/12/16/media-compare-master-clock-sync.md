# Media compare: A is the master clock, B follows by drift correction

## Context
The media viewer's A/B compare mode (`dev3 show-media a --vs b`) plays two `<video>` elements that must show the same moment. Two independent players drift apart within seconds (separate decoders, buffering, Range-request stalls), and the viewer already has one transport (`VideoReviewBar`, frame stepping, J/L, speed) bound to a single element.

## Decision
A is the master: the viewer's existing transport and keys drive it unchanged (`MediaCompareStage` hands A to `attachVideo`). B follows in `useCompareSync`: play/pause/rate mirror at once; while playing, a frame loop runs `syncStep` (`src/mainview/utils/media-compare.ts`) — drift under 15 ms is left alone, up to 250 ms is corrected by nudging B's `playbackRate` in 2% steps (at most ±8%; whole steps keep the audible B from changing speed every frame), beyond that B seeks. Seeking a playing video costs a decode stall each time, which is why small drift is never a seek. Paused, B lands on A's exact time, so frame stepping compares frames. B is never seeked while a seek is still in flight; instead B's own `seeked` re-runs the check, because a coalesced scrub otherwise leaves a slow-decoding B on an intermediate frame. A B shorter than A holds its last frame. Only one side is heard, and both sides are silenced with `muted`: iOS Safari ignores `volume`. The user's mute therefore lives in the viewer's compare state and the transport's mute button drives it. Pairs are stored as `SharedImage.compareWith` on B (additive, ignored by older versions).

## Risks
Playback follows A, so the tail of a B longer than A is unreachable without swapping (the toolbar says when lengths differ). Two simultaneous decodes of large 4K clips may stutter in WKWebView; each file keeps the 300 MB cap and streams via Range, both with `preload="auto"`.

## Alternatives considered
A shared external clock driving both elements (needs a second transport and loses the review bar's frame logic). Seeking B on every tick (stutters). `MediaController`/`mediaGroup` (removed from the web platform). Rendering both into one canvas (doubles decode cost and breaks streaming seek).
