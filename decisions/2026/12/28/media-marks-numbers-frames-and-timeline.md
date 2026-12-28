# Media marks: one numbering, one frame, separate timeline buttons

## Context
Two comments on one video frame both showed a pin "1", because the overlay numbered points within a comment and the list numbered comments. Their two timeline diamonds sat on one spot, so only the upper one took a click. The readout rounded 3.999999 s to `0:04.000` while the frame counter said 119, so notes of frame 120 seemed to vanish.

## Decision
- A stored marker shows its comment's number in the list; a comment with several markers adds the marker's own number: `2.1`, `2.2` (`savedMarkText`). The stored `n`, the prompt and the PNG still keep plain `1`, `2`, because each comment travels with its own picture and the text may say `#1`. A draft shows `1`, `2`; as on images, stored markers step aside for it, on a video only on the draft's own frame.
- Once the frame rate is known, the frame is the truth. The readout and comment labels show the start time of the frame on screen, never the rounded playhead. A scrub seeks to the middle of the frame under the pointer, with half a millisecond of tolerance. Before the rate is known it seeks half a millisecond past the pointer.
- `frameAt` floors with half a microsecond of tolerance. Measured in Chromium on a 30 fps H.264 clip: a frame shows from its start rounded to a microsecond (3.333333 s is frame 100, 5.699999 s is still 170). The exception is a keyframe, which shows up to about 20 µs early, so at 3.999999 s the picture is already frame 120. No formula over time can know keyframes; seeking away from frame edges avoids the case.
- The clip's end counts as its last frame (`frameOnScreen`). Older builds stored one frame past it there; `isAtMoment` reads that as the last frame.
- `spreadMarks` keeps timeline marks one button apart, moving each as little as possible.
- The transport and the Annotate strip lay out by their own width (container queries), not the window's: the open comments narrow them.

## Risks
At the end of a clip the readout stops at the last frame's start (`0:05.967 / 0:06.000`). Marks sharing a moment stand a few pixels off their exact time. Before the frame rate is measured the raw playhead is shown.

## Alternatives considered
One diamond with a count that cycles on click: fewer pixels moved, but the notes are no longer separately reachable by keyboard or tooltip. Letters (`2a`): clashes with the `#1` people type. A wider tolerance inside `frameAt`: right for keyframes, wrong for every other frame.
