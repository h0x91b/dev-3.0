# Editing the newest message in a dev3 conversation branches the pi session

## Context

H8 item 8: a dev3 task's user wants to fix their last message instead of sending a correction after it. pi's session file is append-only, and the meter, the transcript and `/usage` all read it. The review of PR #2662 warned that rewriting history or its timestamps would make the meter's base misfire.

## Investigation

pi 1.7.0's `AgentSession.navigateTree(id, { summarize: false })` moves the in-memory leaf to a user message's parent and appends nothing; it throws while a turn streams. The leaf is restored from the newest line on reopen, so the new branch becomes the active one as soon as pi appends its first entry. `createAgentSession` may append model and thinking entries, so branching before it would put them on the old branch. dev3 reads only the active branch (newest line, walking `parentId`), so the replaced branch's spend would silently vanish from the meter and `/usage`.

## Decision

`editHarnessMessage` (`src/bun/harness/conversation.ts` `edit`) refuses unless the task is idle, no approval waits, and the entry is the newest user message with no compaction after it (`editableMessageId`). The worker (`src/bun/harness/turn.ts`, via `branchForEdit` in `src/bun/harness/edit.ts`) re-checks under the lock right before the prompt, then `navigateTree`s to the message and appends the replaced branch's spend as `usage` entries (kind `dev3-edit`, per provider and model; api-billed subagent spend under `dev3:api-key`) followed by a `dev3-edit` custom entry, which becomes the edited message's parent. Every earlier request stays byte-identical, so the meter's base never moves. Files are not rolled back; the composer says so. The transcript marks a user message whose parent is that marker as edited; a turn that never reached the model leaves the marker as the leaf and reports `promptSent: false`.

## Risks

The old branch stays on disk and is invisible in the UI. If pi changes `navigateTree`'s no-append behaviour, the contract scenario `edit-message` fails. A pre-prompt failure after branching leaves a dangling marker; the next plain message simply continues from it.

## Alternatives considered

Rewriting the file in place: breaks append-only and the meter base. Starting a new session file: loses the resume chain and splits `/usage`. Branching before `createAgentSession`: creation may append entries on the wrong branch. Rolling files back: no checkpoint exists to roll back to, and a partial rollback is worse than none.
