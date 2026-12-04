# Attachment paths are found by a span scanner, not one regex

## Context
h0x91b/dev-3.0#2476 reported the image-path regex in `src/mainview/utils/imageAttachments.ts` freezing the renderer. The nested-quantifier form it quoted was already flattened by `/[^\n"'<>]+\.(ext)/` (#2441), but that form and the upload pattern stayed super-linear: every `/` is a new start and every start scans and backtracks to the end of the line.

## Investigation
Measured in Bun: the flat image regex took 1.4 s on a 128 KB slash-heavy line and 9 s on 339 KB; the upload regex took 9 s on 23 KB of repeated `/uploads/upload-1-abcd-` (cubic). JavaScript regexes have no atomic groups or possessive quantifiers, so the greedy "first `/` to last extension" shape cannot be written backtrack-free as one pattern.

## Decision
`collectFromSpans` splits text into maximal runs of path characters (`[^\n"'<>]+`). With greedy matching each run holds at most one match: from its first `/` to its last valid tail. `matchImagePath` and `matchUploadPath` find that with `indexOf`/`lastIndexOf` and sticky or single-shot regexes, O(n) overall. Results are byte-identical to the old regexes; the test suite fuzzes both against them.

## Risks
The scanners encode regex semantics by hand, so a future change to what counts as an attachment must update the scanner and its differential fuzz test together, not just a pattern.

## Alternatives considered
Restricting segments to `[^/]` (the issue's suggestion) removes the exponential case but stays quadratic (each `/` still restarts a scan to the end of the line), stops matching paths with `//`, and leaves the upload pattern's `*`-then-`+` blow-up. Emulating atomic groups with `(?=(...))\1` works but is unreadable and easy to break. Capping input length hides the problem instead of fixing it.
