Partially superseded on 2026-12-31 by `decisions/2026/12/31/restartable-background-waits.md`: explicit services and restartable waits normally skip the restart wait; see `decisions/2026/12/31/account-switch-restart-waits.md` for the account exception.

# A restart by hand names the background commands it cuts off, and waits for them unless told not to

Extends [quit-asks-while-agents-work](../27/quit-asks-while-agents-work.md) and [manual-restart-parks-agents](../23/manual-restart-parks-agents.md).

## Context
The Update button paused the agents at once and cut off their background commands without a word. In one project, 24 to 29 December, 60 of 1,200 commands ended with dev3: 36 services, and 24 builds, test runs and measurements of up to 44 minutes. The Update button caused 12 of the 13 real losses of the last day. That commands end with dev3 stays, and so does the decision against a separate process for them.

## Decision
- **Every restart a person asks for waits for commands by default.** `RestartGate` keeps `cut` (the ids a person agreed to cut off) and `awaited` (the commands that ran when they asked). Only `cutCommands` in a request shortens the wait, so a caller that forgets to ask loses nothing.
- **It cannot wait for ever by itself.** The agents work on while `awaited` is not empty, then they pause and nothing new starts. Commands begun meanwhile hold the restart too, but no more can follow.
- **Restart Now names ids.** The host cuts off those and no others; one that began after the list was drawn holds the restart and shows on the chip. Quit Now goes at once, so it is refused once instead when an unnamed command runs.
- **A service is what the agent called one.** One that dev3 only took for a service (30 minutes silent, or 2 hours) is waited for and marked "may be a server": a silent measurement looks the same.
- **Never held up:** a logout or shutdown (`cutCommands: "all"`), SIGTERM, and `dev3 remote stop` without a terminal. In a terminal that command waits through the server's gate, which drops the wait when the CLI that asked is gone, so Ctrl-C calls it off and a dead `restart` leaves no machine without a server.
- **Names are asked for, not pushed.** The gate's state carries ids and counts; `getRestartCommands` carries titles to the view that shows them.

## Risks
- A forgotten server without the service mark holds a restart until somebody presses Restart Now. The chip names it.
- A request without a window, `dev3 update` in a script, waits as well. `--now` is the way out.
- An older server does not know the CLI's question: `dev3 remote stop` then acts at once, as before.

## Alternatives considered
- **Pause the agents at once and wait:** ends sooner, but every agent stands still behind one long build.
- **Wait until no command runs at all with the agents at work:** agents keep starting commands, so it may never end.
- **A limit on the wait:** cuts off the longest command, the one that is worth most.
