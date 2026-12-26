# A planned restart resumes past records that say nothing, and falls back to the history

## Context

Five of six chats paused for an update on 2026-12-26 ended with "The last tool batch could not be verified". The restart had waited five minutes for the user to stop typing, and pi's cache warmer appended a `usage` entry to each session during that pause. The resume wanted the saved leaf to be the last entry.

## Investigation

`usage`, `custom`, `label` and `session_info` never reach the model (`ADDS_NOTHING` in `harness/session-path.ts`). pi's `CacheWarmer` is the only writer that acts during a pause: subagent usage is stored with the message that carries it, meter stamps before a request, and notices and background command ends wait in the inbox. It also writes during a long tool call, and can write after the restart point is saved, until the process exits. Its line moves the leaf and the file, so an ordinary crash after it was not continued either.

Warming pays. In 86 resumed runs, 13 Claude chats that had waited over 5 minutes without a warm-up rewrote their whole cache (122k to 532k tokens); all 5 that had one read it back. At the Claude Opus 5.6 prices pi records, a warm-up of 400k tokens costs $0.08 and a rewrite $2.00. pi warms every 4.5 minutes for at most an hour, so a full hour of them ($1.04) is still cheaper.

## Decision

- `planned-restart.ts` skips `ADDS_NOTHING` entries in the last batch and after the saved leaf. The point also stores the file's `size`: the digest covers those bytes, and only such entries may follow them. A point without `size` is checked as before.
- `plannedResume` answers `batch`, `history` or `refused`. `history` is for a chat whose saved content is intact and whose calls all have results, but which cannot continue in place (another pi version, an unknown entry). The same run goes on with one message, as after a crash, under the same account, approval and worktree checks. A changed file, a new message, an unanswered call, or a changed account, model or approval mode still stops and asks.
- `turn.ts` renews the crash continuation point after a warm-up.
- Refusals and fallbacks are logged with the name of the check, never content.
- Cache warming during a pause stays on.

## Risks

The model may repeat work after `history`; the message says every result is recorded. An older build ignores `size` and refuses a point that a warm-up followed, as it did before.

## Alternatives considered

Stopping the warmer at the pause fixes only this writer and loses the cache. Handing the run to the crash recovery of `recovery.ts` starts a second run, which refuses chats that another agent's message started and allows one try. Checking only the leaf leaves the write after the save.
