# Adaptive chat timeline

Superseded on 2026-12-21 by `decisions/2026/12/21/chat-timeline-one-icon-rail.md`: the dots, stage labels and code/metrics markers became one rail of role and step icons; side-by-side pairs at 100rem stay.

## Context

The pane-wide chat kept lines readable but left large gaps beside short blocks on wide displays. The selected design uses that space for related material and keeps the composer docked.

## Investigation

With Session open, the test windows left 816, 1074 and 1906 CSS pixels for the conversation. Streamdown wraps blocks in extra elements during streaming, so a rule for settled paragraphs alone would change their width when the answer finishes.

## Decision

Use the chat container width in `src/mainview/harness/timeline.css`. At 45rem show dots, at 64rem add labels and at 100rem allow pairs. Keep the DOM in reading order and use grid placement in `components/pr-review/reply-layout.css` for lists and code with introductions. Keep tables across all tracks.

## Risks

A short introduction can move sideways when its list or code arrives. The layout depends on Streamdown's wrapper structure, so test both streaming and settled markup on upgrades.

## Alternatives considered

A single narrow column wastes space on desktop. Splitting arbitrary paragraphs across columns breaks reading order, and anchoring short conversations at the bottom moves earlier lines during streaming.
