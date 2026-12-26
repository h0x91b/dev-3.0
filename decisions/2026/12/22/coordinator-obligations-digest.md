# What a coordinator still owes outlives the ack: an obligations block, and a due check that wakes by itself

> **Changed on 2026-12-26** (`decisions/2026/12/26/send-changes-not-whole-text.md`): in a dev3 Agent chat, whose context dev3 reads, unchanged facts no longer return after 6 hours.

## Context
Task Watch showed a coordinator only unhandled events. After an ack nothing in its context said that a child still waits on the user, that another depends on it, or that a merged task is still open. The next-check wake existed, but could be lost.

## Investigation
- The digest and the wake both read `needsAttention`-style events; hold, next check, next action and dependencies were memo fields the model saw only by asking.
- `setTimeout` past 2^31-1 ms (24.8 days) fires after about 1 ms (measured on Bun), so a far check made the engine evaluate in a loop.
- A check due during the coordinator's turn waited for a board save. A turn whose end leaves the card where it was saves nothing.
- A failed hand-over waited for the next change, which for a lone due check may never come.

## Decision
- **Obligations are derived, not stored.** `src/shared/task-watch-obligations.ts` reads the Task Watch snapshot with its memory. The one new stored fact is `dependsOn` in the existing memory file (`task watch set --depends-on`); a task's own "start after" is read live. A resolved condition disappears because it is no longer true.
- **Shown when the facts change.** The version covers conditions, hold, dependencies, next check and next action, never an age or the agent's state. The keys live with the digest's sightings (`task-watch-tool.ts`) or, for a terminal, beside the board baselines (`coordinator-board-baselines.ts`), so compaction or a new session brings the block back. Unchanged facts return after 6 hours, only on a turn that runs anyway.
- **Appended, bounded, no child text.** 8 lines, 1400 characters; a line that did not fit does not count as shown. Refs, dev3's words and the coordinator's own memo only. It says it is not a request to close anything.
- **Terminal coordinators get it as a message trailer** (`src/bun/coordinator-obligations.ts`), main agent only, before the board. When one read cannot hold both, the board waits.
- **The wake engine** (`src/bun/task-watch-wake.ts`) sleeps in chunks of 5 minutes that read only the clock, listens to `turn-end-feed.ts`, and retries a failed hand-over three times. The longest-waiting events are picked first, so more than eight simultaneous checks all arrive and urgent events cannot starve them.
- **A due check respects the user.** It waits for a snooze to end, and a hold on the user silences it until cleared. Holds on someone else or on the coordinator do not. The opt-in stays off by default and dev3 never turns it on; the tool's answer says when nothing will wake the coordinator.
- The coordinator brief gained one rule and lost the same amount of prose. The cap did not move.

## Risks
- A terminal coordinator without a session-start hook gives no sign of a compaction, so its block can be missing for up to 6 hours. `dev3 task watch list` always has it.
- A prompt typed by the user carries no trailer, and a brief saved in an existing task keeps its old text.
- A memo written by another dev3 process does not re-arm this process's timer until its next evaluation.
- An older dev3 drops nothing: it carries `dependsOn` through a rewrite as an unknown field.

## Alternatives considered
- **A separate obligations store.** A second tracker that can disagree with the first.
- **Never hiding acknowledged events.** Every turn would repeat them, which is what the ack is for.
- **A periodic check, or a model call that looks for forgotten work.** Costs turns when nothing is due.
- **Raising the brief's cap.** It is spent on every coordinator launch (`agent-command-line-budget.ts`).
