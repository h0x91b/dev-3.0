# Compare review comments get their own anchor kind

## Context
Review comments in the media viewer were anchored to one file (`image-region`, `video-time`). In A/B compare the reviewer marks both versions at once, so the agent must learn that it was a compare, which markers sit on A and which on B, and where the wipe divider stood.

## Decision
A new `ReviewMediaCompareAnchor` (`kind: "media-compare"`, `src/shared/review.ts`) holds both sides (`a`, `b`: file, caption, own `points`), the layout, the wipe divider, the moment for video, an `excerpt` and one `still`. Marker numbers run across both sides (`nextMarkerNumber` over the whole draft), so "#1 on A, #2 on B" never collides. The prompt writes it as `<compare>` with one `<video side="A">` / `<video side="B">` (or `<image>`) child each. In the viewer, side by side gives each pane its own `ReviewMarkerLayer`; in wipe both layers cover the frame and are clipped with `clip-path` to their side of the divider (`wipeClipPathA` / `wipeClipPath`), which clips hit-testing too, so a press left of the divider can only reach A's layer. Stored markers are matched to a side by `imageId`, so they stay correct after a swap. The still is two marked captures composed side by side (`composeCompareStill`). The divider is recorded when the comment is saved, and opening the comment restores that layout and divider (the viewer owns the divider, `MediaCompareStage` takes it as a controlled `wipe`), so the reviewer sees exactly the view the agent was told about.

## Risks
Builds without this kind show the comment through `excerpt` only (the existing unknown-kind path), without markers. In wipe a marker is drawn clipped to its own side, so moving the divider over a draft marker hides it until the divider moves back, and the saved `divider` is where it stood at save time, not at each placement; with versions of different aspect ratio each side's markers are normalised to that side's own picture box.

## Alternatives considered
An optional `compare` field on the existing `video-time`/`image-region` anchors: older builds would render one side, but which side is "the" anchor is arbitrary when both carry markers, and every consumer would need a second branch anyway. Deciding the wipe side from the press position in one shared layer: needs a second picture box per gesture and still has to route the drag, while clipped layers get it from the browser.
