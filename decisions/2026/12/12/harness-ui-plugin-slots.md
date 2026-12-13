# Harness UI-tier plugin slots (H5a)

## Context

The own-harness design (`decisions/2026/12/09/own-harness-design.md` § Plugin tiers) promised a UI tier for
extensions: `harnessMarkdownBlocks`, `harnessToolRenderers` and `harnessPanels`, data-shaped, under honest full
trust, and never the composer's send path, approvals, `ask_user` answers, secret prompts or the account/model pickers.
`commands` (API 1.2.0, `decisions/2026/12/09/public-command-contract.md`) is the template for opening a slot.

## Decision

- **Contract** in `src/mainview/harness-slots/public.ts`; registries in `registry.ts`. Each `register` copies only the
  public fields and checks them (`toMarkdownBlockItem`, `toToolRendererItem`, `toPanelItem`); a `builtin:` id needs a
  built-in context. Manifest kinds of the same names, each a list of `{ id }`, since API **1.3.0** (minor bump:
  additive); the runtime guard's `declared` map covers them.
- **Markdown blocks** are Streamdown `plugins.renderers`, built per language by `useHarnessCodeRenderers`
  (`markdown-blocks.tsx`) and passed only from `HarnessReplyMarkdown`. Renderers of a language form a chain: null, a
  throw or a crash passes the block on; the end is Streamdown's `CodeBlock` with the reply's settings. Mermaid stays off
  in replies. `block.Markdown` is the host's reply renderer with extension blocks off (no recursion).
- **Tool renderers**: `ToolCardChain` (`tool-renderers.tsx`) replaces `ToolCard` in `HarnessConversationView` only,
  never in `HarnessApproval`. `render(call, next)`, where `next()` ends at the host card; null, a throw or a crash fall
  back to `next()`, so a call never vanishes. `ask_user` is refused at `register`, and the view checks for a question
  before the chain anyway.
- **Panels**: a required built-in plugin (`panels.tsx`, `builtin:harness-slots`) mirrors each `harnessPanels` entry
  into `taskPanels` (a dock tab, ordered after dev3's own) and `commands` (`<id>#open`, "Open ‹title›" in every locale,
  shown only when `CommandWhenContext.harnessTask` and the panel's `when` say yes). The tab gets a frozen copy of the
  stored transcript and `running`, read through its own `useHarnessConversation`, never the composer, question or
  approval. A crashed panel closes its tab. Placement was ruled by `/ux-principal`: dock tab, palette-only entry, no
  header button, no auto-open.
- **Trust, documented**: data handed over is deep-frozen copies. The host's sanitisation (click-to-load images, link
  checks) applies to what the host draws (`block.Markdown`, `next()`); an extension drawing its own markup from agent
  text bypasses it, and `docs/extensions.md` says so. The consent dialog names conversation access.

## Risks

- `render` is a plain function called during a host render, so a hook inside it breaks on a chain change; the docs
  forbid it. A component would avoid that but cannot signal "pass" (null) to the host.
- Streamdown matches a fence's language exactly, so ` ```CSV ` does not reach a `csv` renderer.
- Full trust: an extension can still reach past the contract (DOM, globals). The opaque-origin realm stays the upgrade
  path (`decisions/2026/12/09/extensions-run-with-honest-full-trust.md`).

## Alternatives considered

- Panels as a strip above the composer or a column inside the conversation view: rejected by the UX ruling (send-path
  crowding, a new surface for what the dock already is).
- Letting extensions register into `taskPanels` directly: rejected; it would open the dock to every task and skip the
  dev3-task gate and the frozen-data contract.
- Tool renderers in the approval card too: rejected; approvals are never a slot.
