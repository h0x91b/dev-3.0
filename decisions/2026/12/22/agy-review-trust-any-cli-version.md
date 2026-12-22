# Grant Antigravity review trust for any CLI version

## Context

`decisions/2026/12/17/agy-review-workspace-trust.md` granted session trust only to Antigravity CLI 1.6.0. The CLI ships new releases every few days, so reviewers on 1.6.1 and 1.6.2 got the trust question again for the same safe worktree.

## Decision

`trustedAgyBinary` in `src/bun/agy-workspace-trust.ts` no longer runs `--version`. It still resolves the absolute executable that is launched, and it keeps every workspace check: configuration paths compared to `origin/HEAD`, root instructions compared to the merge base, local and ignored files, generated agy files, and pending setup. The grant stays session-only and applies only to foreign-code launches.

## Risks

A future CLI can discover customizations in a location the check does not list, and dev3 would grant trust without noticing. The maintainer accepted this: a list of exact releases needs a manual update on every release and failed for every release after the first one, and a minimum version would accept those future releases just the same.

## Alternatives considered

A list of approved releases prompts again on each release until someone extends it. A minimum version (for example >= 1.6.0) would accept later releases automatically, but it keeps a version probe of the executable on every foreign launch, and the version says nothing about what the workspace contains, which the workspace checks already judge. The maintainer chose no version gate at all.
