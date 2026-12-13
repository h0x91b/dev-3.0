# CI checks that external PRs carry a changelog credit

## Context
Contributor credits were optional and often forgotten, so merged external PRs shipped without the `Contributed by` line the Changelog screen shows. Nobody notices at review time, and a PR number is only known after the PR is open.

## Decision
`scripts/check-changelog-credit.ts` runs in the `lint` job of `build.yml` on every pull request to `main`, forks included. A PR by `h0x91b` passes at once. Any other author must add at least one changelog entry (added in the PR's net change, `git diff HEAD^1 HEAD` on the merge commit that `pull_request` checks out) whose credit, read by `parseChangelogCredits`, names the PR author (case-insensitive) and resolves to this PR's URL. The script gets author and number only from the event through `env:`, and runs after the type check, so a missing credit never hides type errors, and only on `pull_request` events.

## Risks
The first CI run of a new external PR fails until the author adds the PR number to the credit. Bots are not exempt. A PR that only edits old entries fails by design. The check trusts the PR author login, not the commit authors. The gate is advisory: under `pull_request` a fork runs its own copy of the script, so it catches honest mistakes rather than enforcing anything. `pull_request_target` would be worse, since it runs fork code with base secrets.

## Alternatives considered
A bot that comments the missing line would not block the merge. Filling the credit in at merge time needs a write token and rewrites the contributor's commit. A separate workflow would need its own branch-protection entry; the `lint` job is already required.
