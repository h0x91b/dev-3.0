# Native task_watch tool and attention digest for dev3 Agent coordinators

Superseded in part on 2026-12-22 by `decisions/2026/12/22/coordinator-obligations-digest.md`: the digest also carries what is still owed after an ack, and `task_watch set` takes `dependsOn`.

## Context
`dev3 task watch` (snapshot + per-parent memory + event wakes) lets a coordinator follow delegated tasks from a shell. A coordinator on the built-in harness should get the same thing without bash, plus a bounded reminder of what still needs it when a turn starts. It must not grow a second state or scheduler, must not hand authority to child titles, and reading must never acknowledge.

## Decision
- **Transport: host call over the worker channel**, not a CLI spawn. The worker posts `{type:"task-watch"}`, the host answers `{op:"task-watch-reply"}` (`src/bun/harness/protocol.ts`, `TaskWatchCalls` in `src/bun/harness/task-watch-tool.ts`). A spawned `dev3` would hit Windows `.cmd` shims and dev/prod CLI skew, and the host already owns the snapshot and memory functions the socket handlers wrap.
- **Authority on the host, per call.** `harnessTaskWatchHost` (`src/bun/harness-task-watch.ts`) offers the tool only to a coordinator's own code (`!foreignCode`) in its primary chat (`speaksForTask`), and re-checks the live task on every call. The parent is always the turn's task; no argument names another. Subagents never get it.
- **Digest = unhandled, unseen, bounded.** `unhandledWatchChanges`, the CLI's `needsAttention` rule per event (actionable, not acked at its version, not snoozed, task not closed or muted; a hold is only a memo; a due next check is its own `next-check@<ISO>` event, snoozed or not) minus what the model already holds: earlier digests, `task_watch` answers (`details.shownKeys`) and `<dev3-task-watch>` wake blocks, including the run's own prompt. A sighting older than a snooze's end or a next check's time does not count, so each reminder date and each snooze end delivers once. The worker sends those sightings (merged, one per key) to the host in a `digest` call at `before_agent_start`, and the host filters the **whole** unhandled list before capping at 40: a cap applied first would hide the 41st event forever once the first 40 were seen. Max 8 lines / 1800 chars per digest; only lines actually written count as shown, so 60 unacked events arrive eight per turn and none is lost; after a compaction the digest restarts with eight lines and a count, never the board.
- **Text is data.** Titles, reasons and memos pass `plainText` (`src/shared/plain-text.ts`): controls, bidi and zero-width stripped, `<>` replaced except in canonical `<seq:N>`/`<pr:N>` refs, inside a header saying they were written by others. The coordinator board renders titles and custom column names through it too; they were raw until now, so a title could close `<dev3-board>`.
- **Ungated** under approvals: it changes only the coordinator's own watch memo.
- pi keeps a tool a session once dropped inactive ("Removed tools stay inactive"), so `before_agent_start` re-activates `task_watch` every turn.

## Risks
- The digest is a hidden custom message: the user sees it only through the model's reply.
- At a snooze's end the digest re-shows an event seen before the snooze, once; the event wake re-sends only events that appeared during it. Deliberate: the digest is per-turn context, the wake is an interruption.
- The backend is `src/bun/harness-task-watch-backend.ts` over `loadAnnotatedWatchSnapshot` and `applyWatchMemory` (`requesterTaskId` = the turn's task id). A memory file no reader can parse costs the digest and turns tool calls into the service's error; the chat goes on.

## Alternatives considered
- Spawn `dev3 task watch --json` from the worker: rejected for the Windows/PATH reasons above and for duplicating trust checks.
- Inject the full watch list every turn: unbounded and repeats unchanged state.
- Track "already shown" in a store of our own: a second state; the session projection already holds what the model saw.
