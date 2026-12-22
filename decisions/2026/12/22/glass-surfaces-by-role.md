# Glass surfaces by role

## Context

The kanban board, the dark chat and its Inspector let the app gradient through, while the panels next to them did not. The Active Tasks rail read as a black strip beside the chat. The same defect was in the file explorer, diff page, dashboard, settings cards, menus and dialogs, in every theme.

## Investigation

`#root` paints the gradient over the whole window, so each strip came from one opaque wrapper of its own. `.glass-column` and `.glass-header` listed `backdrop-filter` before its prefixed form, and the minifier dropped it, so Chromium never had that blur. Nothing passes behind either surface, so nobody could see the difference.

`backdrop-filter` makes its element the containing block of `position: fixed` children, and hides the page from glass nested inside it. The task context menu opens a fixed submenu inside itself, and an artifact version picker does so inside the dock drawer; both would have moved.

## Decision

`src/mainview/index.css` defines one fill per role: panel, page card, column, header, bar, float and dialog. `tailwind.config.js` exposes the unblurred ones as `bg-glass-panel` and `bg-glass-card`. The roles are listed in DESIGN.md §9.

- Blur only surfaces that content passes behind. The column and header blur is gone.
- Bars and menu hosts (`.glass-host`) carry the glass on `::before`, so fixed and nested menus keep the viewport.
- A dialog's blur is on its full-viewport scrim, for the same reason.
- Bars, menus and dialogs are at least 94% dense. Playwright WebKit paints no backdrop filter, and at 90% the text behind a menu was visible there.
- Light panels and page cards are denser than kanban glass, because quiet text had dropped from 4.6:1 to 3.7:1 at the darkest gradient stop.
- Reduced transparency redefines the fills once and turns blur off.

## Risks

A new panel that adds its own `bg-base` or `bg-raised` wrapper goes flat again; `glass-surfaces.test.ts` checks the tokens, not every component. Extension panels in the dock of a terminal task now sit on the gradient instead of a solid fill, as they already did beside a dark chat. A `.glass-bar` must be positioned and must not scroll its own content.

## Alternatives considered

Making `bg-overlay` and `bg-raised` themselves translucent is a smaller change, but the same tokens fill inputs, sticky footers and extension content. Local fixes per component leave no shared rule for the next panel.
