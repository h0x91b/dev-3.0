# A To Do retry takes back the task's own kept worktree

## Context

Cancelling a preparation (or any preparation failure) keeps the task folder when it holds work: `judgeFailureWorkspace` refuses, and the card goes to To Do with `worktreePath` and `branchName` cleared. The next start then ran `createWorktree`, whose preflight refused the same dirty folder (`WorkspaceReclaimRefusedError` dirty-dir) on every retry. The only way forward was to commit, move or delete the work by hand. Real case: a 29-minute agent run, branch renamed by the agent, 27 modified files and one untracked file.

## Decision

`createWorktree` (`src/bun/git.ts`) first calls `adoptRetainedTaskWorktree` on the default and Start-from-branch paths. A folder that is missing, or clean enough for the ordinary reclaim, keeps the old behaviour. A folder holding work is taken back as it is, under its current branch, only when all of these hold:
- it is a real directory, not a symlink, with a `.git` file;
- it is registered in this project's `git worktree list` and shares the project's git common dir;
- its lock is absent or dev3's own;
- HEAD is on a branch that no other worktree has checked out;
- the branch is the one the task names, or its reflog walks back through `Branch: renamed …` entries to `dev3/task-<id>`, and starts at `branch: Created from` one of the task's bases;
- the task is not foreign code, and its terminal is not running (an unanswerable probe counts as running).

Nothing is moved, reset, stashed or deleted. A refusal keeps the folder's original refusal kind and appends why it was not taken back. `live-session` is the one new kind, and it adds `preserveTerminal` to the failure, so the failure path does not stop a terminal this run did not start. On adoption the executor skips sparse checkout and `clonePaths`, because a clone removes the destination first. Variant runs (`-vN`) never adopt; they keep starting fresh.

A taken-back folder never gets the assignment again or a setup run (`src/bun/recovered-launch.ts`). Its agent starts with the fixed `RECOVERED_LAUNCH_NOTE` instead of the brief: run `git status`, report what is kept, wait for the user. The note quotes neither the brief nor the branch name. `launchTaskPty` gets `runSetup=false`, and a reopen gets an empty `setupScript`, because the earlier run may have stopped mid-setup and a re-run could overwrite kept files. The note never claims setup succeeded. A dev3 Agent start queues the same note as its first prompt. A pending CLI launch handoff, which tells the agent to carry out its brief, is abandoned with a "recovered" toast and launcher message.

## Risks

The agent starts a fresh conversation in a folder that already holds its earlier edits, and it waits for the user. A setup that never finished stays unfinished until the user reruns it. Ports are allocated anew, because Cancel released the old ones. Adoption relies on reflogs: one that expired or was disabled makes a renamed branch unprovable, so it refuses (fail closed). A concurrent second start is refused by the lifecycle machine, since the task is already preparing; adoption itself is read-only.

## Alternatives considered

- Recreate the worktree next to the kept one: two folders for one task, and the edits stay stranded.
- Relax the dirty check for the task's own path: that is exactly the destructive reclaim the preflight exists to stop.
- Keep `worktreePath` on the To Do card after a kept failure: the machine reads a To Do card with a worktree as the legacy "earlier run" state and refuses to start it.
- Run setup again, as a reopen does: setup scripts are free-form and may reset, generate or install over files the kept run changed.
- Send the original brief again: the agent would redo, or fight, work that is already half done in the folder.
