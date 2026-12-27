> Superseded in part on 2026-12-27 by `decisions/2026/12/27/text-menu-shows-where-the-answer-comes.md`: what the menu offers besides copying is two tiles with pictures, and both copy actions share a row.

# One text menu for dev3 Agent chat, with automatic copy of a finished selection

## Context

The chat offered one floating `Add comment` chip under a selection in an agent reply (`chat-reply-selection-comments`). The user asked for one menu shown both when a selection finishes and on right-click, with Copy, Copy as Markdown of the selected fragment and the existing comment flow, plus copying a finished selection as plain text by default, switchable in dev3 Agent settings. The whole-message Copy as Markdown is separate and copies the authored source.

## Investigation

- A partial selection cannot be mapped back to the reply's Markdown source: Streamdown renders without source positions, and the body passes through `escapePathEmphasis` first. So the fragment is rebuilt from the live DOM it covers.
- On macOS WebKit, a right-click on an unselected word selects that word *before* `contextmenu` fires (`EventHandler::sendContextMenuEvent`, `shouldSelectOnContextualMenuClick`). Reading the selection in the handler would act on a selection the user never made.
- Programmatic `focus()` on a menu button clears a page selection in WebKit unless the selection sits inside it, and the `execCommand` textarea fallback in `copyTextToClipboard` replaces the selection.
- The transcript scroller mounts after a loading state, so a listener bound to it in an effect never attached (found in browser QA, covered by a test).

## Decision

- `src/mainview/harness/ChatTextMenu.tsx` (`useChatTextMenu`, mounted by `useReplyComments`) owns the menu. It opens beside the end of a finished selection without taking focus, at the cursor on right-click, and with focus on Copy from the keyboard's menu key. A right-click inside the selection keeps it; elsewhere it clears any selection (WebKit's word or an older one) and acts on the clicked block, tinted while the menu is open. Shift+right-click, controls, hidden chrome, tool output, the composer and a streaming reply keep the native menu.
- Every action uses the text read when the menu opened, so a selection lost to focus never changes what is copied or quoted.
- `chat-text-markdown.ts` rebuilds Markdown from the range: marks of enclosing elements, links cut by the selection, list markers with real numbers and nesting, fences with the block's language (a code span for part of one line), table rows under the full header, quotes.
- Plain text keeps the quote serializer (`rangeQuoteText`), now with a table row on one line and its cells tab-separated, as a spreadsheet pastes it; it was one cell per line.
- Chat text roots carry `data-chat-text`: an agent reply (also `data-reply-quote`, so it can be commented on) and the user's own text (copy only).
- Automatic copy (`GlobalSettings.harnessAutoCopySelection`, absent = on) writes once per selection, only after a mouse or Shift+arrow selection inside the chat, never for touch or a selection code made, and never after an explicit copy of the same selection. It uses `copyTextKeepingSelection`, which falls back to answering the `copy` command instead of selecting a textarea. A refused automatic copy is silent; a refused menu copy raises a toast.

## Risks

The DOM rebuild is not byte-exact to the source: escaped Markdown characters come back literal, and inline charts or Mermaid figures are skipped. Overriding right-click removes the native menu's Look Up and Inspect inside chat text; Shift+right-click restores it. Only Chromium was driven; WebKit's word selection is reasoned from its source and covered by a test that simulates it.

## Alternatives considered

Mapping selections to source offsets through remark positions needs position data threaded through Streamdown and breaks on the path-emphasis rewrite. A floating toolbar with icon buttons repeats the chip's problem of having no right-click home. Toasting every automatic copy was rejected as noise; the menu's "Already copied" says it instead.
