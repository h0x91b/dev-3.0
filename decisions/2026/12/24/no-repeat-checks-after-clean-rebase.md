# Checks that passed are not repeated after a rebase without overlap

Superseded in part on 2026-12-24 by `decisions/2026/12/24/native-type-check-with-cache.md`: `bun run lint` itself now keeps one run per worktree, and the type check is no longer the most expensive step.

## Context

The local gate asked for lint and the affected suites again after every rebase. `main` moves many
times a day, so every open branch kept repeating checks that had already passed. On 2026-12-24, with
about 14 agents on a 16-core Mac, 12 `tsc` processes ran at once, some for 25-28 minutes, holding
about 35 GB together. The maintainer decided the repeat is not worth it.

## Decision

- After a rebase, checks that passed on the commit stand when the new `main` commits touch none of
  the files the change touches. With shared files or resolved conflicts, rerun what those concern.
- Deleting or renaming a file, or removing, renaming or changing an export, counts as overlap: rerun
  the type check. A file deleted on a branch and newly imported on `main` breaks with no shared file.
- One worktree runs one lint at a time.
- The rule is in `AGENTS.md` "Verification gates", the command in `docs/agents/delivery.md`;
  `src/bun/__tests__/local-verification-policy.test.ts` pins it.

## Risks

- `main` can change an export that the branch uses without touching the branch's files. That shows up
  in CI, which checks the merge with `main` and must be green on the head before the merge.
- "One lint at a time" is a rule for agents here; nothing in `scripts/lint.ts` enforces it yet.

## Alternatives considered

- **Repeat everything after each rebase** (the old rule). Rejected: it repeats CI and starves the box.
- **Repeat only the type check after each rebase.** Rejected: it was the most expensive step.
