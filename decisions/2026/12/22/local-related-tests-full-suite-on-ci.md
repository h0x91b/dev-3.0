# Lint and related tests locally, the full suite only on GitHub Actions

Superseded in part on 2026-12-22 by `decisions/2026/12/22/authorized-work-ships-with-auto-merge.md`: auto-merge on authorized work is armed while CI runs, not after it is green. The full suite must still be green on the head before the merge.

Superseded in part on 2026-12-24 by `decisions/2026/12/24/no-repeat-checks-after-clean-rebase.md`: lint and affected suites are repeated after a rebase only when the new `main` commits overlap the change.

Superseded in part on 2026-12-24 by `decisions/2026/12/24/quick-local-tests-only.md`: the local tests are now `bun run test:quick` alone. Contract and CI-only files are no longer run locally by path.

## Context

`AGENTS.md` required the whole fast tier (`bun run test`: ~1480 files, ~400 s of CPU) before
every PR and again after every rebase, on top of the suites around the change. `CONTRIBUTING.md`
and the PR template still asked for `bun run test:full`, which `AGENTS.md` forbade. Many agents
share one box and one test CPU budget, so parallel tasks spent their time queued behind each
other's blanket runs, only for CI to run the same files again. The maintainer decided on
2026-12-22 to keep development parallel and leave the full suite to CI.

## Investigation

`.github/workflows/build.yml` runs on every pull request into `main`, with no path filter: all
three vitest configs, five shards, no tier flag, so CI-only files are included. The required
`test` context waits for every shard and the live terminal e2e, and branch protection also
requires `lint`, `build-check` and `trivy-scan`. No git hook, project script, Claude hook or CLI
command starts a local suite, and the prompts dev3 ships never asked for one:
`DEFAULT_REVIEW_PROMPT` already says "the type-check and the tests around the change".

## Decision

- **Locally, before a push or a PR, and again after a rebase:** `bun run lint` plus the affected
  suites: siblings, related CI-only files by path, contract tests, and isolated headless QA for a
  visible surface.
- **On GitHub Actions, before merging or enabling auto-merge:** the full suite green for the PR's
  current head SHA. It is not a condition for opening the PR, since the PR is what starts it.
- `AGENTS.md` "Verification gates" holds the rule; `/verify-changes`, `CONTRIBUTING.md` and the
  PR template follow it. `src/bun/__tests__/local-verification-policy.test.ts` fails if a blanket
  run returns to a gate or a shipped prompt, or if CI stops running a config the policy relies on.

Nothing else moves: the commands, the tier list, the worker cap, the queue, every test and CI
gate, and who may authorize auto-merge are unchanged.

## Risks

- A regression outside the affected set shows up on the PR instead of locally: one more push.
- "Affected" is a judgment. The skill gives a search recipe, not a guarantee; CI is the backstop.
- CI tests GitHub's merge of the head with `main` at the time of the run, and branch protection is
  not strict, so two green PRs can still conflict semantically once both merge. Not new.
- A stacked PR (base other than `main`) gets no `build.yml` run until it is retargeted.

## Alternatives considered

- **Keep the fast tier as the pre-PR gate.** Rejected: it repeats CI and serializes agents.
- **`vitest --changed` or `related` as the gate.** Rejected: it follows imports only, so it misses
  tests that read docs, workflows or fixtures as data, and a shared module selects most of the suite.
- **Delete the blanket commands.** Rejected: they stay useful for a deliberate manual run.
