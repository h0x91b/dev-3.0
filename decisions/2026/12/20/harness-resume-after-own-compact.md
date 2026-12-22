# The dev3 harness resumes the agent after its own compact, in the same turn

Superseded on 2026-12-22 by `decisions/2026/12/22/harness-agent-cannot-compact.md`: the agent has no `compact` tool, so there is no compaction of its own to resume from. What pi does after its own compactions still holds.

## Context

The user saw the harness agent treat its own `compact` as the end of the task. It asked to compact, finished its reply because the tool said so, and then waited for a new user message. The user ruled that after a compaction the agent goes on from its next step at once, and asked what happens today after both kinds of compaction.

## Investigation

From pi 1.7 `agent-session.js`, each path then checked on the fake provider in the `context-limits` contract scenario:
- **pi past the hard limit mid-run** (`_compactBeforeNextAssistantResponse`, from `prepareNextTurnWithContext`) compacts between a tool result and the next reply, then the same run goes on. The `mid-run` session shows `toolResult, compaction, assistant` in one turn.
- **pi after a run that ended with `stop`** (`_checkCompaction` "threshold" in `_handlePostAgentRun`) compacts and settles. The agent had finished its reply, which may be a question for the user, so nothing is resumed (`hardResumes` is 0).
- **Overflow** with `willRetry` already retries by itself.
- **The model's own `compact`** runs at `agent_before_settle`. `ctx.compact` stops the settling run, and the turn reported once the compaction ended. Nothing ran after it. This is the gap.

pi's summary prompt already asks for Goal, Constraints & Preferences, Progress, Next Steps and Critical Context, with exact file paths, so automatic compactions keep the next step without dev3's help.

## Decision

- `compact-tool.ts`: `takeResume()` is true once when the request was met by a compaction after the agent's last reply. That covers dev3's own compaction (`done`), and also pi's when it compacted after the run's final reply (`skipped` with no `message_end` of an assistant since). It is false when pi compacted mid-run and the run replied on, and for a request that never ran, failed or was stopped.
- `turn.ts`: after awaiting that compaction, the turn sends a hidden `dev3.compact-resume` custom message (`display: false`, ignored by the transcript) with `triggerTurn`. The agent goes on in the same dev3 turn, and the turn reports after that run. A turn that ended waiting for the user (an `ask_user` question or a parked batch) is not resumed: the resumed run would be cut at its first call, and that cut would read as "stopped", since the compaction marker sits between it and the question (review 2709 W1).
- The resume message tells the agent to go on from the summary's next step. If its last reply asked the user something in plain text, it repeats the question in one line and stops; if nothing is left, it says so in one line (review 2709 W3). `COMPACT_REQUESTED` and the tool description now say dev3 resumes it.
- A second `compact` in the same turn gets a refusal that matches the state (review 2709 W2). While the compaction is queued it says so (`COMPACT_REFUSED`). Once it ran, or pi compacted first, `COMPACT_REFUSED_RAN` says nothing is queued: free space with `context_edit`, pi still compacts at its hard limit, keep working. Otherwise a resumed agent that fills up again would stop and wait for a compaction that never comes.
- A user's own `/compact` (`request.compact`) does not resume: the user is present and chose to compact.
- Contract test: `fake-resume` reads `chunks.txt` lines 1-2 and compacts with "next step: read chunks.txt from line 3". After the resume it reads from line 3, taken from the summary message alone, and the transcript still holds one user message.

## Risks

- One resume per turn: a second `compact` in the same turn stays refused, so compact→resume cannot loop. A long task that needs a second compaction in one turn relies on pi's hard limit.
- When the agent compacted only as tidying after finishing, the resume costs one short extra call, in which it says nothing is left.
- The resume is a custom message sent as a user-role message to the provider, like the meter lines. It is appended, so the cache prefix holds.

## Alternatives considered

- **Compact from the tool, mid-run:** `compact()` aborts the run, cutting the model off between tool calls (H10b).
- **Resume after every compaction, pi's post-run one included:** that would push an agent on past a final answer or a question to the user.
- **A visible user message "continue":** it would show up as something the user never wrote, and count as a new message in the meter.
