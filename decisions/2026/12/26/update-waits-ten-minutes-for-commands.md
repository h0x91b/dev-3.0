Partially superseded on 2026-12-31 by `decisions/2026/12/31/restartable-background-waits.md`: explicit services and restartable waits normally skip the restart wait; see `decisions/2026/12/31/account-switch-restart-waits.md` for the account exception.

Partially superseded on 2026-12-30 by `decisions/2026/12/30/a-restart-names-the-commands-it-cuts.md`. A restart a person asked for waits for commands too, without a limit.

Partially superseded on 2026-12-28 by `decisions/2026/12/28/automatic-restart-parks-agents.md`. Past the ten minutes the chats stay paused, whoever types or drafts, and a command that starts then lets nobody go on.

Partially superseded on 2026-12-27 by `decisions/2026/12/27/subagents-go-on-after-a-restart.md`. A subagent no longer holds the restart until its result, and its own commands share the ten minutes.

# An automatic update waits ten minutes for background commands, and the chats work on

## Context
An update nobody clicked for waited 2 minutes for the background commands of dev3 Agent chats. Since [long-commands-move-to-the-background](long-commands-move-to-the-background.md) most of those are builds and test runs that moved by themselves, and 2 minutes cut them off. The user decided on 2026-12-26: at most ten minutes, then they are stopped.

## Investigation
- A chat paused at its first complete tool batch as soon as an automatic restart waited, whatever it waited for. With ten minutes, one chat's build would have kept every other chat idle that long.
- A command that started or moved while the update waited held nothing: it was ended with the first gap.
- Commands that die with dev3 are recorded by the next dev3, which wrote "(no output)" although the log was there.

## Decision
- **Commands first, pause after.** `RestartGate.holdCommand` marks the lease of a background command. While one holds an automatic restart, `pauseBatch` pauses nobody, and a command that starts or moves meanwhile lets the paused chats go on.
- **One clock.** `COMMAND_UPDATE_WAIT_MS` (10 minutes) runs from the moment the automatic update asks to restart, once for all commands. One that starts or moves during the wait holds it for what is left of that time; past it, nothing new holds.
- **Then they stop with dev3**, not at the tenth minute itself: while the restart still waits for a chat's batch, for typing or for a draft, they run on.
- **A restart a person asked for is as before:** it does not wait for commands, and pauses each chat at its next batch.
- **The notice carries the output.** `reconcile` keeps the end of the log of a command that died with its dev3, and so does the end of the command thread.

## Risks
- A dev server never ends, so an automatic update takes the whole ten minutes while one runs.
- The wait starts when the update asks to restart, after its five-minute countdown, not when its download ends.
- A subagent holds the restart until its result, up to its own time limit. A command it waits for is part of that, not of the ten minutes.
- A chat that already paused goes on when another chat's command moves, and pauses again later. It costs nothing: the worker stays alive and continues in place.

## Alternatives considered
- **Keep the order and only raise the limit:** chats idle for up to ten minutes for a neighbour's build.
- **Refuse new background commands while an update waits:** an agent would see its command fail for a reason that has nothing to do with it.
- **Stop the commands at the tenth minute:** they would lose time they could still use while a draft holds the restart.
