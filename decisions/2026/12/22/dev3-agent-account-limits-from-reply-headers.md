# dev3 Agent account limits come from reply headers and show in the composer

> **Superseded in part on 2026-12-28** by [one-usage-figure-per-subscription](../28/one-usage-figure-per-subscription.md): the header, its menu and the terminal
> agents' Auto do count these readings now, where the ids prove that both logins spend one subscription.

## Context

The header's limit gauge reads Claude Code's status line and Codex session files. A dev3 Agent chat writes neither, so its account's 5-hour and 7-day limits showed nowhere.

## Investigation

Claude answers a subscription request with `anthropic-ratelimit-unified-{5h,7d}-utilization` (a 0 to 1 share) and `-reset` (unix seconds). The names were read from the Claude Code binary and the values checked on a live dev3 Agent turn. An API key gets none. ChatGPT's windows are recorded too; this meter shows Claude's only. `dev3 stats limits` still lists the terminal agents only.

## Decision

The readings are those `src/bun/harness/usage-readings.ts` keeps per account for Auto (`dev3-auto-account-by-usage`), its Claude part only: one recorder and one file serve both. `src/bun/harness/account-limits.ts` reads them for `AgentRateLimitsReport.dev3Agent`, apart from `snapshots`: their account ids belong to another registry, and the terminal agents' routing must not count them. A new reading or a sign-in change pushes the report at once (`pushDev3AgentLimits`). `ComposerUsageMeter.tsx` shows it, since the chat's account, not the project's, decides which limits matter. A subagent's worker passes its readings on too, for the account its role runs on. The rate-limit tracking setting covers both. With tracking off, the monitor drops its cached report at the next read, so Auto account routing and task keep-alive no longer act on figures from before the switch.

## Risks

The headers are undocumented. If they change, the reading disappears. A reading is as old as the account's last dev3 Agent reply, subagents included, so the panel shows its age. A sign-in change to any provider of the account drops its readings and ignores turns that started before it, but only in the dev3 process that made the change: a second dev3 with a turn still running on the old sign-in can write one last old reading.

## Alternatives considered

- The header gauge: it belongs to the project's terminal login, so two accounts would share one number.
- The usage panel or the Session side panel alone: hidden until opened, which is too late for a limit.
- Polling Anthropic's usage endpoint: a new outgoing request for data every reply already carries.
