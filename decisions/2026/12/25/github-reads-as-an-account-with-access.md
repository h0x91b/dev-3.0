# Read a GitHub repository as an account that has access to it

## Context

With two accounts signed in to `gh`, `dev3 pr watch` and `dev3 task create --pr` claimed that an open pull request in a private repository did not exist (issue 3033). `dev3 pr create` runs in the caller's shell and honours its `GH_TOKEN`. The app does not see that environment and read as the active account, which GitHub answers as if the repository were missing.

## Investigation

The refusal comes from `gh repo view`, which finds the repository before the GraphQL read. The backoff of `decisions/2026/10/31/unreachable-repository-backoff.md` covered only the GraphQL answer, so every poll of every worktree asked again and logged again. `readTaskPullRequest` turned every failure into `null`, which callers read as "no pull request".

## Decision

- `src/bun/github-reader.ts` chooses the account for **reads**. An account set in Project Settings is the only one asked. Otherwise the order is: the login the `dev3` command acts as, the one that last read this folder, the active one, the other accounts on the same host. The choice lives in memory, per folder.
- Only a definite refusal (`Could not resolve to a Repository`, an SSO refusal) moves on to the next account. An outage or a timeout does not.
- Creating, pushing and merging never use this order. They name the account that lacked access and say how to choose another (exit 65).
- The CLI sends the login behind a `GH_TOKEN` (`gh api user`), never the token. `pr create` sends the login that opened the pull request, so its watch reads as the same account.
- A repository nobody can see is backed off (5 min doubling to 6 h) per repository and set of accounts, and logged once. A forced read, a new sign-in or a changed project account asks again at once.

## Risks

- A repository opened to an account that is already signed in is noticed by background polls up to 6 h late; Refresh and `dev3 pr watch` ask at once.
- The match is on `gh`'s English text. A miss only means the old behaviour: the error is reported and no other account is tried.
- Read and write accounts can differ, so the app may show a pull request that its Merge button cannot merge. The error says to choose the account in Project Settings.

## Alternatives considered

- Passing the token to the app: it would put a credential on the socket and leave the app without one after a restart.
- Saving the account that worked into the project: it would silently change who creates and merges.
