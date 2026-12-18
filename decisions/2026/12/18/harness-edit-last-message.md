# Editing the newest message in a dev3 conversation branches the pi session

## Context

H8 item 8: a dev3 task's user wants to fix their last message instead of sending a correction after it. pi's session file is append-only, and the meter, the transcript and `/usage` all read it. The review of PR #2662 warned that rewriting history or its timestamps would make the meter's base misfire.

## Investigation

pi 1.7.0's `AgentSession.navigateTree(id, { summarize: false })` moves the in-memory leaf to a user message's parent and appends nothing; it throws while a turn streams. The leaf is restored from the newest line on reopen, so the new branch becomes the active one as soon as pi appends its first entry. `createAgentSession` may append model and thinking entries, so branching before it would put them on the old branch. dev3 reads only the active branch (newest line, walking `parentId`), so the replaced branch's spend would silently vanish from the meter and `/usage`.

## Decision

`editHarnessMessage` (`src/bun/harness/conversation.ts` `edit`) refuses unless the task is idle, no approval waits, and the entry is the newest user message with no compaction after it (`editableMessageId`). The worker (`src/bun/harness/turn.ts`, via `branchForEdit` in `src/bun/harness/edit.ts`) re-checks under the lock right before the prompt, then `navigateTree`s to the message and appends the replaced branch's spend as `usage` entries (kind `dev3-edit`, per provider and model; api-billed subagent spend under `dev3:api-key`) followed by a `dev3-edit` custom entry, which becomes the edited message's parent. Every earlier request stays byte-identical, so the meter's base never moves. Files are not rolled back; the composer says so. The transcript marks a user message as edited when that marker comes right before it, past any `model_change` or `thinking_level_change` pi records at the start of a run (review 2683 W2). An edit lands when a user message follows the marker on the active branch (`editLanded`). One that does not land, because pi's preflight threw, the turn was stopped, or an extension command took the text, is undone append-only: the old leaf becomes active again under a `dev3-edit-undone` entry (`undoUnsentEdit`), so the message it meant to replace stays in view (W1). It reports `promptSent: false`, except for a handled command, which did run, exactly as a plain send of it does (N2). A failed undo append is caught and named in the turn's error, so the turn still resolves (delta D2). A stop during an extension's `input` hook does not keep pi from starting the run, so that message lands unanswered, like a plain send stopped there (D3). An edit that a turn start ends from outside keeps its typed text, merged into the draft the way a send that never ran is (D1). An `ask_user` question that waits does not block an edit: the edit replaces the question along with the branch it was asked on, which is the point of editing the message it answered (N5).

## Risks

The old branch stays on disk and is invisible in the UI. If pi changes `navigateTree`'s no-append behaviour, the contract scenario `edit-message` fails. An undone edit leaves its carried `usage` entries and marker on an abandoned branch; nothing reads them, because every reader walks the active branch. A subagent that ran on a subscription is carried as tokens without that label, so `/usage` stops saying part of the spend was on a subscription (review 2683 N4, accepted).

## Alternatives considered

Rewriting the file in place: breaks append-only and the meter base. Starting a new session file: loses the resume chain and splits `/usage`. Branching before `createAgentSession`: creation may append entries on the wrong branch. Rolling files back: no checkpoint exists to roll back to, and a partial rollback is worse than none.
