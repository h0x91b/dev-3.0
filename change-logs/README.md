# Change Logs

Conflict-free changelog for parallel agent workflows. Each change gets its own file.

## Format

**Path:** `change-logs/YYYY/MM/DD/<type>-<short-slug>.md`

The `YYYY/MM/DD` is the **day you write the entry**. Never move it afterwards — not when the PR merges days later, not after review rounds. Which release a change ships in comes from git between `v*` tags (`scripts/release-window.ts`); the path date only groups entries on the Changelog screen, so reviewers should not ask for it to be changed.

**Type prefixes:** `feature-`, `fix-`, `refactor-`, `docs-`, `chore-`

**Optional popover priority (`<type>-<NN>-<slug>`):** the update-ready popover shows only the top few features (`MAX_POPOVER_FEATURES`) and folds the rest into "+N more". Put a two-digit number right after the type — `00` = most prominent, higher = lower — to pick which features win those slots; omit it and the entry sits mid-pack (priority 50). It only reorders `feature-` entries (the slotted list); `fix-`/others just add to a count. The type is still parsed from the first dash, so `feature-00-add-dark-mode` is still a `feature`. Rank honestly (reuse the tips coolness rubric) and give dev-only/internal features a high number so they don't push real features out of the popover.

**Content:** Plain text, 1-3 sentences describing what was done. No frontmatter, no headers.

**Optional `Short:` line (required for `feature-` entries):** the full first sentence is what the Changelog screen shows, but the **update-ready popover** (header "Update" plaque) has room only for a tiny "what's new" preview. Add a `Short:` line — **≤6 words**, no trailing period — that captures the change as a headline. Put it as the **first line**, followed by a blank line, then the normal content. It is stripped before the full title is extracted, so it never affects the Changelog page. On a `feature-` entry it is also the bold headline of its line in the GitHub Release notes.

- **Every `feature-` entry MUST have a `Short:` line** (features lead the popover).
- `fix-` entries: add one when the fix is user-visible enough to headline; otherwise a crude auto-derived short (first few words of the sentence) is used as a fallback.
- `refactor-`/`docs-`/`chore-`: usually skip — they don't surface in the popover.

## Credits

Credit lines stand on their own line at the end of the file and are stripped from the entry text.

- `Suggested by @<login> (h0x91b/dev-3.0#<issue number>)` — the external author of the GitHub issue behind the change.
- `Contributed by @<login> (h0x91b/dev-3.0#<PR number>)` — the author of the pull request, added only when they are an external contributor (not the maintainer `h0x91b`). The ref may be the short `(#<PR number>)` (the repo defaults to `h0x91b/dev-3.0`) or left out only until the PR is open. Login only, never a name or email. CI (the lint job) requires at least one entry added by an external PR to carry this line with the PR number.

## Example

File: `change-logs/2026/02/21/feature-00-add-dark-mode.md`

```
Short: Dark mode toggle

Add dark mode toggle to the settings panel. Uses Tailwind dark: variant with a class-based strategy on <html>.
```
