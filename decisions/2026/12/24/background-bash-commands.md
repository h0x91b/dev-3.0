Partially superseded on 2026-12-31 by `decisions/2026/12/31/restartable-background-waits.md`: explicit services and restartable waits normally skip the restart wait; see `decisions/2026/12/31/account-switch-restart-waits.md` for the account exception.

# dev3 Agent's background commands belong to dev3, not to the turn

> Superseded in part on 2026-12-29 by [short-background-commands-cost-no-call](../29/short-background-commands-cost-no-call.md): `background: true` waits 10 s before it answers with a handle, and ends that come close together wake an idle agent once.
>
> Superseded in part by [long-commands-move-to-the-background](../26/long-commands-move-to-the-background.md): a call that takes long does move by itself now, a subagent's too, and every `bash` call runs in this thread.
>
> Superseded in part by [update-waits-ten-minutes-for-commands](../26/update-waits-ten-minutes-for-commands.md): an automatic update waits 10 minutes, not 2, and the chats work on meanwhile.

> Superseded in part by [background-work-holds-the-card](../26/background-work-holds-the-card.md): the card stays in Agent is Working for a command, unless it is a service.

## Context
The `bash` tool of dev3 Agent was synchronous. Agents worked around it with `nohup` and `&`: dev3 did not know about such a command, could not wake the agent when it ended, showed nothing in the chat and left the process behind.

## Decision
`bash` takes `background: true` and answers at once with a handle (`cmd-<8 hex>`). `background_command` lists, reads or stops one.

- **Owner.** One thread of dev3's main process (`command-thread.ts`, `command-process.ts`), started with the first command and kept. A chat's worker may be stopped, replaced or killed for silence without touching the command. Two messages per command reach the main thread, started and ended; output is asked for only while somebody looks at it.
- **Permissions.** The approval gate sees the same `bash` call. The command, folder and environment are the ones pi's own `bash` prepares; only its last step is replaced. `background_command` is ungated: it acts on what was already allowed. A codemode script gets no background command, since it would lose the handle, and neither does a subagent, which nobody could wake.
- **Delivery.** `command-ended` (the first one wins) carries a notice, which goes to the agent the way a subagent's result does (`async-subagents.md`): into the running turn at its next step, or as the turn that wakes an idle chat. Ends that come together share that turn. A result only a failed run took goes again.
- **Lifetime.** The end of a turn, the user's Stop of it, Escape for a pending message and Abort of another call all leave commands running. The user decided so: a program they had started is often not part of what the agent does. After such a Stop an end wakes nobody and goes with the user's next message. The command's own Stop (or Stop all), the agent, an edit of the message that started it, closing or hibernating the task and turning dev3 Agent off end it.
- **Restart.** A running command holds the restart gate as a chat's own work does, but an update nobody clicked for waits for it 2 minutes at most: nothing tells a server from a build. A restart a person asked for does not wait. The next dev3 records every command that died with the old one as `interrupted`, exit code unknown, and tells the agent.
- **No orphans.** On macOS and Linux a tiny `sh` in the command's own process group waits on a pipe from dev3. When the pipe closes, because the command ended or dev3 died in any way, it ends the group: TERM, 2 seconds, KILL. On Windows a job object does it.
- **Bounds.** 8 commands per chat, and a 9th is refused, not queued: a server would block a queue for good. 64 KB of output in memory, 16,000 characters of it for the agent, an 8 MB log per command whose first half goes when it is full, 256 MB for all finished logs.
- **Log writes are synchronous**, inside that thread. Bun reads a child's pipe without waiting for the reader, so an endless `yes` grew memory without limit. A busy thread is what slows it.
- **The card** does not stay In Progress for a command: a dev server would keep it there for ever.

## Risks
- A process that starts a session of its own (`setsid`) escapes the group.
- A flood slows the other background commands' output, since they share the thread.
- The Windows path was untested until `agent-commands.bun-e2e.ts` ran it on a Windows runner (2026-12-26).

## Alternatives considered
- **The chat's worker owns the command:** it stops when idle, and its watchdog ends what it runs.
- **A process of its own that outlives dev3:** keeps a build across a restart, but needs a second supervisor and makes orphans possible.
- **The turn's Stop ends them too:** the first design; rejected by the user, as above.
- **Moving a slow call to the background by itself:** surprises the model, which waits for that answer.
