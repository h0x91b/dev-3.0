> Superseded on 2026-12-23 by `decisions/2026/12/23/async-subagents.md`: the host numbers a run's children from the ledger, which a restart keeps, so new ids are plain again. Ids of the form `<leaf>.<n>` stay in old sessions.

# Subagent ids name the planned restart they follow

## Context

A subagent's id is `<parent run>:sub:<spawn>`, and its session id is a hash of the same pair. The spawn count lives in the worker's `SubagentPool`. A planned restart (an app update) resumes the same run id in a new worker, so the count started over at 1 and each new child was refused as a duplicate of one from before the update. In issue 2918, 14 children succeeded, dev3 updated, and the next 10 failed. The refusal was right: those sessions exist and must not be appended to.

## Investigation

The `subagent-restart` contract scenario reproduces it with the real worker and pi, one process per dev3 start: 14 children settle, then 4 + 4 + 1 + 1 fail after the restart, while the same reply without a restart settles all of them. A new user message starts a new run id, so it was the way out. The model, the parallel limit and storage play no part.

## Decision

After a planned restart `SubagentPool.nextSpawn` names spawns `<leaf>.<n>`, where `leaf` is the session entry the restart resumed from (`PlannedRestart.leaf`, handed over in `src/bun/harness/turn.ts`). Each restart lands after a finished tool batch, so each has a leaf of its own. A run without a restart keeps its plain numbers. The refusal of a taken session id stays, with no retry, deletion or reuse behind it.

## Risks

This relies on a restart never resuming twice from one leaf: `restart-resumed` consumes the point before the worker gets the run, and the next point needs another finished batch. If that ever breaks, the refusal still protects the stored sessions. Ids that failed before this fix stay in old transcripts beside the successful child of the same id; their cards read by entry id.

## Alternatives considered

- **Continue the count from the files on disk or the transcript:** depends on the folder's contents, and a child refused before its file exists leaves nothing to count.
- **A random part in every id:** works, but changes every id and makes a run's ids irreproducible.
- **A new run id after a restart:** the ledger, the lock and the open chat all rely on the run going on under its id.
- **Retry with the next number on a collision:** hides a genuine duplicate.
