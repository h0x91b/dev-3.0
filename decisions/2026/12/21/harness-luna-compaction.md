# Use GPT-6 Luna for full harness compaction

## Context

One full compaction took almost five minutes between the last reply and the saved checkpoint. The user wants the newest available GPT-6 Luna to write the summary while work continues on the selected model.

## Investigation

Pi 1.7 uses the selected model for compaction and has no separate summary model setting. Both manual and automatic paths emit session_before_compact with a prepared cut, prior summary, custom instructions and abort signal.

## Decision

Register lunaCompaction from src/bun/harness/turn.ts. In luna-compaction.ts, select a listed chat model from the same account, provider, API and base URL. Run Pi's compact with the session stream, checking each serialized part for 16,384 output tokens of room plus an estimation margin. Pi still decides when to compact, what to retain and whether to retry the interrupted turn.

## Risks

Pi skips file tracking details from hook-generated checkpoints. Mark Luna results in details and restore their file lists into the next preparation, including when the selected model takes over. A failed or incomplete part can cost an extra request because Pi restarts the summary on the selected model. Give Luna one attempt per part and never fall back after cancellation.

## Alternatives considered

Switching session models would also affect normal replies and context limits. A separate provider client would bypass account routing and require a second implementation of Pi's summary preparation and split-turn behavior.
