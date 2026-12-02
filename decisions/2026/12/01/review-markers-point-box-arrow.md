# Numbered point, box and arrow markers on images and video frames

## Context
`decisions/2026/11/28/video-frame-spots-and-held-frame-step.md` gave paused video frames numbered crosshair spots. Reviewers also wanted to outline an area or point an arrow at something, and to do the same on still images, which only had one dragged region per comment.

## Decision
The spot became a typed marker (`ReviewMarker` in `src/shared/review.ts`): the same `points` array, plus an optional `kind` (`point` | `box` | `arrow`) and `w`/`h` (box) or `fx`/`fy` (arrow tail). `x`/`y` is always the place the marker is about (a point's spot, a box's centre, an arrow's tip), so older builds, which read every entry as a point, still mark the right place, and a record with no `kind` is a point. `image-region` anchors gained the same optional `points` and `still`, and their region is the markers' padded bounding box (`markerBounds`), which is all an older build draws. One layer (`ReviewMarkerLayer.tsx`) draws and edits markers on both surfaces; `frame-still.ts` draws all three kinds into the PNG for the agent (`captureImageStill` for images, which are already data URLs). The prompt writes `<point>`, `<box left top width height>` and `<arrow from to>` inside the `<image>`/`<video>`. The tool picker floats top-left on the stage only while marking, with P/B/A keys that also switch marking on. Deletion stays select-the-number then Delete/Backspace or ×; Escape first clears a selection. Numbers keep the lowest-free rule: never renumbered, so "#3" in typed text keeps its meaning.

Focus: the composer autofocuses when a draft opens, which would swallow P/B/A (and M opens it before any marker exists). So adding or removing a marker, or starting marking, hands focus back to the viewer dialog (`focusStage` in `TaskImageViewer.tsx`, run in an effect after the composer's autofocus). Typing a comment is one click into the field; while it has focus every letter is text.

## Risks
Only draft markers are editable; a stored comment's markers can only be removed by deleting the comment. In the image viewer the old free region drag is gone (a click makes a point, a box is the drag); the file preview still uses the region picker. A box or arrow dragged under 6 px becomes a point.

## Alternatives considered
Renumbering after a deletion: breaks references already typed. A new `markers` field next to `points`: older builds would draw nothing for boxes and arrows. Inferring the kind from the gesture (click = point, drag = box, no picker): an arrow then needs a hidden modifier and the three types the user asked for are not discoverable. Three permanent buttons in the video transport bar: grows a budgeted toolbar and does nothing for still images. For the focus clash: dropping autofocus (M on video still opens the composer focused through its shared component), or letting tool keys fire inside an empty composer (breaks the moment text is typed).
