# Subagents go on after a restart, a quit and a crash

## Context
A restart waited for every running subagent to end, 20 minutes by default and 60 at most, while its parent stood still. A quit or a crash ended them as `interrupted`. The chat itself had neither problem: it pauses after a complete tool batch and goes on from its session (`harness-planned-restart`, `quit-turns-go-on`).

## Decision
The chat's own mechanism, applied to a child; nothing new decides how a session goes on.

- **Pause.** The worker reports a child's complete batches as it does a chat's (`turn.ts`), and `SubagentDesk.onBatch` hands them to `RestartGate.pauseBatch`. At the seal the child's `PlannedRestart` point is saved. The time limit stands still meanwhile.
- **On disk.** `subagents/<sessionId>.run.json` (`subagent-running.ts`, mode 0600, no environment, permissions or paths) exists from the child's start to its end: request, route, time left, unread messages of its parent, and the point. A stop deletes it first, so nobody's stop is undone by a crash.
- **Next dev3.** `adopt` takes such children as it takes those that had not begun, under the chat's lock, before the parent's own turn resumes, and gives them slots first. Same id, handle, session, route and worker role; permissions, environment and extensions are read anew. The one `subagent-ended` stays the only end.
- **After a crash** (`subagent-resume.ts`) the session decides. A stored answer is the result and asks the model nothing. A cut call goes to the child as `continuationMessage`, never run again by dev3. No message stored: it starts from its task. Limits are the chat's: three losses in a row, a deliberate quit not counted, nothing on someone else's code. One whose worker process died goes on once in the same dev3.
- **One that cannot go on** ends as `interrupted`, and its parent reads why, how many calls it made, which have no known outcome, and its last words.
- **The parent after a crash** may have started a child in a batch that never got its results. `continuationMessage` names that child, or the parent would start it twice.
- **Its own background commands** are a chat's: they stop with dev3, an automatic update waits for them within the shared ten minutes, and the child hears of their end. One that has answered and only waits for them pauses there.

## Risks
- An older dev3 ignores `.run.json`: after a downgrade such a child is `interrupted`, as before.
- The record is written on the main thread at each start and message. It has no fsync outside a restart, so a power cut may leave none; the child is then `interrupted`.
- After a crash the time already used is read from the session file's last write. A long silent call before the crash is not counted.
- The user's change of permissions between two dev3s applies to a child that goes on, unlike a chat, which asks. It is the rule for a running child too.
- Windows was not run. Nothing here is specific to a system, but no restart or crash was tried there.

## Alternatives considered
- **The chat's ledger points for children:** a second ledger per child, for what its one-writer session already says.
- **End the child and let the parent continue it with `to`:** costs a turn of the parent and needs it to decide each time.
- **Extend `.held.json`:** an older dev3 would start such a child from the beginning.
