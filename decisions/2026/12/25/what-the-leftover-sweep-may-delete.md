# What the leftover sweep may delete, and how it knows

## Context

A killed dev3 leaves temporary files nothing removed: `tasks.json.tmp-<pid>-<n>` beside a board (43 MB in three files on one Mac), a full copy of a session from `slimStoredSession`, and pi's `pi-bash-<hex>.log` with the full output of each truncated command. `~/.dev3.0` is shared by every installed version, so a wrong guess could delete another dev3's work.

## Decision

`src/bun/leftover-sweep.ts`, ten minutes after launch and then daily, in the one process that owns the background schedulers. A file must be a regular one of this user, no link, with an exact name of ours and last written over 24 hours ago. Then, by kind:

- **Boards:** the pid in the name no longer exists. A living pid may be a reused one or an older dev3 whose rename hangs, so the file waits. Age alone proves nothing: a cloned draft starts with the age of the board it was cloned from.
- **Session and image copies:** no live `run.lock` in that chat's folder.
- **Both:** only while the file they were to replace is there and whole by its first and last bytes. Otherwise the copy may be the only good one: it stays, and the log says so.
- **The first sweep on a machine only logs the paths**; `~/.dev3.0/leftover-sweep.json` keeps when. Files go from the first sweep at least 20 hours later, and each deleted path is logged.
- **Command output:** the name is pi's, and the user may run pi too. So the host writes each path a dev3 Agent call reports into `~/.dev3.0/harness-output-files/<day>.txt`, and the sweep deletes only listed files, a week later. One list per day is appended to and later deleted whole, so two versions never rewrite one file.

## Risks

- Output files from before this change are on no list and stay. macOS empties the user's temp folder of files unused for three days by itself.
- Output of a command run inside a codemode call reaches no list.
- Other `<file>.tmp-<pid>-<n>` files of `atomicWriteFile` are small and are left alone.

## Alternatives considered

- **Deleting every old `pi-bash-*.log`.** It would take files of the user's own pi.
- **A temp folder of our own through `TMPDIR`.** Every command, MCP server and extension of a turn would inherit it.
