# Decline the model's compact while the context has room

Superseded on 2026-12-22 by `decisions/2026/12/22/harness-agent-cannot-compact.md`: the `compact` tool this guarded is gone.

## 1. Context

The harness agent's `compact` tool accepted its first call per turn whatever the context held, then stopped the run, summarised and resumed. A synthetic 6k/128k request reached a full summary, and one recorded run spent about 4m50s between its last reply and the saved checkpoint. The meter's words already call compaction a last resort, but nothing enforced it.

## 2. Decision

`compactVerdict` in `src/bun/harness/compact-tool.ts` runs in the tool's `execute`, before anything tells the agent to stop. It reads pi's own numbers: `ctx.getContextUsage()` (the routed model's window) and `settingsManager.getCompactionSettings(ctx.model)` (dev3's pinned per-model reserve, or the account's own), so the threshold is exactly pi's `tokens > window - reserve`. It declines in two cases only:

- **room**: the newest reply measured the context, and `tokens + COMPACT_NEXT_STEP_TOKENS <= window - reserve`. The allowance is 16,384, pi's default reserve (`MIN_RESERVE_TOKENS`): room for one ordinary reply, a policy choice rather than a guarantee.
- **unmeasured**: a `context_edit` entry sits after the newest measured reply, or `context_edit`/`context_fold` still has drafts queued for `turn_end` (`contextExtension`'s new `queue` callback). A figure from before cleanup, or pi's char estimate after it, never justifies a compaction; queued savings are never credited either.

Everything else runs as before: unknown window or tokens, pi auto-compaction disabled, a reserve that leaves no threshold, or a context within one step of pi's point. A decline queues nothing and keeps the turn's single request open, so the request can still run later in the turn if the room is gone. Its text gives the room, tells the agent to keep working and when to ask again, and names `/compact` for a user's request, because the tool cannot tell the user's wish from the model's. The user's `/compact` turn calls `session.compact` directly and never meets the guard.

## 3. Risks

- An agent may call the tool again right after a decline. Each decline is cheap and has no side effects, and the text says when to ask again, but no counter caps the calls.
- A user's plain-language "compact now" is declined while there is room. The decline tells the agent to point them to `/compact`.
- A context pi underestimates by more than the allowance can still reach overflow. That was already true for any step, and pi's overflow recovery still handles it.

## 4. Alternatives considered

- **Veto at `agent_before_settle`**: rejected. The agent has already been told to stop by then, so a silent veto would leave it stranded.
- **Credit queued edits or tool-reported savings**: rejected. Those are estimates of what was removed, not usage.
- **Force another cleanup pass before allowing compact**: rejected. It loops on contexts whose remaining content is needed.
- **Disable the tool, or raise pi's thresholds**: out of scope and changes the last-resort path itself.
