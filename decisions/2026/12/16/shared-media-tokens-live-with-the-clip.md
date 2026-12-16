# Shared-media tokens live with the clip, and the viewer re-mints a dead URL

## Context

`src/bun/shared-media-stream.ts` kept at most 256 capability tokens and evicted the oldest first; reusing a token did not refresh it. Every video thumbnail mints one, while `TaskImageViewer` keeps each clip's URL for as long as it is open. After 256 distinct clips an early clip's URL answered 404, and a paused WebKit `<video>` then fires `seeked` but never presents a frame and raises no error: seek and frame steps froze silently (reported from the video-edit board, which holds ~254 clips).

## Investigation

Reproduced in a unit test: mint one clip, mint 300 others, and the first URL no longer answers 206. The video-edit board reproduced the frozen-frame symptom in a real WKWebView by switching a clip's URL to 404 mid-session. `file-links.ts` was reported to have the same FIFO, but its lookups already refresh recency (LRU), so a clip that is streaming keeps its link; only a long-paused preview after 256 newer links loses it.

## Decision

- **Host:** no cap. `sharedMediaUrlPath` keeps one random token per stored clip for the process lifetime; the map is bounded by the clips on disk (each is a file of up to 300 MB, so the map is tiny by comparison). A token whose clip is gone is dropped on its first 404. Every `/shared-media/` 404 is logged once per token (`shared-media 404`, token prefix only).
- **Viewer:** `watchMediaUrls` (`src/mainview/utils/media-url-watch.ts`) watches every media element in the lightbox (capture listeners) for `error`, `stalled`, and a paused seek that presents no frame within 1.5 s (`requestVideoFrameCallback` armed on `seeking`). On suspicion it asks the host again; because the token is stable per clip, a different URL means the old one is dead, so it swaps the URL and hands the playhead over. The same URL means nothing is wrong and nothing changes. This still matters without the cap: a remote tab outlives a host restart, and every token dies with the host.
- **File preview:** `FilePreviewMedia` mints one fresh link on `error` and resumes the playhead; a second error is final. Its links stay per-call tokens with a TTL, so a leaked link still dies.

## Risks

A false frame-timeout (a seek onto the frame already shown) costs one RPC that returns the same URL; a cooldown keeps scrubbing to one ask per 2 s. The file preview cannot detect a silent dead link on seek, only on `error`: probing it would need CORS on the desktop `/file/` route, which was not worth widening.

## Alternatives considered

- **HMAC(path) token with a per-run secret, no map:** same security, but the URL would carry the path or still need a lookup map; a stable random token gives the same "one URL per clip" property with less machinery.
- **LRU refreshed on use, cap kept:** a paused clip is not "used", so 256 thumbnails minted while it sits on stage would still evict it.
- **Renderer re-mint only:** the paused-seek case raises no `error`, so a cap would keep producing dead URLs that only the frame watchdog catches, after a visible 1.5 s freeze.
