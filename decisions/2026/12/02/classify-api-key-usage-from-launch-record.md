# Classify API-key usage from dev3's launch record and empty auth files

## Context
`decisions/2026/11/18/classify-usage-billing-from-local-evidence.md` left every usage record without evidence in its own log as "unknown". On a real install that put about $1.2k a day into "~Billing unknown" while "API key spend" read $0: Claude sessions launched on a dev3 API-key profile never write a `session-owner` line, and OpenCode/pi used the `google` provider with no login saved in `auth.json`.

## Investigation
- Every Claude account folder symlinks the shared `~/.claude` state (`projects/`, `session-env/`, `file-history/`), so nothing on disk ties a transcript to an account. The API-key transcripts differ from claude.ai ones only by the missing `session-owner` line; `cost-state` appears under both.
- dev3 records each pane's `accountId` and conversation id in `task.sessionState.panes`, completed tasks included, and `claude --resume` keeps the same conversation id, so a resumed transcript keeps its file name.
- OpenCode and pi always write a plan login (OAuth) to their `auth.json`. A dual-login provider (`anthropic`, `openai`, `google`) missing from a readable `auth.json` therefore got its key from the environment or config. omp is the exception: it keeps sign-ins in `agent.db` (`auth_credentials`), so it has no `auth.json` to read.

## Decision
`claudeBillingHook(apiKeySessions)` (`src/bun/rpc-handlers/agent-usage.ts`) stamps `api` on a transcript, and on its subagents, when the conversation id belongs to a pane launched on an API-key profile (`apiKeyClaudeSessions`, `listClaudeApiProfileIds`). A `session-owner` line still wins. Whether a file's session is in the set joins that file's fold-cache stamp, so a newly known conversation rereads only its own transcripts. `providerBilling` returns `api` for a dual-login provider absent from a readable auth file. OpenCode's auth file is read from its data dir (`openCodeAuthFile`), not beside an `OPENCODE_DB` override; omp passes `null`, so its dual-login providers stay unknown. `readProviderAuthTypes` returns an empty map for a missing file and `null` for an unreadable or broken one, and `null` stays unknown.

## Risks
A pane keeps only its latest conversation id, so conversations it had before a `/clear` stay unknown. The evidence also disappears when its project is deleted or the API profile is removed from the registry: records already in the usage history keep `api`, transcripts first read after that fall back to unknown. A session moved from an API profile to a claude.ai login is stamped `subscription` as a whole file, the same per-file granularity as before. Auth files show today's login, so a user who later adds an OAuth login reclassifies older records, the risk the earlier record already accepted. Claude on an `ANTHROPIC_API_KEY` set outside dev3 profiles stays unknown.

## Alternatives considered
Treating every Claude transcript without `session-owner` as API spend: rejected, since CLIs older than 2.1.318 never write it and the user's long-running sessions were plan-covered. Writing a new on-disk ledger of launches: rejected, because the pane state already holds the evidence, including for finished tasks.
