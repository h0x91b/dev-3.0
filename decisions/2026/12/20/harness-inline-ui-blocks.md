# Inline dev3 UI blocks in harness replies

Superseded in part on 2026-12-28 by `decisions/2026/12/28/start-text-says-each-rule-once.md`: `SKILL_INLINE_UI_BLOCKS_HARNESS` is gone.

> Superseded in part on 2026-12-24 by `decisions/2026/12/24/ui-blocks-catalog-always-in-context.md`: the system prompt no longer carries a class cheat sheet, and dev3 keeps the skill's text in the context of a chat whose response style uses blocks.

> Superseded in part on 2026-12-20 by `decisions/2026/12/20/stream-closed-elements-of-ui-blocks.md`: a streaming block now draws its closed top-level elements before the fence closes.

> Extended on 2026-12-23 by `decisions/2026/12/23/inline-media-element.md`: `<media>` is the one embedded element a block may hold. Raw `<img>`, `<video>`, `<audio>` and `<iframe>` are still dropped.

## Context
The user wanted harness agents to answer with dev3's own UI, not only Markdown. The decided form: a fenced block tagged `dev3` holding HTML that uses the UI kit classes (`decisions/2026/12/17/shared-artifact-ui-kit.md`). It is drawn inline where it appears, static for now, and limited to an allowlist. Harness replies are partly attacker-influenced, since the agent reads web pages, and they already show raw HTML as text (`remarkHtmlAsText`). So the block had to be safe by construction rather than filtered after the fact.

## Decision
- **Parse, then build React elements.** `sanitizeBlock` (`src/mainview/harness/inline-blocks/sanitize.ts`) parses the fence with `parse5`, the spec HTML parser that is also under `hast-util-*` (pinned 7.3.0, already in the lockfile). It walks the tree against an allowlist, and `InlineUiBlock` builds the kept nodes with `createElement`. Nothing reaches `innerHTML`, and the tree is never serialized and parsed again, so mutation XSS (`noscript`/`style`/namespace confusion) cannot happen.
- **Allowlist:**
  - Tags: a fixed set. `h1` maps to `h2`, and `h5`/`h6` map to `h4`.
  - Dropped with their content: active, embedded and form elements, plus any non-HTML namespace (`svg`, `math`).
  - Unwrapped, children kept: any other element.
  - Attributes: typed per tag. `href` is `http(s):` only after `new URL`, which folds entity, tab and newline tricks, with userinfo stripped. `mailto:` is out: the desktop shell forwards only `http(s)` from `new-window-open`.
  - Clickable tags can never look like controls. A link or `summary` keeps no class, nor does anything inside it, and a `kbd`, `details` or `summary` inside one is unwrapped (a closed disclosure would hide text the host hint reads), as is a disclosure inside a chip; a link inside a `pill`/`status`/`dot`/`kbd` loses its href. The destination host is drawn after a link (`Run ↗ evil.example`) unless the text spells that ASCII hostname literally, and always for an IDN host: parsing the text with `new URL` would map a Cyrillic lookalike onto the href's punycode and call it a match. Review of the first version showed a block could otherwise draw a believable fake approval card with pill "buttons" to an attacker URL.
  - Text: bidi embedding and isolate controls (U+202A–202E, U+2066–2069) are removed. Table parts outside a `table` are unwrapped, and ref chips count toward the element limit.
  - Classes: per token, against `BLOCK_CLASSES`. The class allowlist is the load-bearing one, because Tailwind utilities and app classes are global, and a free `class="fixed inset-0 z-50"` could draw a fake dialog over the app.
  - Refs: `seq:N`/`pr:N` in text, never in `href`, become the usual `TaskRefLink` chips.
  - Limits: over 24 KB, 2,000 elements or 32 levels deep, or nothing left after sanitizing, the source shows as code instead.
- **Rendering:** a built-in Streamdown renderer for `dev3`, put first in `HarnessReplyMarkdown`'s `codeRenderers` (so the reply code frame skips it). It shows a placeholder while `isIncomplete` and draws once when the fence closes. `dev3` is refused as an extension `harnessMarkdownBlocks` language (`RESERVED_LANGUAGES`).
- **Provenance:** every block carries a faint accent rail on its leading edge and `aria-roledescription="agent block"`, so a card in a reply never reads exactly like app chrome.
- **Look:** `inline-blocks.css` hangs every rule off `.dev3-ui.dev3-block`, reuses the kit's `card`/`pill`/`status`/`dot`, and adds compact display classes. Colours come from `--dev3-*`. Tints and bars use the app's fill tones, because the kit's status tokens are inks and tint to mud in light theme.
- **Teaching:** a ~650-char cheat sheet `SKILL_INLINE_UI_BLOCKS_HARNESS`, only in `renderHarness`, plus the `dev3-ui-blocks` skill (`src/shared/harness-ui-blocks-skill.ts`). The skill lives in `<dev3 home>/harness-skills`, which reaches pi through the turn request's `skillPaths`. `inline-block-catalog.test.ts` renders every recipe through the sanitizer and checks every taught class against `BLOCK_CLASSES`.

## Risks
- The cheat sheet changes the system prompt, so each live harness session pays one uncached prefix on its first turn after the update.
- New block classes must be added in three places: `BLOCK_CLASSES`, `inline-blocks.css` and the skill. The catalog test catches a taught class the renderer would strip, not a CSS rule that is missing.
- The ref chip is a `<button>` inside `.dev3-ui`, where the kit styles bare buttons. `inline-blocks.css` resets the lift for `button[data-task-ref]`.

## Alternatives considered
- **DOMPurify plus `dangerouslySetInnerHTML`:** proven, but it serializes and parses again (the mXSS surface), and class filtering would need hooks anyway.
- **`rehype-raw` plus `rehype-sanitize` for the fence only:** fights the reply's literal-HTML design, and a per-token class allowlist is awkward in a hast-sanitize schema.
- **New kit regions in the artifact `app.css`:** one vocabulary for both, but artifact density is wrong for a chat column, and it widens the change into the starter's own QA. Kept as a follow-up.
- **The skill in `~/.agents/skills`:** Codex and agy read that dir, and would learn a fence their terminals print raw.
