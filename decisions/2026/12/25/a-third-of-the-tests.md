# Keep about a third of the tests, and keep it that way

## Context

On 2026-12-25 the suite had 1,895 files, 464,030 lines and 30,306 tests against 491,000 lines of product code.
In six weeks and 1,846 pull request runs, 53 of those files ever failed. 113 red runs with readable names
split into: 44 flakes or a red `main`, 27 tests that had to follow an intended change, 26 hygiene guards,
6 unclear, and 10 real product mistakes, which were 8 bugs. Mistakes fixed before a push are not in that
count, so it is a lower bound. The maintainer ordered the suite cut to a third or less.

## Decision

- A test survives only when its failure means lost or wrong data, a wrong target, a leaked secret, an
  unapproved action, a leaked process, a bill, or a main flow that stops working. One test per main flow.
- Gone: wording, class names, markup, order on screen, constants, getters, types, mock-call-only tests
  whose call is not the effect, copies at another level, permutation tables, source and doc scans, tests of
  scripts, prototypes and test tooling. Contrast and import boundaries stay.
- New work: a fix gets one test, a feature a handful, a refactor none (`AGENTS.md`, "Tests").
- `scripts/pr-test-report.ts` prints tests added against removed on every PR and warns on a large surplus.
  It never blocks: a hard cap would push people to merge unrelated checks into one test.
- The size budget of `docs/ux` is now a warning in the same report. It reddened 15 runs and no user was
  ever affected. The cap on the agent protocol text stays a test, because that text costs every user tokens.

## Risks

- Small visual flaws and wording slips now reach review instead of CI.
- A rare edge case of a surviving flow can break unnoticed. Each area was checked by putting back about ten
  real bugs from its recent fixes; the pull requests name what is no longer caught.

## Alternatives considered

- **Move slow tests to CI only.** Done before this. It made the local run shorter, not the upkeep: every
  intended change still had to be repeated in its tests.
- **A hard cap on the test count.** Rejected for now; the report shows first whether prose is enough.
