Short: Approval dialogs name the task that asked

When one task's agent asks to complete or cancel another task, the dialog now says so: the title names the asking task and its board ("Task #7 asks to complete task #12 on dev-3.0", or "Website #3 asks to complete dev-3.0 #12" across boards), and the text names the asking task and says the request did not come from the target's own agent. It also says when the task is not running, and when it has no worktree or session, it says approving deletes nothing. The other task is named even when the agent gave no `--reason`. In streamer mode, an asking task on a sensitive board shows masked: its board, title and reason read `••••••`.

Contributed by @fallenfuzz (h0x91b/dev-3.0#2490)
