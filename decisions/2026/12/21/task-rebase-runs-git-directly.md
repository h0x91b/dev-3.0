# Task Rebase runs git directly, with a popup only for what needs the user

## Context

The task git bar's Rebase wrote a `git-rebase.sh` script and ran it in an auxiliary pane (`git-ops-visible-terminal`). On a native-backend coordinator the task owns no tmux session, so the pane launch fell through to `splitTaskPane` and died with `can't find pane: dev3-<task>` before git ever ran; the user only got a toast. The project Pull already runs git in-process and shows an in-app modal on failure, and that is the behaviour the user chose for Rebase too.

## Decision

`rebaseTask` (`src/bun/rpc-handlers/git-operations.ts`) runs `git rebase <target>` itself through `src/bun/task-rebase.ts` and returns a `TaskRebaseOutcome` read back from git's state, not inferred from the exit code: `rebased`, `refused` (git refused before touching anything — dirty tree, bad state), `paused` (stopped on conflicts) or, for recovery, `aborted` / `changed`. `resolveTaskRebase` continues or aborts a paused rebase. Details that are easy to get wrong:

- **No prompt can be answered**, so git runs with `GIT_EDITOR=true` (otherwise `--continue` opens `core.editor` and waits forever), `GIT_TERMINAL_PROMPT=0`, stdin closed, and a 75 s timeout that keeps fetch (30 s) + rebase inside the 2-minute RPC deadline. After a timeout the verdict is still git's actual state.
- **A paused rebase is identified by a token** (state dir + `head-name` + `orig-head` + `onto`). Continue/Abort send it back; if a different rebase is paused there, or none, the answer is `changed` and no git runs. A stale popup can never abort a rebase it did not show.
- **Rebase never touches a rebase that is already paused**: it hands it back (`alreadyPaused`) so the popup can offer Continue/Abort. No autostash, no implicit `git add`, no auto-abort.
- **One rebase step per task at a time** (in-process lock); a second click is refused instead of racing the first.
- **`BranchStatus.rebasePaused`** keeps the button live as "Resolve rebase": a paused rebase sits on the base, so `behind` reads 0 and the old button would be disabled. Detection reads the worktree's git dir from disk (`.git` or the linked worktree's `gitdir:` file) so the 15 s poll spawns nothing for it.
- **Predicted conflicts still go to the agent first** (`Rebase (AI)`), unchanged. Only when that handoff is undeliverable for lack of a target (no agent terminal, e.g. a native coordinator) does the popup offer **Start rebase**: the same direct rebase, run on the user's click, which pauses on the conflicts for Continue/Abort. A draft in the agent's input keeps its toast, because an agent exists there.
- The rebase pane script (`rebaseGitOpSpec`) and the machinery only it used (`optional` steps, `failureAdviceWhen`, the `branchOnCode` dialect primitive) are deleted. Push, merge and the AI rebase handoff are unchanged.

## Risks

A pre-rebase hook or signing setup that blocks on a GUI prompt is cut off by the timeout; the user sees git's state and output, never a hang. Git's own output is shown untranslated inside the localized popup. Rebase is no longer visible live in a terminal, which also means a long rebase only shows a busy button.

## Alternatives considered

- **Fall back to a pane only when the task has no tmux** — keeps two code paths for one button and still opens terminals the user did not ask for.
- **`--autostash`** — would let a dirty tree rebase, but a conflicting stash pop leaves the user's uncommitted work in a stash they never made. Refusing is safer.
- **Decide paused vs refused from the exit code (1 vs 128)** — the old script did this; reading the rebase state dir is exact and also covers timeouts and `--continue` failures.
