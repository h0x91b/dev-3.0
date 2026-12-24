# Media viewer: annotating is on by default, in a strip outside the picture

> Superseded in part by `decisions/2026/12/24/image-viewer-zoom-while-annotating.md`: zoom works while annotating is on, so switching it off is no longer needed to zoom.

## Context
Users never found the media viewer's review comments or its point/box/arrow markers: the comment toggle was one icon among ten in the header, the video's marker mode was a crosshair beside the transport, and the tool picker floated over the picture's corner in black, where it read as part of the screenshot.

## Decision
`TaskImageViewer` keeps one remembered `annotate` flag (localStorage `dev3-media-annotate`, absent = on) separate from `commentMode`, which now only means "the review aside is open". With annotating on, a gesture on an image or a paused video frame places a marker, and the first marker opens the aside. `MediaAnnotateBar` docks between the viewer chrome (or the compare toolbar) and the stage: switch, tools, a live hint, and the Comments toggle that left the header; the video transport lost its crosshair. A ring on the stage says the picture takes markers. Escape still closes the aside first and never switches annotating off, so a reviewer never needs two Escapes to leave the viewer. Ellipses are stored like boxes (`x`/`y` centre, `w`/`h` of the box they are inscribed in), so an older build reads one as a point at its centre.

Two gestures stay out of the marker's way. On touch the point tool marks on a tap (pointerup with no travel) and leaves one-finger panning to the browser (`touch-action: pan-x pan-y`), so a tall fit-width capture still scrolls; a drag tool, picked on purpose, takes the finger (`touch-action: none`). A clip that was never played and still sits on its first frame (`FRESH_FRAME_TIME`) takes the first click as Play: the frame opens for marking after the first `play`, or as soon as the reviewer asks to mark (a tool key or button, switching annotating on, C, a comment seek).

## Risks
With annotating on, a click on an image places a point instead of zooming, and a click on a paused, already-played video frame marks it instead of playing; Space and the transport still play, and switching annotating off brings zoom back. On touch a box, ellipse or arrow still blocks scrolling over the picture while it is the picked tool. A reviewer who switched annotating off once does not see it on again until they flip it, but the strip stays visible either way.

## Alternatives considered
Tools as a vertical rail on the stage edge — still over the stage, colliding with the prev chevron and wide images. Tools in the header — the header already carries ten icons (toolbar creep). Keeping comment mode opt-in with a "Did you know?" tip — a tip cannot fix a control nobody sees, and the brief asked for on by default. Defaulting annotating off on coarse pointers — fixes touch scrolling but hides the feature on exactly the devices where it is hardest to find. A centred play button over a fresh clip — one more overlay on the picture this change exists to clear.
