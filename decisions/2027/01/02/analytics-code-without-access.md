# Publish the analytics code, keep the access apart

## Context

A daily task reports acquisition and retention from GA4. Its tool and hard-won lessons lived on one machine. The repository is public, and the tool holds a token that reads the whole property.

## Decision

`scripts/product-analytics/` and `docs/agents/analytics-guide.md` are in git. The property, streams, control totals and the token source stay in `local.mjs` in a private folder. A hand-installed `analytics.sh` there downloads `origin/main` from GitHub, runs the self-test without access, then starts the code with the folder. The maintainer allowed the newest `main` without a further review. People are linked through unions of unique-user counts, so no identifier is requested.

## Risks

Any commit merged into `main` can read the property and the token the next morning; the merge gate is the only barrier. The scope is read-only. The release segment recognises the app window by its web engine, which a new engine version could rename.

## Alternatives considered

A copy updated by hand after review is safer but drifts from `main`. Running the code of the task's own worktree would give a dirty tree or a branch the keys. Keeping everything local would leave the lessons where the next agent does not look. GA's sequential funnels exist only in an alpha API.
