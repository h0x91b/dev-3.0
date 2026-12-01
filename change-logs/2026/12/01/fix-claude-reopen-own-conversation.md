Short: Reopened Claude tasks keep their own conversation

Reopening a completed or cancelled Claude task now resumes the conversation that task recorded instead of running `claude --continue`. In a project folder that several tasks share (git workflow off), `--continue` opened the folder's newest conversation, which was often another task that was still running, so both agents wrote into one conversation. If the task's own conversation is gone, the reopened task in a shared folder starts a new conversation.
