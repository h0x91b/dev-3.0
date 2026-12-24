# A completion request waits for the user's reaction to an answer

## Context
Agents, Codex above all, asked to complete a task right after delivering an answer or a report, before the user had read it.
A request also never expired: one asked at 13:38 was approved at 16:23 and closed a task that had taken new work at 15:16.

## Investigation
- PR 2338 (22 Nov) added "Gate met, run it yourself". The preservation gate already counts a note, a file or an artifact as
  preserved, so an answer met the gate the moment it was written.
- Measured on local transcripts, Codex sessions with no PR that asked unprompted: 1 of 103 before, 22 of 75 after. The same
  model: 1 of 62 against 5 of 23. Claude after it: 3 of 77.
- Of 14 prompts that landed on an open request, 7 were dev3's own merge notices, so not every prompt is new work.

## Decision
- **Protocol**: an answer or report for the user is not done until they react.
- **Guard** (`src/bun/early-completion.ts`): a task's own agent is refused, exit 63, while the last word on the task is the
  user's and no PR of the task merged since. `--user-asked "<their words>"` passes, and the dialog shows the quote.
- **Last word** (`src/bun/task-last-word.ts`): the user's prompt, dev3 chat message or artifact message; or a coordinator's
  message, which counts as permission. A task nobody wrote to answers by its origin: the user, a task, an automation.
- **Withdrawal**: a new prompt or an agent message withdraws the open request, exit 6. dev3's own notices do not. This
  includes an "is it done?": asking again is cheap, a stale approval deletes a worktree.

## Risks
- Work merged without a PR in a turn the user opened is refused once, then asked with the user's words.
- A false `--user-asked` is possible, and visible in the dialog.
- The last word is in memory. After a restart the origin answers, so a coordinator's later word on a user's task is lost.
- A PR state that cannot be read lets the request through: the dialog is still there.
- A user who types the command in the task's own worktree counts as its agent.

## Alternatives considered
- **Prompt text only**: the prompt already forbade closing unpreserved work and was read the other way; nothing checks it.
- **A delay or an idle timer**: time passing does not show that the user has read anything.
- **"Never close yourself" on answer tasks**: the user refused holds of this kind, and merged work must keep closing.
