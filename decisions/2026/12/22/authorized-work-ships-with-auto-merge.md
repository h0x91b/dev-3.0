# Authorized work ships with auto-merge armed while CI is still running

## Context

Agents that already had the user's word to ship opened the PR, waited for green, spent a turn on it
and only then merged or armed auto-merge, sometimes after asking again. On 2026-12-22 the maintainer
decided that one explicit word is enough and GitHub should do the waiting. `AGENTS.md` said the
opposite: the full suite had to be green "before merging or enabling auto-merge".

## Investigation

- **`main`** (read through the API): required contexts `lint`, `test`, `build-check`, `trivy-scan`,
  pinned to GitHub Actions; `strict: false`; conversation resolution required; `enforce_admins` off;
  no rulesets. `test` runs with `if: always()` and fails on any missing, duplicate or red shard and
  on a red or cancelled terminal e2e.
- **Arming early works here:** <pr:2885> was armed at 13:15:18 with `Build` unfinished; the run ended
  at 13:15:32 and GitHub merged at 13:15:38.
- **It is unsafe without required checks.** `gh pr merge --auto` merges on the spot when GitHub calls
  the PR `CLEAN`, `HAS_HOOKS` or `UNSTABLE` (`isImmediatelyMergeable`, gh 2.97.0), and `UNSTABLE`
  covers optional checks that are pending or red.
- **`dev3 pr watch --until merged`** already reports a red run once per head, a merge and a close, and
  stays silent on green. `dev3 pr create` arms it. `ci` and `ci,merged` also wake the agent on green.

## Decision

- **Rule:** an explicit word to ship or merge, from the user or a coordinator, arms auto-merge at once
  on a base with required checks:
  `dev3 pr create --auto-merge`, or `dev3 pr auto-merge` on an open PR. Opening or pushing a PR is not
  that word, a hold wins, and another PR needs its own.
- **Fallback:** when the base has no required checks, that is unknown, or auto-merge is refused, wait for green on the exact
  head, then `gh pr merge --squash --match-head-commit <SHA>`. Never `--admin`.
- **Where:** `SKILL_MERGE_GRANT` (`src/shared/agent-skill-content.ts`) in every protocol body;
  `COORDINATOR_PROMPT`; `ask-dev3`; `AGENTS.md`. Prompts, CLI hints and the red-CI message recommend
  the merge watch instead of a CI watch.
- **Unchanged:** the CLI arms nothing without its flag. Branch protection, workflows, fork approvals and
  the local gates stay as they are.

The wording is paid for by cuts elsewhere, so neither the Windows body cap nor the coordinator cap moved.
`src/bun/__tests__/auto-merge-policy.test.ts` pins the rule in every shipped body.

## Risks

- Only required checks hold the merge. A red or unfinished optional workflow (`bifrost-smoke.yml`) does not.
- `trivy-scan` is required but advisory: `exit-code: '0'` plus `continue-on-error` make it pass whatever it finds.
- `test` accepts a skipped terminal e2e with a warning. Nothing skips it today.
- `strict: false`: two PRs green apart can break `main` together.
- Auto-merge stays armed across pushes, so later commits ship under the first word unless it is cleared.
- The CLI does not check the base for required checks, so the caution lives in prose,
  including the prompt behind the "PR + auto-merge" button.
- The merge watch does not report a merge conflict or an unresolved conversation: such a PR waits silently.
- A coordinator prompt overridden in Settings keeps its old text.

## Alternatives considered

- **Arm after green.** Rejected: it costs a turn and adds nothing where checks are required.
- **Make `dev3 pr create` arm it by default.** Rejected: opening a PR is not permission to merge.
- **Refuse `--auto-merge` in the CLI on an unprotected base.** Left as a follow-up: it changes a public command.

## Amended 2026-12-26: the user's explicit word bypasses CI

The rule above banned `--admin` and any merge without green CI, with no exception. A user whose Actions credits had run out told a coordinator to merge on green local checks. The coordinator passed it on, and added that dev3's rules do not let agents do it. The maintainer decided that the user has full permission.

- **The default stays:** green CI on the exact head, no `--admin`. An order to merge is not an order to bypass.
- **An explicit word to bypass is carried out**, not refused and not asked about again. The agent says what is red or was not run.
- **Scope:** what the user named, a PR or a standing word for a project or a period, until it ends.
- **Who:** the user, or a coordinator quoting the user with the scope. A coordinator never originates one, and an ordinary peer cannot pass it on.
- **Limits:** the head stays pinned with `--match-head-commit`, branch protection is not edited, and the base is not force-pushed.

This holds in the protocol shipped to every project. The risk is a coordinator misquoting the user; the quote with its scope is what makes that visible.
