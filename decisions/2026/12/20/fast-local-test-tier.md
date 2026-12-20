# A fast local test tier, with CI-only files picked by measured cost per test

## Context

`bun run test` had drifted to 1541 files, ~23.7k tests, 112 s wall and ~525 s CPU on the
shared 16-core box (AGENTS.md still said ~6 s). Several agents running it at once took the
box to a load average of 165. The only split was nine globs typed into the `test` script in
`package.json`, untouched since #258.

## Investigation

One local run with the JSON reporter (ambient load 50-67) plus the per-file times printed
by five CI shards on `main` (quiet runners). Local and CI per-file times agree (median
ratio 1.03), except real git on macOS, which runs up to 7x slower locally. The cost is
concentrated: 201 files hold 88% of the test time. Sorting by file time alone would also
evict `rpc-handlers.test.ts` (1177 tests at 15 ms) and `TaskCard.test.tsx` (209 at 23 ms),
the unit and component core that catches real bugs, so the rule also asks for cost per test.

After the split, on the same files, mainview's test time fell 38% and bun's 59%; CPU for the
whole run fell from ~525 s to ~402 s. Wall time did not follow one for one: mainview is the
critical path, and ~40-50% of its worker time is fixed per-file overhead (vm context setup,
`test-setup.ts`, imports) that no file selection removes. A second run under another agent's
load read every file 1.35-1.7x slower, so absolute timings from this box are not evidence.

## Decision

`test-tiers.ts` (repo root) is the one list. A file is CI-only when it costs ≥ 1 s **and**
averages ≥ 100 ms per test in either measurement (`breaksFastTierBudget`); each entry quotes
the run that broke the budget. 79 files are CI-only (the nine old globs resolve to 14 files),
1476 stay. `bun run test` sets `DEV3_TEST_TIER=fast`; `tierExcludes()` turns the list into
`exclude` entries in all three vitest configs and returns nothing without that flag, so CI,
`test:full`, `test:bun`, `test:cli` and any run that names a file still run everything. The
full file lists are byte-identical to before (610 / 847 / 98), checked with `vitest list`.

`test-tier-reporter.ts` is added through a `configureVitest` plugin hook, so the reporters
vitest resolved (default or agent, github-actions) survive. On GitHub Actions it annotates
fast-tier files over budget and lists, in the step summary, CI-only files that fit again.
It only warns: a timing gate would be red on any loaded runner. Locally it is silent unless
`DEV3_TEST_TIER_AUDIT=1`. `src/bun/__tests__/test-tiers.test.ts` holds the wiring: every
entry exists and has a reason, nothing excludes without the flag, `package.json` and the
workflow carry no `--exclude`, and every config reads the list and the plugin.

## Risks

- A CI-only file that covers changed code is not run by `bun run test`; the agent has to name
  it. The CI shards still gate the merge.
- Core component suites moved by the rule (`TerminalView`, `TaskHeader`, `TaskDiffViewer`,
  `AgentSettingsSection`) lose local feedback. Making them cheaper and returning them beats
  loosening the rule.
- Entries rot as files get faster or slower. The CI audit names both directions.

## Alternatives considered

- **File time alone.** Rejected: evicts the cheapest-per-assertion core suites first.
- **A naming convention (`*.slow.test.ts`) or a directory.** Rejected: renames 79 files
  under parallel agents and breaks every citation of those paths.
- **Failing CI on a budget breach.** Rejected: runner timing varies; warnings cannot flake.
- **Rebalancing the 4/4/1 worker shares.** Modelled, no gain: shifting a worker from bun to
  mainview makes bun the critical path. Left as is
  (`decisions/2026/08/27/cap-total-vitest-worker-count.md`).
