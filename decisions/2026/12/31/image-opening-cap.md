# Limit initial image enlargement, not zoom

## Context
A 240×1100 image opened 1126 CSS pixels wide on a 1280×800 display. The owner preferred the less blurred 480-pixel preview.

## Decision
Use at most two CSS pixels per source pixel along each axis on opening, independently of display density. The first 0 or fit button from a capped long image fills its short side. Keep the existing zoom bounds and use the smaller opening scale for a synchronized comparison.

## Risks
At device pixel ratio 2, one source pixel spans four physical pixels along each axis at the cap. This preserves the approved apparent size, not physical pixel matching.

## Alternatives considered
Dividing the limit by device pixel ratio would halve the apparent size on Retina. Capping manual zoom would block inspection again.
