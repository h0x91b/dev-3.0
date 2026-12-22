# Inspector dock glass beside the dark Agent chat

> Superseded on 2026-12-22 by `decisions/2026/12/22/glass-surfaces-by-role.md`: the dock uses the shared panel and bar roles in every theme and for terminal tasks too.

## Context

After the chat gained its gradient glass, the right Inspector (`TaskDock`) still painted an opaque `bg-raised`, and Session tinted that solid fill and drew dark `bg-base/50` wells on it. The panel read flat next to the chat.

## Investigation

`#root` already paints the board's 115° gradient across the viewport, and every ancestor between it and the dock is transparent. Only the dock's own fill hid it. The chat paints its own copy of the gradient over its box. At the seam both resolve to nearly the same colour, so no shared wrapper is needed.

## Decision

`src/mainview/harness/conversation.css` gives `.harness-dock` a 30% `--glass-header-rgb` tint, makes `.harness-dock-bar` transparent and fills `.harness-session-card` with the chat's glass card colour. A drawer covering the transcript uses the column glass colour at 90% with blur inside `@supports`, otherwise solid raised. Playwright WebKit paints no backdrop filter at all, and the Kanban 70% let the transcript read through there. `-webkit-backdrop-filter` is listed first because the minifier drops an unprefixed declaration that precedes the prefixed one, which left Chromium without blur. Reduced transparency restores the solid surfaces. `TaskDock` adds the classes only for the dev3 dock and for drawers, which always sit over an Agent chat.

## Risks

Dock panels that assumed an opaque parent now sit over the gradient. Session, tool items and output keep AA contrast at the brightest stop. A panel with its own transparent page, such as an artifact iframe, would show the backdrop.

## Alternatives considered

Moving the gradient onto a wrapper around chat and dock would change the approved chat pixels. A blurred docked dock blurs only a smooth gradient and adds compositing cost for no visible gain.
