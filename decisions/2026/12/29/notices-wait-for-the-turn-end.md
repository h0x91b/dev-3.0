# dev3's own notices wait for the end of the agent's turn and go as one message

## Context

A user runs one Codex task that coordinates and implements, with about 30 PRs. "PR merged" was typed into the running turn, Codex took it as a steer, and the model dropped its work. The user's test: does it belong to what the agent is doing now? Their own words, clicks, answers, other agents' messages and the results of the agent's own commands and subagents do, and still go at once. PR statuses (red CI too), reminders, Task Watch digests, launch and crash notes and scheduled messages do not.

Before this a PR notice for a terminal lived only in the memory of `agent-message-hold.ts` while its watch was already deleted, so a restart lost it.

## Decision

- **A sender marks it** with `afterTurn` (`sendMessageImmediately`); a scheduled message or reminder gets it when the clock fires it, never on "Send now".
- **Terminals:** `turn-end-notices.ts` keeps one file per notice in `~/.dev3.0/turn-end-notices/`, a new folder older versions ignore. When the agent is idle, all of its files go as one message through the usual hold, and are removed only once that was typed and submitted, or Claude took it. A turn that starts in between takes the message back. A newer notice about the same PR replaces the older one. The file name carries the owning process: another dev3 takes it over only from a dead one.
- **Due scheduled messages and reminders** stay in the task's queue while a terminal agent's turn runs, so the card still shows and cancels them.
- **dev3 Agent:** the inbox is on disk already. An `afterTurn` message is filed there and skipped by `steerWaiting`; the drain after the turn takes it with what the user queued with Tab.
- **What is still watched** is said once, in the last PR notice, and read from the task right before sending (`waited-pr-statuses.ts`). Written per notice it went stale: in a live run Codex reported two PRs as news that were only being watched.
- **Busy or not** (`agent-turn-running.ts`): the Codex rollout and Claude's session registry first, then the hooks. Codex sends no Stop when an API error ends a turn, and the hook map dies with the app. No evidence means idle, and a turn with no sign of life counts for 30 minutes at most. A waiting notice asks about the pane it goes to now, not its subscriber's old one, and a parked agent's entry never answers for another pane.
- **Claude with dev3's mod** starts a turn on the first message, so `deliverClaudeNotice` joins what arrives within five seconds.
- The user's Enter does not release a hold that has only such notices: they would join the turn it starts.

## Risks

- A turn no evidence shows (another CLI whose hook was lost, a Claude restarted by its own background work) can still be interrupted, as before.
- After a Stop or a failure a dev3 Agent chat keeps the notices for its next turn, as it does with Tab. A terminal card in Has Questions keeps PR notices until the user answers.
- The user's "Send later" to a Claude with the mod is typed, because the mod's text never counts as the user's. It arrives beside the merged notice, not in it.
- An opt-out from Task Watch made during a dev3 Agent turn is too late for a digest already filed.
- A crash between the Enter and the removal of the files sends that message again.
- A long merged message is typed as a pointer to a file, like any text past one terminal read.

## Alternatives considered

- **Codex's Tab key:** it would submit the user's draft or complete a popup.
- **`codex queue`:** every item is a turn of its own, so 30 PRs are 30 turns.
- **Dropping "merged" for a PR the agent merged itself:** GitHub does not say which agent merged, so dev3 would have to guess from commands.
