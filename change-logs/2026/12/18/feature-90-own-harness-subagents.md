Short: Own harness beta: one-shot subagents

The Own harness agent can now delegate a self-contained piece of work to a subagent: a fresh agent with a clean context runs it in the same worktree and account and hands back only its final answer and token use, with several running in parallel (four at a time). A subagent cannot ask you anything or start subagents of its own, a "scout" can only read, Stop stops it with its parent, it ends on its own after its time limit or ten silent minutes, and in the Ask before changing tools mode its changing calls do not run and its parent is told so.
