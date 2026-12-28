# Old tool results leave the context when the cache is dead

## Context

After a pause longer than the provider's cache life the whole chat is written to the cache again, old command output included. Changing old text at that moment costs nothing extra; at any other moment it breaks a warm cache.

## Decision

`planOldResults` (`src/bun/harness/old-results.ts`) puts one line in place of old, large results: the tool, its command or path, size, date and `context_read <id>`. They are ordinary pi context edits, written once before a turn's first request, so later requests, retries and a restart send the same bytes and the stored original stays.

- **When:** the last reply, or pi's own `cache_warm` request after it, is older than the cache life (1 h on Anthropic, 24 h elsewhere), together with the old meter lines. Never on GPT-6.2 and newer, which withhold earlier thinking after an edit.
- **What:** results of `read`, `bash`, `grep`, `find` and `ls` of 2,000 tokens or more, with 3 or more turns after theirs. Never user messages, replies, results with pictures, skills in force, results the agent already edited, `dev3` commands (they print letters, notes and memos) or any other tool (`ask_user`, `task_watch`, `context_read`).
- **GPT:** `context_edit` and `context_fold` refuse a call that frees under 10,000 tokens where every edit loses the cache (`tooSmallEdit`), unless another edit is already queued or the context is at 90% of its hard limit.

## Why these limits

Replayed over 54 Claude main chats with 101 pauses above 60 minutes, 18-28 December, one-hour cache prices:

| Least size | Turns after | Results | Saved in 10 days | A line quoted later | Two or more names used later |
|---|---|---|---|---|---|
| 2k | 0 | 1,027 | $88 | 1.4% | 7.0% |
| 2k | 3 | 820 | $71 | 1.3% | 7.0% |
| 2k | 10 | 465 | $42 | 1.3% | 8.0% |
| 5k | 3 | 393 | $51 | 1.8% | 10.4% |
| 10k | 3 | 152 | $28 | 3.3% | 15.1% |

More age or size does not lower the need, it only saves less. Three turns stay for safety. In 15% of the larger results the agent fetched the same lines again later although the original still stood in its context, so those are not caused by the change.

On GPT, 136 of 440 cleanups freed under 10,000 tokens and cost $196 of input read anew. 100 of them were steps of a larger cleanup, so the refusal says to put more into one call instead of stopping the cleanup.

## Risks

The agent may miss a detail it does not know it lost; the line names the call and how to read it back. The amounts are a replay, not a live measurement.

## Alternatives

- Trimming continuously, or at a size limit: breaks a warm cache.
- Summaries by a model: another request, and less exact than the original read back.
- All tools: `ask_user` and `task_watch` hold the user's words and memos.
