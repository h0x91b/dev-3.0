# Media viewer: annotating is on by default, in a strip outside the picture

## Context
Users never found the media viewer's review comments or its point/box/arrow markers: the comment toggle was one icon among ten in the header, the video's marker mode was a crosshair beside the transport, and the tool picker floated over the picture's corner in black, where it read as part of the screenshot.

## Decision
`TaskImageViewer` keeps one remembered `annotate` flag (localStorage `dev3-media-annotate`, absent = on) separate from `commentMode`, which now only means "the review aside is open". With annotating on, a gesture on an image or a paused video frame places a marker, and the first marker opens the aside. `MediaAnnotateBar` docks between the viewer chrome (or the compare toolbar) and the stage: switch, tools, a live hint, and the Comments toggle that left the header; the video transport lost its crosshair. A ring on the stage says the picture takes markers. Escape still closes the aside first and never switches annotating off, so a reviewer never needs two Escapes to leave the viewer. Ellipses are stored like boxes (`x`/`y` centre, `w`/`h` of the box they are inscribed in), so an older build reads one as a point at its centre.

## Risks
With annotating on, a click on an image places a point instead of zooming, and a click on a paused video frame marks it instead of playing; Space and the transport still play, and switching annotating off brings zoom back. A reviewer who switched it off once does not see it on again until they flip it, but the strip stays visible either way.

## Alternatives considered
Tools as a vertical rail on the stage edge — still over the stage, colliding with the prev chevron and wide images. Tools in the header — the header already carries ten icons (toolbar creep). Keeping comment mode opt-in with a "Did you know?" tip — a tip cannot fix a control nobody sees, and the brief asked for on by default.
