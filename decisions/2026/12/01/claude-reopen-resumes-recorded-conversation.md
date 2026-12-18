Superseded on 2026-12-04 by `decisions/2026/12/04/reopen-restores-extras-after-setup.md`: `reopenClaudeLaunch` is gone and a saved main keeps its own agent over the launch or default agent; the shared-folder rules below still hold through `resolveResumeTargets`.

# Claude reopen and resume never take a sibling task's conversation

## Context

Reopening a completed Claude task called `launchTaskPty` with `resume` on and no session id, so the adapter ran `claude --continue`. That opens the newest transcript in the cwd's store. In a git project with the workflow off, every task runs in the project folder, so the newest transcript usually belongs to a sibling task that is still running. The reopened task attached to it, and both processes appended to one transcript. Codex reopen already refuses to guess (`reopenCodexLaunch`); Claude had no equivalent.

## Investigation

Completion keeps `sessionState`, so the main pane's id is still on the task at reopen. Observed on a workflow-off project: the reopened task's pane ran `claude --continue`, and the message typed into it landed in the sibling's transcript while the sibling's own `--session-id` process was still alive.

## Decision

`reopenClaudeLaunch` (`src/bun/lifecycle/executor.ts`) resolves the recorded main pane through `resolveResumableSessionIds`, as `resumeTask` does. A verified or unverifiable stored id is passed as `--resume <id>`. In a folder the task does not own (`taskOwnedFolder` is null), the pane may not adopt an orphan transcript, and with nothing of its own it starts on a new `--session-id` (`freshSessionId`) with no brief. In its own worktree it still heals to the newest transcript or keeps `--continue`, because every transcript there is its own. The launch agent is resolved as `launchTaskPty` does, with no agent on the launch meaning the current default. A recorded pane that is not Claude, or a launch agent that is not Claude (for example a task that followed a default which is now Codex), gets no Claude id and keeps the old behaviour. A reopen onto a different Claude agent does not resume the recorded id, because that agent may read another login's store: in a shared folder it starts fresh, and in its own worktree it keeps `--continue`. Each shared-folder fresh start logs one `info` line with the reason.

`resumeTask` (Resume Agent Session) had the same leak through healing: `resolveResumeTargets` (`src/bun/rpc-handlers/tmux-pty/resume.ts`) let the main pane adopt the newest unclaimed transcript, which in a shared folder is usually a sibling's. The main pane now adopts only when `taskOwnedFolder` (moved to `src/bun/task-folder.ts`) says the task owns its folder; otherwise it gets `fresh-session`.

## Risks

- A shared-folder task whose id went stale before the prompt hook recorded a `/clear` starts fresh. The transcript stays on disk and `/resume` reopens it.
- A task with no recorded pane at all still reopens with `--continue`.
- In a shared folder, a main pane whose own transcript was deleted no longer recovers a leftover of its own either: it cannot tell its leftover from a sibling's.

## Alternatives considered

- **Refuse like Codex.** A refusal leaves the user with a shell and a manual `claude --resume`; Claude ids are recorded reliably by the prompt hook, so resuming by id is safe.
- **Pass the stored id without verification.** A missing transcript makes `claude --resume` exit with an error and leaves a dead pane.
