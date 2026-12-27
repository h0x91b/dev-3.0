# A task start cut off by the end of dev3 goes on at the next start

Changes one point of `decisions/2026/11/01/boot-recovery-respects-live-run-owner.md` ("a dead owner's run is recovered
as before"): a preparation of a dead owner is now prepared again, not rolled back. Who may touch a run stays as it was.

## Context

On 2026-12-27 a quit cut `git worktree add` of a start the user had just approved. The next boot rolled the task back to
To Do and spent 50 s on it, 39 of them in `git worktree remove`, with boot waiting. The approval, the launch choice and
the `--handoff-file` text lived in memory, so they were lost and the agent had to ask again. The rest of its bulk call
lived in the CLI process and was lost too. The user decided that such a start goes on by itself.

## Decision

- `task.pendingStart` is written in the same write that makes a task `preparing`, and cleared by every write that ends
  that state. It holds the launch, the column it came from, who asked with their note, the unasked rest of a bulk call,
  the number of tries, and a digest of what the approval was about. All start paths meet in that write
  (`moveTransition`), so automations, "Start in", start-after and clicks are covered with no code of their own.
- Boot (`judgeCutOffStart`) goes on when the run is still the stored one, the task's text, branch, folder and agent are
  unchanged, and fewer than `MAX_START_TRIES` (3) tries were made. The claim (`claimCutOffStart`) is one compare-and-set
  under the tasks lock on the run id, so two dev3 processes, a cancel or another start can never lead to two launches.
- Nothing half-made is reused. `clearCutOffStart` first kills a `git` or `cp` of the dead dev3 that names the folder on
  its command line (git runs in its own group and outlives dev3), then judges the folder with
  `assertWorkspaceReclaimable`. Anything it cannot explain keeps the folder and fails the start with the reason. It is
  never "adopted": that would start the agent without its brief. The cleanup script runs only if setup may have begun.
- This runs in the background part of the preparation, so boot no longer waits for a big folder to be deleted.
- A live terminal session still means that the start succeeded, as before.
- `task.pendingHandoff` keeps the "who started you" note until it is delivered or given up on, also when dev3 ends after
  the start but before the note.
- The asking agent gets one message with the outcome (`cut-off-start-outcome.ts`). Then dev3 asks about the rest of the
  call, one ordinary dialog at a time: those tasks were never approved. The CLI stops its own queue once dev3 is gone, so
  the two never ask side by side.
- A preparation holds the restart gate, so an update and "Quit When Started" wait for it. The quit dialog names it.

## Risks

- A setup script that leaves files git does not ignore makes its own half-run look like somebody's work: the start stops
  and says so. Safe, but it needs the user.
- A session killed together with dev3 (a reboot) in the seconds between the launch and the saved success, in a folder
  still clean, starts the agent a second time.
- Windows has no `ps`: a surviving git makes removing the folder fail, and the start says so. Not tried on Windows.
- An older dev3 opened in between ignores the record and rolls back as it always did.
- A bulk call whose dialog was still open when dev3 ended is not taken over: nothing was approved.

## Alternatives considered

- Finish the half-made worktree: git leaves no reliable sign of which files are whole.
- Roll back to To Do, then start: another start could slip in between, and the board would show a wrong column.
- Persist the CLI request and replay it: it holds a proof that is stale by then, and it would ask again.
- Let the CLI wait for dev3 to return: a dev3 Agent chat's command dies with the app.
