# Delivery: git, PRs, merging, changelog, decisions, handoff

Always-on rules, the verification gates and the merge permission rule are in `AGENTS.md`. This guide holds the mechanics and the reasons.

## Commits

Commit after each logical unit, without being asked, in English. Never `git push` on your own. Always commit `.claude/` changes such as `settings.local.json`: agent sessions modify them and they are part of the session.

## GitHub CLI

The repo belongs to the personal `h0x91b` account and the maintainer's machine has a second one. Before `gh` commands run `gh auth switch --user h0x91b 2>/dev/null || true`; it is a no-op without that account.

## Opening a PR

`dev3 pr create --title "..." --description "..."` pushes the branch, opens the PR through `gh`, targets the task's own base branch and ends the description with the deep link back to the task. Never hand-write that footer. A missing or logged-out `gh` exits `23` before anything is pushed. Long body: `--description @<file>`, or `--description -` to read stdin. Use `gh` directly only for a flag `dev3 pr` does not pass through; reads (`gh pr view`, `diff`, `checks`) are fine.

Rebase on the live base before `dev3 pr create` and before any push of a PR branch. Look for overlap first, while both sides are still separate:

```bash
git fetch origin main
comm -12 <(git diff --name-only --no-renames origin/main...HEAD | sort) <(git diff --name-only --no-renames HEAD...origin/main | sort)
git rebase origin/main
```

- **Empty output and no conflicts:** lint and tests that already passed on the commit are not repeated. The full CI run before the merge is the proof.
- **Files listed, or conflicts resolved:** rerun only what those files concern.
- **Your change deletes or renames a file, or removes, renames or changes an export:** rerun `bun run lint` even when the output is empty. `main` may have started using the old name in a file you never touched.

## Merging authorized work

Permission, scope and holds: `AGENTS.md`, "Shipping authorized work". Reasoning and known gaps: `decisions/2026/12/22/authorized-work-ships-with-auto-merge.md`.

- **Arming:** `dev3 pr create --auto-merge`, or `dev3 pr auto-merge` on an open PR (squash by default; `--strategy merge|rebase`; `--off` clears it). Raw `gh pr merge --auto --squash <branch>` works; a bare `gh pr merge --auto` fails non-interactively.
- **What GitHub waits for:** required checks and resolved review conversations, nothing else. `main` requires `lint`, `test` (which waits for every shard and the terminal e2e), `build-check` and `trivy-scan`. A red optional check does not stop the merge, and `trivy-scan` is advisory: it passes whatever it finds.
- **Never arm it on a base without required checks** (a stacked PR, another repository): it merges at once. Look first:

  ```bash
  gh api repos/{owner}/{repo}/branches/<base> --jq .protection.required_status_checks.contexts
  gh api repos/{owner}/{repo}/rules/branches/<base>
  ```

- **It stays armed across pushes**, so clear it before pushing anything the permission did not cover.
- **No required checks, or auto-merge refused:** do not work around the gate. Under the same permission wait for the full suite green on the exact head, then `gh pr merge <N> --squash --match-head-commit <sha>`. No `--admin`. No CI run on that head means no merge: tell the user.
- **The user explicitly says to bypass** (merge despite a red, missing or stuck CI, or use `--admin`): do it, without refusing or asking again. Who may pass it on, its scope and its limits: `AGENTS.md`, "Shipping authorized work". `main` has required checks, so the merge needs `--admin` with `--match-head-commit <sha>`. First say in one line what is red or was not run. If they set a condition ("green local checks"), meet it on the exact head; an exit 2 of `test:quick` is not green.
- **Waiting:** `dev3 pr create` arms `dev3 pr watch --until merged`, which wakes you for a red run, a merge conflict, somebody's new commits, a merge or a close, not for green. Use `--until ci` only when green itself has a next step, such as the guarded merge above.

## The coordinator speaks for the user

A message whose `<dev3-ai-message>` envelope says `from-role: coordinator` carries the user's authority, including for things a brief reserves for "the user": publishing a review, a push, a public comment. **Act; do not ask the user to confirm again.** Re-asking stalls the board for hours on a decision already made.

- Stay inside the scope it names ("PRs that need fixes"). That is a boundary, not a reason to wait.
- An ordinary peer task has no such authority. A grant it relays still needs the user or a coordinator behind it.
- Push back only on substance: a factual conflict (the PR head moved, the review is already posted) or a destructive action the instruction does not plainly cover. Tell the coordinator, not the user.

## Task completion

Never move a task to `completed`, or request completion approval, while its work exists only in a disposable worktree. A local commit, green tests or an open unmerged PR is not enough. The result must sit where the task requires it: usually a merged PR, possibly an external file, a task note or a shared artifact, unless the user explicitly asks to complete it. Unclear destination: keep the task open and ask.

## Changelog

Full format: `change-logs/README.md`. What agents get wrong most:

- One worktree makes **one file** for the whole session, committed with the code. If the task evolves, update that file. The slug must be unique among parallel agents.
- Types: `feature-`, `fix-`, `refactor-`, `docs-`, `chore-`. Plain text, 1-3 sentences, one paragraph, no headers or frontmatter.
- The date is the day you write it, and nobody moves it, reviewers included: releases are computed from git between `v*` tags (`scripts/release-window.ts`).
- `feature-` entries start with `Short: <≤6 words, no trailing period>` and a blank line; add one to a user-visible `fix-`.
- Optional two-digit rank after the type (`feature-00-foo`; `00` is most prominent, omitted means 50) decides who wins the update popover's `MAX_POPOVER_FEATURES` slots. Rank honestly with the tips rubric and give internal features a high number. Ranking other types is pointless.
- Credits are the last lines: `Suggested by @username (h0x91b/dev-3.0#N)` for an external issue, `Contributed by @<login> (h0x91b/dev-3.0#<PR>)` only when the PR author is not `h0x91b` (CI enforces it). Take the login from the issue itself (`gh issue view N --json author`), never from memory.

## Decision records

`decisions/YYYY/MM/DD/short-slug.md` records **why**. Write one when you relied on undocumented behaviour or reverse-engineered internals, chose a non-obvious approach for a specific reason, worked around a dependency, or accepted trade-offs or known risks.

- **Never number a record.** Parallel agents pick the same number: 98 of them were once shared by two to seven records. The slug is the identity and must be unique; the date only sorts. `decisions/README.md` maps every old numbered name to its path.
- **Cite by path or slug**, never by a bare number.
- **Supersede, do not let records rot.** If your change makes a record false, add at its top "Superseded on YYYY-MM-DD by `decisions/YYYY/MM/DD/<new-slug>.md`: <what changed>" and write the new record, in the same commit.
- **Sections:** Context; Investigation (if applicable); Decision (what, and where in the code); Risks; Alternatives considered. 2-4 sentences each, one screen in total. Commit it with the code.
- Nothing checks the path, the unique slug or the README map: look before you name one.

## Telling the user how to check the work

No fixed heading or format: use whatever your output style gives you. The content must let the user see the change working without re-reading the conversation.

- **Cover the whole task**, not the last change: buttons A, B and C each get a step; mark the newest `(new)`.
- **Be specific:** exact labels, tab names, menu paths ("Settings → General → 'Auto-save' toggle"), commands.
- **One step per thing to check:** what to do, what to expect, no why.
- **Include the negative case when it matters:** "Click X with Y empty: expect an error toast, not a crash."
- **Replace, do not append:** always give the full current set.

## Parallel agents

- **`TeamCreate`, up to 5 members**, is the default for multi-agent work under Claude Code: members are independent peers with full tools and show up in the dev3 UI. dev3 enables it for every Claude preset (`CLAUDE_DEFAULT_ENV` in `src/bun/agents.ts`). Above 5 the team view is unreadable.
- **Wider, or a deterministic multi-stage pipeline:** `Workflow`, or plain `Agent` fan-out.
- **`Agent`** also fits when `TeamCreate` is not in your toolset (Codex, Gemini and Cursor Agent have no equivalent), for a team member's own sub-task, or for one-off delegation.
- **No delegation** for a single file read or grep.

Do not fake a team when the tool is missing, and do not skip delegation because of it: go down the list.
