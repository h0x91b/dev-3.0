# An automatic restart pauses the agents too, and gives way when it cannot happen

Extends [manual-restart-parks-agents](../23/manual-restart-parks-agents.md) to automatic updates (`update-auto`, `update-silent`).

## Context
On 2026-12-27 an automatic update asked to restart at 20:43 with 12 chats at work and had not restarted by 21:41. The log shows chats pausing up to eleven at a time, and then the count starting again from one, about twenty times.

## Investigation
Three paths undid a pause: `pauseBatch` refused one while somebody typed, a one-second timer let every paused chat go as soon as somebody typed or a draft waited, and so did the look at the typing once no work was left. New turns started all the while. "Typing" includes a click, in any window or remote tab. The log names no cause for a thaw, but past the ten minutes for commands nothing else in the code lets a chat go, so using dev3 is what kept it from restarting.

The reason for the softer mode was a draft forgotten overnight. Unsent text is now on disk and holds nothing ([unsent-text-on-disk](../27/unsent-text-on-disk.md)).

## Decision
- **Typing never ends a pause.** It delays the restart only, for a person's and an automatic one alike.
- **Ten minutes, then it parks.** Up to `COMMAND_UPDATE_WAIT_MS` background commands hold the restart, the chats work on and new turns start, as before. Then no turn starts, messages queue, and nothing (a command, a schedule, another agent) lets a chat go.
- **It gives way after fifteen minutes.** `PARK_LIMIT_MS` counts from the oldest pause. Then every chat and every queued message goes on, for `PARK_REST_MS` (30 minutes, doubled each time). The restart stays pending and still runs at the first moment nothing works and nobody types. The chip says "Restart put off" and why. It parks again only once nobody types and no unsaved text is left.
- **Commands get their ten minutes once.** After it gave way a command does not hold the update again. A foreground command moves to the background again meanwhile, which is what frees a chat stuck in one.
- **A person can take it over.** Restart Now joins the pending restart, which then follows a person's rules: no limit, no wait for commands, and only input after that click counts as typing.
- The gate logs parking, giving way with its cause, and taking over.

## Risks
- Somebody who types without one pause of 30 seconds for fifteen minutes stops the agents for that long, then not again until they stop.
- A person's restart has no limit, by their choice; Cancel Restart ends it.
- `releases` lives in memory: a new update after a cancel starts from the first interval.

## Alternatives considered
- **No limit, as for a person's restart:** a stuck tool or text that cannot be saved would stop every agent for a night with nobody there.
- **Drop the restart after the limit:** the next check offers the update again and the same wait starts over.
- **Park at once, without the ten minutes:** builds that moved to the background would be cut off, which the user decided against on 2026-12-26.
