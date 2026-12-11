# GitHub issue mentions in task text: `owner/repo#N`

> Superseded in part on 2026-12-10 by `decisions/2026/12/10/cross-repo-prs-use-github-mention-form.md`: the agent protocol now teaches `owner/repo#N` for a PR in another repo, so agents write the form on purpose. dev3 code still emits none.

## 1. Context

Task text links `<seq:N>` and `<pr:N>` (`decisions/2026/11/05/canonical-task-pr-reference-tokens.md`), but a GitHub issue mention stays plain text. Task briefs cite issues often, and agents already write them in GitHub's own cross-repo form, `owner/repo#N`. dev3 itself reads and writes that form in changelog credits (`Suggested by @x (h0x91b/dev-3.0#N)`, `src/shared/changelog-credits.ts`).

## 2. Investigation

- Method: run the parser over every string in a set of real `tasks.json` boards and read each match, then grep the same text for every looser `x/y#N` the parser rejects. On one such set (about 44,000 strings) `owner/repo#N` was common, bare `#N` was several times more common (seq badges in prose, ranges like `#10-#13`, issue numbers), `issue:N` never appeared, and every parser match was a real mention.
- A board's folder is not always the code's repo. A board can sit on a notes folder whose `origin` is a different, private repo. Any unqualified form (`#N`, `issue:N`) resolved through the project's remote would point at the wrong repo there.
- `GET repos/{owner}/{repo}/issues/{N}` answers for issues and PRs alike (a PR carries `pull_request`, with `merged_at`), so one call serves both. The `/issues/N` web URL redirects to `/pull/N` for a PR, so the link needs no lookup.
- GitHub answers 404 both for a missing number and for a private repo the token cannot see.

## 3. Decision

- **Grammar** (`src/shared/github-refs.ts`): `owner/repo#N` only. The owner follows GitHub's login rules (letters, digits, single inner hyphens, 39 characters at most). A mention glued on its left to a letter or digit in any script, a path, a URL (query included) or an email stays text, as does one followed by a word character or a version tail (`user/repo#1.2.3`). A repo name that ends in a common source or doc extension (`.md`, `.ts`, `.py`, `.go`, `.rs`, `.json`, `.yml` and a few more) is a file path with an anchor (`docs/guide.md#3`), so it stays text: a chip there would send a hover lookup as every signed-in account and open a dead URL. `.js` and `.css` are not on the list, because `vercel/next.js` and `animate-css/animate.css` are real repos. The bare `#N` stays text for the reason the task-ref record gives: it collides with task seqs. `issue:N` is not added: nothing emits it, and its repo would come from the project remote, which is the wrong repo on the boards described above.
- **Rendering**: the same surfaces and the same chip as task refs: `TaskRefText`, task-description markdown, and the terminal (Cmd/Ctrl+click, touch sheet, hover). Inside markdown the link's url is the mention as written, which rides the relative-URL token; only task-text markdown chips it, and only a link whose label is the mention itself, so a hand-written `[setup](docs/a.md#2)` and any link in a PR comment stay what the author wrote. A click opens the `/issues/N` URL in the browser and needs no auth. A card's or sidebar row's own hover preview steps aside while the chip is pointed at, as it does for a task-ref chip (`REF_CHIP_SELECTOR` in `useTerminalPreview`); a chip rendered without its preview carries `data-task-ref-preview="off"` and does not trigger that.
- **Hover** (`src/bun/github-refs.ts`, `previewGitHubRef` RPC): lazy, through the existing 15 s preview cache, one `gh api --hostname github.com repos/o/r/issues/N`.
  - Account order: the board's own account first (its Project Settings pin, else the active gh account). Only a 404 moves on: a board with no pin then tries the other github.com accounts `gh auth status` lists, the login that last answered for that owner first. The card names a login that is not the board's. dev3 had no multi-account gh path before this; it is read-only and lives in `planAccounts`, so it is easy to drop.
  - A pinned board asks only its pin: a pin can separate work and personal identities. A pin gh has no github.com sign-in for (signed out, or an Enterprise account) asks nobody, and the card says so.
  - A 403 is a rate limit or SAML enforcement, not visibility: it stops the walk and shows gh's message. An account whose token cannot be read is skipped. A not-visible answer is cached for 5 minutes, so a dead mention does not re-run gh on every hover.
  - No gh binary: no process runs. gh installed but with no github.com account: each hover runs `gh auth status` again, because only a signed-in status is cached, and no `gh api` call follows. Either way the card says to sign in to gh. In every case the card keeps "Open on GitHub", where the browser has its own sign-in. Logins on the card carry `streamer-private`.
- **No emission or CLI change.** dev3 does not write the form, so no other reader has to parse it.

## 4. Risks

- A two-segment path with a numeric anchor and no listed extension (`notes/todo#3`, `src/app.js#12`) still reads as a mention, and the hover says no account can see it. A deeper path (`src/a/b#1`) never matches.
- A real repo whose name ends in a listed extension (a repo called `x.md`) does not link. "Open on GitHub" from the browser still works by hand.
- A not-visible answer is cached for 5 minutes, so access granted in that window shows only after it expires. A SAML 403 stops the walk, so a second account that is SSO-authorized for that org is not asked; the card shows GitHub's SAML message.
- The fallback sends a lookup to GitHub as a second account. That is visible in that account's org audit log. The pin opt-out exists for this.
- GitHub Enterprise mentions are out of scope: the form carries no host, and github.com is assumed.

## 5. Alternatives considered

- **Bare `#N` against the project's repo**: rejected; wrong repo on boards whose folder is not the code repo, and it collides with seqs.
- **`issue:N` / `issue:<project>/N`**: rejected for now; no emitter, same repo problem.
- **Unauthenticated REST for public repos when gh is missing**: rejected; it would be dev3's only GitHub call outside gh, at 60 requests an hour per IP.
- **A chip only after the backend proves the issue exists** (like path links): rejected; it would cost one GitHub call per mention per render. `<pr:N>` links without checking too.
