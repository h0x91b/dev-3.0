# Harness reply code frames go through Streamdown's `pre`, tables through `table`

## Context
Mockup C gives every fence in an agent's reply a header with the language and a Copy button, and every table a framed, full-width sheet. The PR review and task-description Markdown share `MarkdownContent` and must keep their look.

## Investigation
Streamdown's own code controls (`controls.code.copy`) render an icon-only button as a sticky overlay with negative margins, call `navigator.clipboard` with no fallback (absent over plain-http remote mode), are disabled while a reply streams, and swallow failures. Its default `pre` component only clones its child with `data-block="true"`; the internal `code` component reads that prop to tell a fence from inline code, and also dispatches extension renderers by language.

## Decision
- `MarkdownContent` takes `codeFrames` (only `HarnessReplyMarkdown` sets it). It installs `replyCodePre` (`src/mainview/components/pr-review/reply-blocks.tsx`), which reproduces the `data-block` clone and wraps the result in `ReplyCodeFrame`; fences whose language is in the `codeRenderers` list stay frameless, and `PlainCodeBlock` (the end of an extension chain, `harness-slots/markdown-blocks.tsx`) wraps itself in the same frame. Copy uses `copyTextToClipboard`, with an execCommand fallback.
- The same flag installs `ReplyTable`, which replaces Streamdown's table wrapper. It measures overflow with a `ResizeObserver`: an overflowing scroller gets `tabIndex=0`, `role="region"` and a label, because WebKit does not make scroll containers keyboard-focusable, plus a fade mask on the side that hides columns. The mask clips the element's own outline, so the focus ring is drawn on the outer frame through `:has()`.
- Styles live under `.dev3-reply-md` in `TaskDiffViewer.css`; Streamdown's header inside a frame is hidden.

## Risks
- If a Streamdown upgrade stops reading `data-block` from the `pre` clone, every reply fence renders as inline code. `reply-blocks.test.tsx` fails if that happens.
- The `table` override drops Streamdown's table controls in replies; they were already off (`controls={false}`).

## Alternatives considered
- **Streamdown's built-in controls restyled with CSS:** rejected for the clipboard, streaming and overlay problems above.
- **Replacing the `code` component:** it would have to duplicate inline-vs-block detection and the extension renderer dispatch.
- **Always `tabIndex=0` on table scrollers:** adds a tab stop to every table, including the ones that fit.
