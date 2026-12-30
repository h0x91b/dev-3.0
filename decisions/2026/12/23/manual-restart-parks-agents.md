Partially superseded on 2026-12-30 by `decisions/2026/12/30/a-restart-names-the-commands-it-cuts.md`. A person's restart waits for background commands first, and the agents pause after them.

Partially superseded on 2026-12-28 by `decisions/2026/12/28/automatic-restart-parks-agents.md`. An automatic update pauses the agents too, after ten minutes for commands and for fifteen minutes at most.

Partially superseded on 2026-12-27 by `decisions/2026/12/27/subagents-go-on-after-a-restart.md`. Subagents at work pause at a batch too, and no longer hold the restart until their end.
Updated on 2026-12-26 by `decisions/2026/12/26/update-waits-ten-minutes-for-commands.md`. For an automatic restart no chat pauses while a background command holds it.

# A restart a person asked for pauses the agents until it is over

## Context
A manual update could wait for hours. Each dev3 Agent chat may pause at a complete tool batch, but the gate refused that pause while anybody typed or any window held an unsent draft, and thawed the chats already paused. With two chats reaching their batches at different times and a person clicking every 25 seconds, no moment ever had both paused and nobody typing. New turns (messages of other agents, timers, results of subagents, queued messages) also kept starting, so the number in Waiting grew instead of falling.

## Investigation
- `pauseBatch` asked `holdNow` at every boundary; a guard timer asked it every second and thawed.
- `admit` refused work only after the final seal, so every turn that began during the wait added a lease.
- Subagents that waited for a slot, or for the user to pick who does their role, held a lease each, although they had done nothing yet. The second wait has no limit.
- `HarnessConversations.send`, `SubagentDesk` and the handoff summary are the only places a model run starts.

## Decision
`RestartGate` keeps `parks` on the pending restart. A person's request sets it (`update`, `update-cli`, `move-to-applications`), and so does a person joining an automatic one or agreeing to lose drafts. It is never taken back. While it is set:

- **Batches always pause.** Typing and drafts delay the restart itself and nothing else; they never thaw a chat.
- **No new turn starts.** `admitTurn` refuses from the request on. A message goes to the queue on disk, a notice stays in the ledger, and an action that cannot wait gets `RestartSealedError`. `admit` stays open until the seal for a run dev3 itself continues: an automatic retry or a planned resume.
- **Subagents that have not started are kept** in `subagents/<sessionId>.held.json` (mode 0600, no environment, approvals or paths) and give up their lease, whether they wait for a slot or for the user to say who does their role. A route already settled is kept with them; without one the next dev3 settles it, and asks again if it must. The file goes before the child starts, so a crash never starts it twice; the `subagent-taken` ledger record names the process that took it over. Subagents that already run finish, because a child cannot resume.
- **Everything goes on once.** `whenReopened` runs one drain per chat after a cancel or a failed update; after a restart the ordinary boot recovery does it. Nothing starts for a task that is no longer live.
- **Escape for a pending steer pauses too.** It ends pi's loop, and pi goes on through `agent.continue()`, past the hook every other batch pauses in. `turn.ts` therefore waits at the cut batch there as well. The steer goes first after the restart or a cancel.
- **A message sent meanwhile is not held by an earlier Stop or failure.** Without the wait it would have gone at once, so the inbox file says `sent`, which counts until a run takes it. If that run fails too, it is held as usual.

An automatic update (`update-auto`, `update-silent`) behaves as before: a draft or typing lets the agents work on and new turns start.

## Risks
- A running subagent keeps the restart waiting up to its own limit (20 minutes by default, 60 at most) while its parent is paused.
- A forgotten draft now keeps paused agents idle until it is sent, cleared, agreed to be lost, or the restart is cancelled. The Update chip names it.
- A steer that lands after a reply without tools, or that Escape sends in the middle of one, costs one more model request before the chat pauses.
- A steer whose Escape came during the wait reads "Interrupting the agent…" until the restart is over.
- An older dev3 ignores `.held.json` and `subagent-taken`: after a downgrade it reports such a child as interrupted instead of starting it.

## Alternatives considered
- **Seal at the request.** It also refuses the retry of a run under way and the work its end needs, which would lose or hang it.
- **Drop typing from the guard.** The restart would cut off somebody in the middle of a sentence.
- **The same pause for automatic updates.** A draft forgotten overnight would stop every agent although nobody asked for a restart.
- **Abort the current batch.** Tools would run twice or be lost.
