# Dark Agent chat and reduced transparency

## Context

The built-in conversation shares the Kanban gradient while the transcript scrolls independently. Its cards also share styles with artifacts, which retain their own surfaces.

## Investigation

Playwright WebKit matched neither `(prefers-reduced-transparency: reduce)` nor its negation. Placing the gradient inside the negated query left the entire chat flat in that browser.

## Decision

In `src/mainview/harness/conversation.css`, apply the gradient to the dark conversation and tint its children without backdrop filters. A positive reduce query removes the gradient and supplies a solid raised fill. The Inspector dock beside the chat is translucent too; see `decisions/2026/12/22/glass-surfaces-by-role.md`.

## Risks

A browser that cannot expose the preference shows the default styling. Keep foreground contrast sufficient on the brightest gradient stop and check both engines when changing these fills.

## Alternatives considered

Per-row blur would add compositing work while scrolling over a static gradient. Changing shared surface tokens would also affect dense controls and chart contrast.
