# Recovering an interrupted reply

Superseded in part on 2026-12-27 by `decisions/2026/12/27/quit-turns-go-on.md`: a turn a normal quit cut off goes on at the next start, with no time limit.

Superseded in part on 2026-12-21 by `decisions/2026/12/21/harness-crash-continuation.md`: boot can continue verified partial work and judge freshness by recent activity.

Superseded in part on 2026-12-23 by `decisions/2026/12/23/provider-auth-recovery.md`: a request the provider refused before any reply can be retried by hand, even with input dev3 cannot verify.

Superseded in part on 2026-12-24 by `decisions/2026/12/24/long-retry-until-service-answers.md`: three short retries are no longer the end. A failure that passes by itself is tried again for as long as it takes, also after partial work, steering or traffic, and with no limit on the message's age.

## Context
An update can exit between a follow-up and its reply. The original muted warning offered no way to recover and could outlive the affected conversation.

## Investigation
In the reported incident, update installation and quit cleanup overlapped an active turn. The replacement host took over the lock on a later send. The host writes a start before the worker sees the prompt and only records an end after it returns. The next lock owner closes unmatched starts, so this record alone cannot distinguish an update from a suspended host or prove what the agent did.

## Decision
Use the newest start of this conversation and its own end in `harness/ledger.ts`. In `harness/lock.ts` keep a readable lock while the process lives, including after sleep. Only an unreadable lock falls back to the heartbeat deadline.

In `harness/turn.ts`, let pi retry the failing model call and omit its failed response from context. Disable nested transport retries and persist the shared three-retry budget and next deadline. In `harness/run-turn.ts` keep one mode-0600 copy of a direct request until settlement, Stop or replacement, including paste and image bytes. Under the same lock, resume an existing user entry once or use that copy before persistence.

In `harness/recovery.ts`, only the boot path and immediate worker loss or transient failure can recover automatically within five minutes of the original send. The updater exits for a relaunch, while a normal quit records shutdown. Opening a chat only offers a manual action. Partial work, steering, decisions and unverifiable input need a human follow-up.

## Risks
A stuck process or reused PID can delay recovery until that process exits. Taking the lock from a sleeping host could allow two workers to write or execute the same tool. The provider may already have billed an interrupted request. The time limit bounds unattended replay and may exclude long restarts. An unresolved request can leave one additional private copy of its input on disk until the next send or conversation reset.

## Alternatives considered
A renderer timer would run independently in every window. Retrying from the displayed message would lose clipped text, pastes and image bytes.
