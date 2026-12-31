# Separate the image viewer's opening scale from its minimum

Superseded in part on 2026-12-31 by `decisions/2026/12/31/image-opening-cap.md`: opening is capped at twice native size; fill remains available explicitly.

## Context
A 240×1100 screenshot filled the width but could not shrink. Scale 1 meant contain for transformed pictures and fill width for scrolling ones, yet both stopped at 1.

## Decision
Compute fit and native size relative to the displayed baseline. Stop at the smaller one, with a step at fit and a fit/fill toggle on 0 and both fit controls. Keep native scrolling for long pictures, filling width for portraits and height for panoramas at the same 2.2 threshold.

## Risks
A comparison shares one transform, so differently shaped pictures cannot both fill exactly. Use the smaller fill on a common axis, otherwise contain both; permit the smaller native scale and up to six times the opening scale. Bound panning by the drawn content rather than magnifying the letterbox margins.

## Alternatives considered
Capping initial enlargement would reduce blur but change the requested full-width opening. Lowering the global minimum would also shrink unrelated previews and allow pictures to disappear.
