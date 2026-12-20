# Harness reply syntax colours: lowlight behind Streamdown's code-highlighter plugin

## Context
Mockup C colours code in an agent's reply (violet keywords, teal strings, muted comments). Streamdown 2.5 highlights only through a `plugins.code` (`CodeHighlighterPlugin`), normally `@streamdown/code` with shiki, whose themes carry their own hex colours.

## Investigation
The renderer already ships lowlight with every highlight.js grammar in the main chunk: `FilePreviewModal` is imported statically by `App.tsx` and pulls `@git-diff-view/core` through `file-preview-syntax.ts` (verified in the built `index-*.js`). shiki in `node_modules` is not in `bun.lock`. Streamdown renders whatever tokens the plugin returns, putting `token.color` in `--sdm-c`, so a colour can be `rgb(var(--syntax-keyword))`.

## Decision
`replyCodeHighlighter` (`src/mainview/components/pr-review/reply-syntax.ts`) implements `CodeHighlighterPlugin` on `highlighter.getAST` and maps hljs classes to roles coloured by the `--syntax-*` tokens in `index.css`. `MarkdownContent` passes it only with `codeFrames` (agent replies). `name: "shiki"` is required by the interface type, not a claim about the engine. Unknown languages, blocks past the file preview's size caps and engine errors return plain lines, never null: Streamdown 2.5's `HighlightedCodeBlockBody` only sets its state when the plugin returns a result, so null keeps the first body it drew and a streamed fence would stop growing. The cache is bounded by the characters it holds (256 KB), because a streamed block passes through hundreds of growing prefixes. `hljs-attr` is not coloured: highlight.js gives it to TS parameter names and object keys alike.

## Risks
Streamdown applies the result in an effect inside a lazy chunk, so a block can paint plain for a frame before its colours. A Streamdown major that changes the plugin contract breaks this file; the component test in `reply-syntax.test.tsx` goes through the real Streamdown and would fail.

## Alternatives considered
`@streamdown/code` + shiki: a new dependency, a grammar chunk per language and theme hex to override. Drawing our own token body in `ReplyCodeFrame`: full control, but it duplicates Streamdown's line layout and streaming handling.
