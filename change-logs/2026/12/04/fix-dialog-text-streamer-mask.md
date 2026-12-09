Short: blur more of sensitive dialogs

In streamer mode, approval dialogs about a task on a sensitive board now also blur the launch request's reason note, requesting task, prompt and tab name, the merge dialog's branch name, and the secret request's task title, command and variable name. A launch request from a task on a sensitive board blurs its requester and reason even when the target board is open. The merge notify-only toast no longer shows for that board. If the project list fails to load, project-scoped text across the app stays blurred instead of showing in the clear.

Contributed by @fallenfuzz (h0x91b/dev-3.0#2524)
