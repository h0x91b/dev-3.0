# A dead session-lock owner is reclaimed at any age

## Context

The native crash-recovery E2E failed intermittently with `SessionLockTimeoutError`.
A host SIGKILLed while it holds its own session-state lock leaves that lock behind.
Staleness required age over 30 s **and** dead-owner evidence, while acquisition gives
up after 5 s, so cleanup, stop and restart of that session all failed for about 30 s.

## Investigation

Freezing a real host inside the lock, then killing it, reproduced the failure every
time: five consecutive `cleanupStale()` calls timed out, and the sixth succeeded once
the lock was 30 s old. The lock was never stuck for good, and the machine was idle.

## Decision

`isStale()` in `src/bun/native-terminal-registry/session-lock.ts` treats a dead pid as
stale at once: the owner writes its own pid while alive, and a dead process can neither
release nor still be inside the synchronous critical section. The 30 s age now guards
only the reused-pid verdict, because `ps lstart` text depends on timezone and locale and
has one-second resolution. Fresh locks get a `kill(pid, 0)` probe only, so contenders do
not spawn `ps` on every poll. The timeout is unchanged.

## Risks

Processes in different pid namespaces that share one `~/.dev3.0` see each other as dead;
the age used to hide that for locks, but session ownership already relies on the same pid
check. A pid reused by a live process on Windows still has no start signature, so that
lock stays until the process exits: rare, unchanged here, and it fails closed.

## Alternatives considered

- Timeout above 30 s: every restart after such a crash would hang for half a minute.
- `staleAfterMs` below 5 s: still a needless wait, and it weakens the reused-pid guard.
- Retrying the E2E: it hides a failure users can hit.
