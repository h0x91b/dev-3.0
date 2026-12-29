# Everything but the Tab queue steers a running dev3 Agent turn

Superseded in part on 2026-12-29 by `decisions/2026/12/29/notices-wait-for-the-turn-end.md`: dev3's own notices (PR statuses, reminders, Task Watch digests, launch and crash notes, scheduled messages) wait for the end of the turn again. Everything else here stands.

## Context

After `decisions/2026/12/26/user-reviews-steer-a-running-turn.md` only messages with a recorded sender steered. PR watch notices,
the Commit, Create PR and Rebase buttons, a role change, a failed launch, a task's description and text from a plain shell still
waited for the turn to end. Task Watch did not even try during a turn. The user wants one rule: only what they queued with Tab waits.

## Decision

- `HarnessConversations.steerWaiting` is the one way from the inbox into a running turn. It takes every filed message in arrival
  order and skips only the user's own without `now`, which is Tab. Steering is the default, so a path nobody thought of steers too:
  the inbox watch hands over even a file another process wrote.
- What the user did not write goes to the worker as `from: "agent"`: it answers no question or approval, cannot be recalled, does
  not count as their word and does not move a long command to the background.
- `drain` with a turn running steers instead of returning. That covers a turn that started meanwhile and a restart called off.
- "Steer now" pressed while a turn starts, compacts or retries marks the message `now`, so it goes as soon as the turn takes steers.
- A Send that meets a turn the view did not know of steers it; one made with Tab (`later`) waits. The `busy` answer is gone.
- "Rewrite" works during a turn. It then names the answer by its opening words, as the running text would pass for "your last answer".
- Task Watch tells a dev3 Agent coordinator during its turn. A terminal coordinator still waits for its turn's end.

## What still does not steer

- A parked approval: nothing may reach the model before the user's decision. The messages go into the turn that decision starts.
- `/compact`: its run has no model step to take a message. They go right after it, as the next turn.
- A button that sends the user's words to another task: they agreed to it for the state shown, so it is refused, not filed.
- After a Stop or a failure nothing starts by itself; what waited joins the next turn.
- Editing the newest message replaces the turn, so it needs an idle chat.

## Risks

- A worker that dies in a run that took any steer is not retried by itself. More runs take steers now.
- A notice can arrive in the middle of other work, and the agent may act on it at once.
- An older dev3 on the same data keeps such messages for the end of the turn.

## Alternatives considered

- **Give each unsigned path a sender**: the next new path would wait again.
- **Steer only what the user clicked**: leaves red CI and merges for the end of a long turn.
