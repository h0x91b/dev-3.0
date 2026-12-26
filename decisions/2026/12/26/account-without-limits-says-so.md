# A dev3 Agent account whose plan reports no limits says so

## Context

Both ChatGPT accounts read "No recent usage data" although `dev3-limits.json` existed for each.

## Investigation

The files held Claude's reading only. Thousands of ChatGPT replies had left none. The `openai-codex` account is on `enterprise_cbp_usage_based`, for which Codex CLI's own session files name no limit window either, while `prolite` names a 7-day one. Replies under `openai` go through the OpenAI API and left none. No live reply was captured for this.

## Decision

- `dev3-limits.json` gains `silent`: provider to the time of the last answer that named no limits, only while nothing was ever measured. The pickers then say "no usage limits reported" with its age. Auto still treats such an account as never measured.
- A reading shows at any age, with that age; the 7-day cut is gone for dev3 Agent's accounts. A window past its reset reads 0%, the meaning Auto gives it too.
- ChatGPT plan names come from one table in `agent-accounts.ts` (ids from codex-rs `KnownPlan`); an unknown plan shows as the provider wrote it.

## Risks

An older dev3 that rewrites `dev3-limits.json` drops `silent`; the next answer writes it again.
