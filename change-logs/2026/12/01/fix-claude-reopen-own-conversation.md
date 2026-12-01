Short: Reopened Claude tasks keep their own conversation

Reopening a completed or cancelled Claude task now resumes the conversation that task recorded instead of running `claude --continue`. In a project folder that several tasks share (git workflow off), `--continue` opened the folder's newest conversation, which was often another task that was still running, so both agents wrote into one conversation. Resume Agent Session in a shared folder also no longer falls back to another task's newest conversation. A task whose own conversation is gone starts a new one.

Contributed by @fallenfuzz (h0x91b/dev-3.0#2486)
