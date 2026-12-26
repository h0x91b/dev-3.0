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

## Amended 2026-12-26: Actions cannot run at all

The maintainer decided that his own order to merge is enough when no GitHub Actions run can start (billing or an outage) and the local lint and tests are green on the exact head. The merge still uses `--match-head-commit`, and the agent says that CI did not run. A red or pending run is not this case, and a coordinator's word is not enough. `main` has required checks that never report during an outage, so in this repository he also allowed `--admin` for this one case, only on his direct word for that very PR number. The protocol shipped to other projects keeps "never `--admin`".
