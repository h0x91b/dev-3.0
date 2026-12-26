# After a crash every turn goes on, whoever started it

Supersedes in part `decisions/2026/12/21/harness-inbox-crash-provenance.md`.

## Context

A crash continuation needed a human who wrote or steered the turn. A task's first prompt is queued without an author, and
most other turns are started by agents, coordinators and dev3 itself (an ended command, a subagent, a reminder). All of
those stopped at a crash and waited for a click. The user wants interrupted work to go on without one.

## Decision

- `knownTurn` (`harness/recovery.ts`) still proves that the stored messages are exactly what the run was given, in order. It no longer asks for a human among them.
- Nothing gains authority: the turn goes on in the same chat with the same approvals and permission mode, from stored
  history. Each message keeps its author in the inbox log; the continuation message is dev3's own.
- Unchanged: foreign code never goes on, nor a turn the user stopped, a hibernated or closed task, a changed worktree or
  history. One try. The agent checks what happened first; dev3 repeats no tool call.
- After a crash of many chats they start four at a time, 1.5 s apart (`ResumeLane`), and all within 45 s, because a turn that waits over a minute is not held.

## Limits kept

- A turn that began with the user's Run or Don't run on an approval, and a prompt whose large image pi resized
  (`decisions/2026/12/23/chat-images-of-a-mixed-turn.md`), still wait for the user.

## Alternatives considered

- Mark the launch prompt as the user's: another agent may have written it, and that would lend it the user's word.
